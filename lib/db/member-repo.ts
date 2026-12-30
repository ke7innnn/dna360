import { prisma } from '@/lib/prisma'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { getStoredPlans } from '@/lib/billing'
import { DEFAULT_ESSL_CONFIG } from '@/lib/essl'
import { queueAdmsCommandPersistent, buildAdmsUserSyncCommand, buildAdmsBlockCommand } from '@/lib/essl-adms-store'

function addMonthsLocal(base: Date, months: number): Date {
  const d = new Date(base.getFullYear(), base.getMonth() + months, base.getDate())
  if (d.getDate() !== base.getDate()) d.setDate(0)
  return d
}

export async function getMemberFromDb(memberId: string) {
  try {
    return await prisma.member.findUnique({
      where: { id: memberId },
      include: {
        memberships: {
          orderBy: { createdAt: 'desc' },
        },
      },
    })
  } catch (err) {
    console.error('Failed to get member from DB:', err)
    return null
  }
}

export async function updateMemberInDb(memberId: string, data: {
  status?: string
  attendanceStreak?: number
  totalCheckIns?: number
  lastVisitAt?: Date
  adjustmentCreditsRemaining?: number
}) {
  try {
    return await prisma.member.update({
      where: { id: memberId },
      data,
    })
  } catch (err) {
    console.error('Failed to update member in DB:', err)
    return null
  }
}

