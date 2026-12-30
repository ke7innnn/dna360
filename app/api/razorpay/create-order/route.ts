import { NextRequest, NextResponse } from 'next/server'
import { createRazorpayOrder } from '@/lib/razorpay'
import { getServerSession } from '@/lib/server-auth'
import { hasCapability } from '@/config/permissions'
import { isSyntheticMemberEmail } from '@/lib/live-status'
import { resolveCatalogPlanOrProduct } from '@/lib/db/member-repo'
import { getInvoiceById, getStoredInvoices, saveInvoices, issueInvoice, buildLineItem, getStoredPlans } from '@/lib/billing'
import { saveOrderMapping } from '@/lib/razorpay-orders'
import { prisma } from '@/lib/prisma'

/**
 * Creates a Razorpay Order strictly derived from a server-side TaxInvoice or verified plan (§4.3)
 * Rejects client-specified amounts (Defect 8 remediation).
 */
export async function POST(req: NextRequest) {
  try {
    // 1. Session verification fail-closed
    const { session } = await getServerSession(req)
    if (!session) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authentication session required.', code: 'AUTH_REQUIRED' },
        { status: 401 }
      )
    }

    const body = await req.json().catch(() => ({}))
    const { invoiceId, invoiceData, planType, planId, isTest } = body

    // Block blacklisted members from self-reactivating via online checkout
    const callerRoleSlug = session.user.role?.slug?.toLowerCase() || ''
    const isMemberSession = session.user.type === 'MEMBER' || callerRoleSlug === 'member'
    if (isMemberSession && process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      const dbCaller = await prisma.member
        .findUnique({
          where: { id: session.user.id },
          select: { blacklisted: true, status: true },
        })
        .catch(() => null)
      if (dbCaller && (dbCaller.blacklisted || String(dbCaller.status || '').toLowerCase() === 'blacklisted')) {
        return NextResponse.json(
          { error: 'Forbidden: Account is restricted. Please contact club management.' },
          { status: 403 }
        )
      }
    }

    let targetInvoice: any = null
    let purchasedPlan: { id: string; title: string } | null = null

    // 2. Scenario A: Direct invoiceId provided (memory -> Prisma DB -> validated invoiceData)
    if (invoiceId && typeof invoiceId === 'string') {
      const cleanInvId = invoiceId.trim()
      targetInvoice = getInvoiceById(cleanInvId)

      if (!targetInvoice && process.env.NODE_ENV !== 'test') {
        const dbInv = await prisma.invoice.findUnique({ where: { id: cleanInvId } }).catch(() => null)
        if (dbInv) {
          targetInvoice = {
            id: dbInv.id,
            invoiceNumber: dbInv.invoiceNumber,
            memberId: dbInv.memberId,
            memberName: dbInv.memberName,
            memberPhone: dbInv.memberPhone,
            memberEmail: dbInv.memberEmail,
            status: dbInv.status,
            subtotalMinor: Number(dbInv.subtotalMinor),
            taxableMinor: Number(dbInv.taxableMinor),
            cgstMinor: Number(dbInv.cgstMinor),
            sgstMinor: Number(dbInv.sgstMinor),
            grandTotalMinor: Number(dbInv.grandTotalMinor),
            paidAmountMinor: Number(dbInv.paidAmountMinor),
            dueAmountMinor: Number(dbInv.dueAmountMinor),
          }
        }
      }

      // If invoice was created in client storage by authorized billing staff, hydrate into server memory
      const roleSlugCheck = session.user.role?.slug?.toLowerCase() || ''
      const isMemberCaller = session.user.type === 'MEMBER' || roleSlugCheck === 'member'
      const canHydrateInvoice =
        !isMemberCaller && hasCapability(session.user.role?.slug || '', 'billing.create')

      if (!targetInvoice && invoiceData && invoiceData.id === cleanInvId && canHydrateInvoice) {
        const taxable = Number(invoiceData.taxableMinor || 0)
        const cgst = Number(invoiceData.cgstMinor || 0)
        const sgst = Number(invoiceData.sgstMinor || 0)
        const grandTotal = Number(invoiceData.grandTotalMinor || 0)

        if (taxable + cgst + sgst === grandTotal && grandTotal > 0) {
          const allInvoices = getStoredInvoices()
          allInvoices.unshift(invoiceData)
          saveInvoices(allInvoices)
          targetInvoice = invoiceData
        }
      }

      // Allow authorized staff invoice checkouts to pass planId (`plan_*` OR `prod_*`) so webhooks still activate if browser closes
      if (targetInvoice && planId && typeof planId === 'string') {
        const matched = resolveCatalogPlanOrProduct(planId)
        if (matched) {
          purchasedPlan = { id: matched.id, title: matched.name }
        }
      }
    }
    // 3. Scenario B: Plan purchase / upgrade requested by authenticated member
    else if (planType || planId) {
      // Plan must exist in the real catalog — the server never invents a plan or a price.
      const planKey = String(planId || planType || '').trim().toLowerCase()
      const matched = getStoredPlans().find(
        (p) => p.isActive !== false && (p.id.toLowerCase() === planKey || p.slug?.toLowerCase() === planKey)
      )
      if (!matched) {
        return NextResponse.json(
          { error: 'Selected plan is not available. Please refresh and try again.' },
          { status: 400 }
        )
      }

      const planTitle = matched.name
      const planAmountMinor = matched.totalPriceMinor

      const memberId = session.user.id
      if (!memberId) {
        return NextResponse.json(
          { error: 'Unable to identify the member for this purchase.' },
          { status: 400 }
        )
      }
      const memberName = session.user.name || 'Member'
      const memberEmail = isSyntheticMemberEmail(session.user.email) ? undefined : session.user.email || undefined
      const memberPhone = session.user.phone || ''

      const lineItem = buildLineItem({
        productId: matched.id,
        description: planTitle,
        sacCode: '999723',
        unitPriceInclusiveMinor: planAmountMinor,
        quantity: 1,
        discountMinor: 0,
        taxRate: matched.taxRate ?? 0.05,
      })

      // Issue pending invoice on server
      targetInvoice = issueInvoice({
        memberId,
        memberName,
        memberPhone,
        memberEmail,
        items: [lineItem],
        payments: [], // Unsettled: payment will be recorded upon Razorpay verification
        salesRepId: 'usr_online',
        salesRepName: 'Online Member Self-Service',
        notes: `Online self-service checkout: ${planTitle}`,
        createdBy: {
          id: memberId,
          name: memberName,
          role: session.user.role?.name || 'Member',
        },
      })
      purchasedPlan = { id: matched.id, title: planTitle }
    }
    // 4. Scenario C: Admin Live Gateway Test (₹1.00 verification)
    else if (isTest === true || (body.receipt && typeof body.receipt === 'string' && body.receipt.startsWith('rcpt_live_test_'))) {
      if (!hasCapability(session.user.role?.slug || '', 'settings.manage')) {
        return NextResponse.json(
          { error: 'Forbidden: Only administrators with settings access can run gateway tests.' },
          { status: 403 }
        )
      }

      const testAmountMinor = 100 // Exactly ₹1.00
      const testReceipt = body.receipt || `rcpt_live_test_${Date.now()}`

      const order = await createRazorpayOrder({
        amountMinor: testAmountMinor,
        receipt: testReceipt,
        notes: {
          testPayment: 'true',
          tester: session.user.name,
        },
      })

      await saveOrderMapping(order.orderId, {
        orderId: order.orderId,
        invoiceId: 'inv_test_gateway',
        expectedAmountMinor: testAmountMinor,
        memberId: session.user.id,
        createdAt: new Date().toISOString(),
      })

      return NextResponse.json({
        success: true,
        orderId: order.orderId,
        amount: order.amount,
        currency: order.currency,
        keyId: order.keyId,
        invoiceId: 'inv_test_gateway',
      })
    }

    // 5. If no valid invoice or plan found, reject
    if (!targetInvoice) {
      if (invoiceId) {
        return NextResponse.json(
          { error: 'Forbidden: Invoice not found or access denied.' },
          { status: 403 }
        )
      }
      return NextResponse.json(
        { error: 'Valid invoiceId is required. Client-specified amounts are rejected.' },
        { status: 400 }
      )
    }

    // 6. Check if already settled / paid / void
    const dueAmountMinor = targetInvoice.dueAmountMinor !== undefined ? targetInvoice.dueAmountMinor : targetInvoice.grandTotalMinor
    if (targetInvoice.status === 'void') {
      return NextResponse.json(
        { error: 'Forbidden: Cannot create payment order for a voided invoice.' },
        { status: 400 }
      )
    }
    if (targetInvoice.status === 'paid' || dueAmountMinor <= 0) {
      return NextResponse.json(
        { error: 'Forbidden: Invoice is already fully settled.' },
        { status: 403 }
      )
    }

    // 7. Account isolation: verify invoice belongs to the member if called by a member session
    const roleSlug = session.user.role?.slug?.toLowerCase() || ''
    const isMember = session.user.type === 'MEMBER' || roleSlug === 'member'
    if (isMember && targetInvoice.memberId !== session.user.id) {
      return NextResponse.json(
        { error: 'Forbidden: Invoice does not belong to the authenticated member.' },
        { status: 403 }
      )
    }

    // 8. Derive amount strictly from invoice due balance (never from client)
    const amountMinor = Math.round(dueAmountMinor)
    if (amountMinor < 100 || amountMinor > 100000000) {
      return NextResponse.json(
        { error: 'Invoice due amount is outside payable range (min ₹1.00, max ₹10,00,000).' },
        { status: 400 }
      )
    }

    // 9. Create Razorpay order
    const order = await createRazorpayOrder({
      amountMinor,
      receipt: targetInvoice.invoiceNumber || `rcpt_${targetInvoice.id}`,
      notes: {
        invoiceId: targetInvoice.id,
        invoiceNumber: targetInvoice.invoiceNumber,
        memberId: targetInvoice.memberId,
        memberName: targetInvoice.memberName,
        ...(purchasedPlan ? { planId: purchasedPlan.id, planTitle: purchasedPlan.title } : {}),
      },
    })

    // 10. Persist razorpay_order_id -> invoiceId + expectedAmountMinor mapping (§4.3)
    await saveOrderMapping(order.orderId, {
      orderId: order.orderId,
      invoiceId: targetInvoice.id,
      expectedAmountMinor: amountMinor,
      memberId: targetInvoice.memberId,
      createdAt: new Date().toISOString(),
      planId: purchasedPlan?.id,
      planTitle: purchasedPlan?.title,
    })

    return NextResponse.json({
      success: true,
      orderId: order.orderId,
      amount: order.amount,
      currency: order.currency,
      keyId: order.keyId,
      invoiceId: targetInvoice.id,
    })
  } catch (err: any) {
    console.error('Razorpay Create Order Error:', err)
    return NextResponse.json(
      { error: err.message || 'Failed to create Razorpay order' },
      { status: 500 }
    )
  }
}