export async function applyPlanPurchaseInDb(params: {
  memberId: string
  planId: string
  amountMinor: number
  paymentRef: string
  invoiceId?: string
}) {
  try {
    const { memberId, planId, amountMinor, invoiceId } = params
    if (process.env.NODE_ENV === 'test' || memberId.startsWith('mem_test')) {
      return null
    }
    const matchedPlan = getStoredPlans().find(
      p => p.id.toLowerCase() === planId.toLowerCase() || p.slug?.toLowerCase() === planId.toLowerCase()
    )

    if (!matchedPlan) {
      console.warn(`Plan ${planId} not found in catalog for DB sync`)
      return null
    }

    const derivedCategory =
      (matchedPlan as any).category ||
      (matchedPlan.type === 'pt_pack' || matchedPlan.id.includes('_pt_') || /\bpt\b|personal training/i.test(matchedPlan.name)
        ? 'personal_training'
        : matchedPlan.type === 'pilates' || /pilates/i.test(matchedPlan.name)
          ? 'reformer_pilates'
          : 'gym_membership')

    const todayStr = toLocalDateStr()
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      include: {
        memberships: true,
      },
    })

    if (!member) {
      console.warn(`Member ${memberId} not found in DB for plan purchase`)
      return null
    }

    // Match by exact productId OR (for gym_membership / reformer_pilates) by active same-category plan
    // so all 678 CSV-imported prod_csv_* members extend cleanly when renewing with plan_* catalog items.
    const existing =
      member.memberships.find(
        m => m.productId.toLowerCase() === matchedPlan.id.toLowerCase() && m.status !== 'void'
      ) ||
      ((derivedCategory === 'gym_membership' || derivedCategory === 'reformer_pilates')
        ? member.memberships
            .filter(m => m.category === derivedCategory && m.status === 'active')
            .sort((a, b) => String(b.expiryDate || '').localeCompare(String(a.expiryDate || '')))[0]
        : undefined)

    const baseStr = existing?.expiryDate && existing.expiryDate > todayStr ? existing.expiryDate : todayStr
    const baseDate = parseLocalDate(baseStr)
    const newExpiryDate =
      matchedPlan.durationMonths > 0
        ? addMonthsLocal(baseDate, matchedPlan.durationMonths)
        : new Date(baseDate.getTime() + (matchedPlan.durationDays || 30) * 86400000)
    const newExpiry = toLocalDateStr(newExpiryDate)

    const ptCount = matchedPlan.ptSessionsCount || 0

    const result = await prisma.$transaction(async tx => {
      let membership
      if (existing) {
        const hasSessionPool = ptCount > 0 || existing.sessionsTotal !== null
        membership = await tx.membership.update({
          where: { id: existing.id },
          data: {
            productId: matchedPlan.id,
            productName: matchedPlan.name,
            status: 'active',
            expiryDate: newExpiry,
            amountPaid: existing.amountPaid + BigInt(amountMinor),
            invoiceId: invoiceId || existing.invoiceId,
            sessionsTotal: hasSessionPool ? (existing.sessionsTotal || 0) + ptCount : null,
            sessionsRemaining: hasSessionPool ? (existing.sessionsRemaining || 0) + ptCount : null,
          },
        })
      } else {
        const membershipId = `mem_ship_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
        membership = await tx.membership.create({
          data: {
            id: membershipId,
            memberId: member.id,
            productId: matchedPlan.id,
            productName: matchedPlan.name,
            category: derivedCategory,
            enrolmentDate: todayStr,
            activationDate: todayStr,
            expiryDate: newExpiry,
            amountPaid: BigInt(amountMinor),
            discountAmount: BigInt(0),
            taxRate: matchedPlan.taxRate ?? 0.05,
            status: 'active',
            invoiceId: invoiceId || null,
            sessionsTotal: ptCount > 0 ? ptCount : null,
            sessionsConsumed: 0,
            sessionsRemaining: ptCount > 0 ? ptCount : null,
          },
        })
      }

      // Never unban blacklisted members or prematurely unfreeze on a standalone PT/Pilates add-on
      const isBlacklisted = Boolean(member.blacklisted) || String(member.status || '').toLowerCase() === 'blacklisted'
      const isFrozen = String(member.status || '').toLowerCase() === 'frozen'
      const shouldActivateStatus =
        !isBlacklisted && (derivedCategory === 'gym_membership' || !isFrozen)

      await tx.member.update({
        where: { id: member.id },
        data: {
          ...(shouldActivateStatus ? { status: 'active' } : {}),
          lifetimeValue: member.lifetimeValue + BigInt(amountMinor),
        },
      })

      return membership
    })

    // Sync renewed expiry & unblock eSSL door access ONLY for non-blacklisted members
    const isBlacklistedAfter = Boolean(member.blacklisted) || String(member.status || '').toLowerCase() === 'blacklisted'
    if (!isBlacklistedAfter && derivedCategory === 'gym_membership') {
      queueAdmsCommandPersistent(
        DEFAULT_ESSL_CONFIG.deviceCode,
        buildAdmsUserSyncCommand({
          memberCode: member.memberCode,
          name: member.name,
          expiryFrom: todayStr,
          expiryTo: newExpiry,
        })
      ).catch(() => {})
      queueAdmsCommandPersistent(
        DEFAULT_ESSL_CONFIG.deviceCode,
        buildAdmsBlockCommand(member.memberCode, 'Unblock')
      ).catch(() => {})
    }

    return result
  } catch (err) {
    console.error('Failed to apply plan purchase in DB:', err)
    throw err
  }
}

export async function recordPaymentInDb(params: {
  invoiceId: string
  memberId: string
  amountMinor: number
  transactionRef: string
  mode?: string
}) {
  try {
    const { invoiceId, memberId, amountMinor, transactionRef, mode = 'Razorpay Live' } = params
    if (process.env.NODE_ENV === 'test' || invoiceId.startsWith('inv_test_')) {
      return null
    }
    // Idempotency guard: return existing payment if transactionRef already settled
    const existingPayment = await prisma.payment.findFirst({
      where: { transactionRef },
    })
    if (existingPayment) {
      return existingPayment
    }

    const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`

    // Ensure invoice exists in DB or create properly tax-split invoice
    const existingInvoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
    })

    if (!existingInvoice) {
      const todayStr = toLocalDateStr()
      const member = await prisma.member.findUnique({ where: { id: memberId } })
      const gstTotal = Math.round((amountMinor * 5) / 105)
      const taxable = amountMinor - gstTotal
      const cgst = Math.round(gstTotal / 2)
      const sgst = gstTotal - cgst
      await prisma.invoice.create({
        data: {
          id: invoiceId,
          invoiceNumber: `DNA/${new Date().getFullYear()}-${String((new Date().getFullYear() + 1) % 100).padStart(2, '0')}/${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
          memberId,
          memberName: member?.name || 'Member',
          memberPhone: member?.phone || '',
          memberEmail: member?.email || null,
          status: 'paid',
          subtotalMinor: BigInt(amountMinor),
          taxableMinor: BigInt(taxable),
          cgstMinor: BigInt(cgst),
          sgstMinor: BigInt(sgst),
          grandTotalMinor: BigInt(amountMinor),
          paidAmountMinor: BigInt(amountMinor),
          dueAmountMinor: BigInt(0),
          issueDate: todayStr,
          dueDate: todayStr,
          salesRepName: 'Online Member Self-Service',
          notes: `Self-service payment ref ${transactionRef}`,
        },
      })
    } else {
      const newPaid = existingInvoice.paidAmountMinor + BigInt(amountMinor)
      const newDue = existingInvoice.grandTotalMinor > newPaid ? existingInvoice.grandTotalMinor - newPaid : BigInt(0)
      await prisma.invoice.update({
        where: { id: invoiceId },
        data: {
          paidAmountMinor: newPaid,
          dueAmountMinor: newDue,
          status: newDue === BigInt(0) ? 'paid' : 'partially_paid',
        },
      })
    }

    return await prisma.payment.create({
      data: {
        id: paymentId,
        invoiceId,
        mode,
        amountMinor: BigInt(amountMinor),
        transactionRef,
      },
    })
  } catch (err) {
    console.error('Failed to record payment in DB:', err)
    throw err
  }
}
