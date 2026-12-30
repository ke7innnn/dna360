import { NextRequest, NextResponse } from 'next/server'
import { getServerSession, maskPhoneNumber, revokeAllSessionsForUser } from '@/lib/server-auth'
import { normaliseIndianPhone } from '@/lib/auth-client'
import { getStoredMembers } from '@/lib/members'
import { toLocalDateStr } from '@/lib/dates'
import {
  computeLiveMemberStatusFromDates,
  isMembershipCurrentlyValid,
  deriveHappyHoursWindow,
} from '@/lib/live-status'

export async function GET(req: NextRequest) {
  try {
    const { session, error } = await getServerSession(req)
    if (!session || !session.user) {
      return NextResponse.json(
        { error: error || 'Unauthorized: Authentication required.' },
        { status: 401 }
      )
    }

    const user = session.user
    const userCaps = user.role.capabilities || []
    const roleSlugLower = user.role.slug.toLowerCase()
    const isOwner = roleSlugLower === 'owner' || roleSlugLower === 'owner_admin'
    const canViewAll =
      isOwner ||
      userCaps.includes('members.view.all') ||
      userCaps.includes('checkin.operate')
    const canViewOwn = userCaps.includes('members.view.own')
    const canViewAudit =
      isOwner ||
      userCaps.includes('audit.view') ||
      roleSlugLower === 'hr_head' ||
      roleSlugLower === 'supervisor'
    const canViewInvoices =
      isOwner || userCaps.includes('billing.view') || userCaps.includes('revenue.view')

    const url = new URL(req.url)
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10))
    const rawSize = url.searchParams.get('limit') || url.searchParams.get('pageSize') || '20'
    const pageSize = Math.min(2500, Math.max(1, parseInt(rawSize, 10) || 20))
    const search = url.searchParams.get('search')?.toLowerCase().trim() || ''
    const statusFilter = url.searchParams.get('status') || 'all'
    const unmaskPii = url.searchParams.get('unmasked') === 'true' && isOwner
    const includeInvoices = url.searchParams.get('includeInvoices') === 'true'
    const includeAuditLogs = url.searchParams.get('includeAuditLogs') === 'true'

    if (includeAuditLogs) {
      if (!canViewAudit) {
        return NextResponse.json(
          {
            error: `Forbidden: Role '${user.role.name}' does not have permission to view audit logs.`,
            code: 'FORBIDDEN',
          },
          { status: 403 }
        )
      }
      try {
        const { prisma } = await import('@/lib/prisma')
        const rows = await prisma.coachNote.findMany({
          where: { authorId: 'SYSTEM_AUDIT' },
          orderBy: { createdAt: 'desc' },
          take: 100,
        })
        const auditLogs = rows
          .map((r) => {
            try {
              return JSON.parse(r.body)
            } catch {
              return null
            }
          })
          .filter(Boolean)
        return NextResponse.json({ auditLogs })
      } catch (err: any) {
        return NextResponse.json({ auditLogs: [], warning: err.message })
      }
    }

    if (includeInvoices) {
      if (!canViewInvoices) {
        return NextResponse.json(
          {
            error: `Forbidden: Role '${user.role.name}' does not have permission to view invoices.`,
            code: 'FORBIDDEN',
          },
          { status: 403 }
        )
      }
      try {
        const { prisma } = await import('@/lib/prisma')
        const singleInvoiceId = url.searchParams.get('invoiceId')?.trim()
        const dbInvoices = singleInvoiceId
          ? await prisma.invoice.findMany({
              where: { OR: [{ id: singleInvoiceId }, { invoiceNumber: singleInvoiceId }] },
              include: { payments: true },
              take: 5,
            })
          : await prisma.invoice.findMany({
              include: { payments: true },
              orderBy: { createdAt: 'desc' },
              take: 500,
            })
        return NextResponse.json({
          invoices: dbInvoices.map((inv) => ({
            id: inv.id,
            invoiceNumber: inv.invoiceNumber,
            memberId: inv.memberId,
            memberName: inv.memberName,
            memberPhone: inv.memberPhone,
            memberEmail: inv.memberEmail,
            status: inv.status,
            subtotalMinor: Number(inv.subtotalMinor),
            taxableMinor: Number(inv.taxableMinor),
            cgstMinor: Number(inv.cgstMinor),
            sgstMinor: Number(inv.sgstMinor),
            grandTotalMinor: Number(inv.grandTotalMinor),
            paidAmountMinor: Number(inv.paidAmountMinor),
            dueAmountMinor: Number(inv.dueAmountMinor),
            issueDate: inv.issueDate,
            dueDate: inv.dueDate,
            salesRepName: inv.salesRepName || 'Front Desk',
            notes: inv.notes,
            payments: inv.payments.map((p) => ({
              id: p.id,
              mode: p.mode,
              amountMinor: Number(p.amountMinor),
              transactionRef: p.transactionRef,
              recordedAt: p.recordedAt.toISOString(),
            })),
          })),
        })
      } catch (err: any) {
        return NextResponse.json({ invoices: [], warning: err.message })
      }
    }

    if (!canViewAll && !canViewOwn) {
      return NextResponse.json(
        {
          error: `Forbidden: Role '${user.role.name}' does not have permission to view members.`,
          code: 'FORBIDDEN',
        },
        { status: 403 }
      )
    }

    // 1. Query Supabase Central PostgreSQL Database
    try {
      const { prisma } = await import('@/lib/prisma')
      const where: any = {}
      if (!canViewAll && canViewOwn) {
        where.assignedTrainerId = user.id
      }
      if (search) {
        where.OR = [
          { name: { contains: search, mode: 'insensitive' } },
          { memberCode: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search } },
          { email: { contains: search, mode: 'insensitive' } },
        ]
      }

      const rawCount = await prisma.member.count({ where })
      if (rawCount > 0 || process.env.NODE_ENV !== 'test') {
        const fetchAllForLiveFilter = statusFilter !== 'all' && rawCount <= 2500
        const dbRecordsRaw =
          rawCount > 0
            ? await prisma.member.findMany({
                where,
                include: {
                  memberships: {
                    orderBy: { expiryDate: 'desc' },
                    take: 5,
                  },
                },
                skip: fetchAllForLiveFilter ? 0 : (page - 1) * pageSize,
                take: fetchAllForLiveFilter ? 2500 : pageSize,
                orderBy: { name: 'asc' },
              })
            : []

        const mapMs = (ms: any) => ({
          id: ms.id,
          product_id: ms.productId,
          product_name: ms.productName,
          product_category: ms.category,
          enrolment_date: ms.enrolmentDate,
          activation_date: ms.activationDate,
          expiry_date: ms.expiryDate,
          amount_paid: Number(ms.amountPaid || 0),
          status: ms.status,
          sessions_remaining: ms.sessionsRemaining,
          sessions_total: ms.sessionsTotal,
          sessions_consumed: ms.sessionsConsumed ?? 0,
          access_window: deriveHappyHoursWindow(ms.productName, ms.category),
        })

        let mappedRecords = dbRecordsRaw.map(m => {
          const liveStatus = computeLiveMemberStatusFromDates(m)
          return {
            id: m.id,
            member_code: m.memberCode,
            memberCode: m.memberCode,
            name: m.name,
            first_name: m.firstName,
            last_name: m.lastName,
            phone: unmaskPii ? m.phone : maskPhoneNumber(m.phone),
            isPhoneMasked: !unmaskPii,
            email: m.email,
            gender: m.gender,
            dob: m.dob,
            status: liveStatus,
            blacklisted: Boolean(m.blacklisted),
            blacklist_reason: m.blacklistReason,
            blacklistReason: m.blacklistReason,
            joined_date: m.joinedDate,
            attendance_streak: m.attendanceStreak || 0,
            attendanceStreak: m.attendanceStreak || 0,
            total_check_ins: m.totalCheckIns || 0,
            totalCheckIns: m.totalCheckIns || 0,
            last_visit_at: m.lastVisitAt?.toISOString() || null,
            lastVisitAt: m.lastVisitAt?.toISOString() || null,
            adjustment_credits_remaining: m.adjustmentCreditsRemaining ?? 0,
            adjustmentCreditsRemaining: m.adjustmentCreditsRemaining ?? 0,
            lifetime_value: Number(m.lifetimeValue || 0),
            lifetimeValue: Number(m.lifetimeValue || 0),
            special_inclusions: m.specialInclusions,
            specialInclusions: m.specialInclusions,
            active_memberships: m.memberships.filter((ms) => isMembershipCurrentlyValid(ms, true)).map(mapMs),
            past_memberships: m.memberships.filter((ms) => !isMembershipCurrentlyValid(ms, true)).map(mapMs),
            assigned_trainer_id: m.assignedTrainerId,
            assignedTrainerId: m.assignedTrainerId,
            assigned_trainer_name: m.assignedTrainerName,
            assignedTrainerName: m.assignedTrainerName,
          }
        })

        let totalCount = rawCount
        if (fetchAllForLiveFilter) {
          mappedRecords = mappedRecords.filter((m) => m.status === statusFilter)
          totalCount = mappedRecords.length
          mappedRecords = mappedRecords.slice((page - 1) * pageSize, page * pageSize)
        }

        return NextResponse.json({
          source: 'database',
          members: mappedRecords,
          pagination: {
            page,
            pageSize,
            total: totalCount,
            totalPages: Math.ceil(totalCount / pageSize),
          },
        })
      }
    } catch (dbErr) {
      console.warn('Supabase DB member query fallback:', dbErr)
    }

    let allMembers = getStoredMembers()

    // Trainer Role Restriction: Trainers ONLY see their own assigned clients
    if (!canViewAll && canViewOwn) {
      allMembers = allMembers.filter(
        m => m.assigned_trainer_id === user.id || Boolean(user.assignedClientIds?.includes(m.id))
      )
    }

    // Search filter
    if (search) {
      allMembers = allMembers.filter(
        m =>
          m.name.toLowerCase().includes(search) ||
          m.member_code.toLowerCase().includes(search) ||
          m.phone.includes(search) ||
          (m.email && m.email.toLowerCase().includes(search))
      )
    }

    // Status filter
    if (statusFilter !== 'all') {
      allMembers = allMembers.filter(m => m.status === statusFilter)
    }

    const total = allMembers.length
    const totalPages = Math.ceil(total / pageSize)
    const offset = (page - 1) * pageSize
    const paginatedSlice = allMembers.slice(offset, offset + pageSize)

    // Mask PII (phone number) in list responses unless explicit unmasked request by Owner
    const sanitizedRecords = paginatedSlice.map(m => ({
      id: m.id,
      member_code: m.member_code,
      name: m.name,
      first_name: m.first_name,
      last_name: m.last_name,
      phone: unmaskPii ? m.phone : maskPhoneNumber(m.phone),
      isPhoneMasked: !unmaskPii,
      email: m.email,
      gender: m.gender,
      status: m.status,
      joined_date: m.joined_date,
      attendance_streak: m.attendance_streak || 0,
      total_check_ins: m.total_check_ins || 0,
      active_memberships: m.active_memberships.map(ms => ({
        id: ms.id,
        product_name: ms.product_name,
        expiry_date: ms.expiry_date,
        status: ms.status,
        sessions_remaining: ms.sessions_remaining,
        sessions_total: ms.sessions_total,
      })),
      assigned_trainer_name: m.assigned_trainer_name,
    }))

    return NextResponse.json({
      members: sanitizedRecords,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
      },
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch members' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const { session, error } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json(
        { error: error || 'Unauthorized: Authentication required.' },
        { status: 401 }
      )
    }
    if (session.user.type === 'MEMBER' || (session.user.role?.slug || '').toUpperCase() === 'MEMBER') {
      return NextResponse.json(
        { error: 'Forbidden: Members cannot modify member records.', code: 'FORBIDDEN' },
        { status: 403 }
      )
    }

    const body = await req.json()
    const userCaps = session.user.role?.capabilities || []
    const roleSlug = (session.user.role?.slug || '').toLowerCase()
    const isOwner = roleSlug === 'owner' || roleSlug === 'owner_admin'
    const { prisma } = await import('@/lib/prisma')

    // Audit Log sync from lib/audit.ts (strict aud_ namespace, append-only, server-enforced actor)
    if (body.action === 'LOG_AUDIT' && body.entry) {
      const { isValidNamespaceId } = await import('@/lib/coachnote-guard')
      const entry = body.entry
      if (!entry?.id || !isValidNamespaceId(entry.id, ['aud_'])) {
        return NextResponse.json(
          { error: 'Invalid audit entry id namespace.' },
          { status: 400 }
        )
      }
      const safeId = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const safeEntry = {
        ...entry,
        id: safeId,
        actor: {
          id: session.user.id,
          name: session.user.name,
          email: session.user.email || '',
          role: session.user.role?.name || 'Staff',
        },
      }
      await prisma.coachNote.create({
        data: {
          id: safeId,
          authorId: 'SYSTEM_AUDIT',
          memberId: safeEntry.entityId || 'system',
          body: JSON.stringify(safeEntry),
        },
      }).catch(() => null)
      return NextResponse.json({ success: true })
    }

    // Invoice sync from lib/billing.ts
    if (body.action === 'SYNC_INVOICE' && body.invoice) {
      const inv = body.invoice
      const invNum = String(inv.invoiceNumber || '')
      const isPosInvoice = invNum.startsWith('DNA/POS/') || invNum.startsWith('POS/') || invNum.startsWith('POS-')
      const allowFrontDeskPos =
        String(session.user.role?.slug || '').toLowerCase() === 'front_desk' && isPosInvoice && inv.status !== 'void'
      if (!isOwner && !userCaps.includes('billing.create') && !allowFrontDeskPos) {
        return NextResponse.json(
          { error: 'Forbidden: Billing create permission required to record invoices.', code: 'FORBIDDEN' },
          { status: 403 }
        )
      }
      const isMasked = (p?: string | null) => !p || /[*X•]/.test(p)
      const isGuestSale = String(inv.memberId || '').startsWith('guest_')
      const targetMemberId = isGuestSale
        ? 'guest_walkin_powai'
        : inv.memberId || 'guest_walkin_powai'
      let memberExists = await prisma.member.findUnique({ where: { id: targetMemberId } })
      if (!memberExists) {
        const isWalkinFallback = targetMemberId === 'guest_walkin_powai'
        const nameParts = String(isWalkinFallback ? 'Walk-In Guest' : inv.memberName || 'Walk-in Member').trim().split(/\s+/)
        const firstName = nameParts[0] || 'Member'
        const lastName = nameParts.slice(1).join(' ') || 'DNA360'
        memberExists = await prisma.member.upsert({
          where: { id: targetMemberId },
          update: {},
          create: {
            id: targetMemberId,
            memberCode: isWalkinFallback ? 'DNA-WALKIN-001' : `DNA-2026-${Date.now().toString().slice(-4)}`,
            firstName,
            lastName,
            name: isWalkinFallback ? 'Walk-In Guest' : inv.memberName || 'Walk-in Member',
            phone: isMasked(inv.memberPhone) ? '+919324462384' : inv.memberPhone,
            email: isWalkinFallback ? null : inv.memberEmail || null,
            joinedDate: inv.issueDate || toLocalDateStr(),
            status: isWalkinFallback ? 'inactive' : 'active',
          },
        }).catch(() => null)
      }
      let effectiveInvoiceNumber = inv.invoiceNumber
      if (memberExists) {
        const collision = await prisma.invoice.findUnique({
          where: { invoiceNumber: effectiveInvoiceNumber },
          select: { id: true },
        }).catch(() => null)
        if (collision && collision.id !== inv.id) {
          effectiveInvoiceNumber = `${effectiveInvoiceNumber}-${Date.now().toString().slice(-4)}`
        }
        const safePhone = isMasked(inv.memberPhone) ? memberExists.phone : inv.memberPhone
        const existingInvDb = await prisma.invoice
          .findUnique({ where: { id: inv.id }, select: { status: true, paidAmountMinor: true, dueAmountMinor: true } })
          .catch(() => null)
        // Never allow a late pending SYNC_INVOICE to clobber an already-paid DB invoice
        const keepPaid =
          existingInvDb?.status === 'paid' && inv.status !== 'void'
        await prisma.invoice.upsert({
          where: { id: inv.id },
          update: keepPaid
            ? {}
            : {
                status: inv.status || 'paid',
                paidAmountMinor: BigInt(inv.paidAmountMinor || 0),
                dueAmountMinor: BigInt(inv.dueAmountMinor || 0),
                ...(inv.voidReason ? { notes: inv.notes || `Voided: ${inv.voidReason}` } : {}),
              },
          create: {
            id: inv.id,
            invoiceNumber: effectiveInvoiceNumber,
            memberId: memberExists.id,
            memberName: inv.memberName || memberExists.name,
            memberPhone: safePhone,
            memberEmail: inv.memberEmail || memberExists.email,
            status: inv.status || 'paid',
            subtotalMinor: BigInt(inv.subtotalMinor || 0),
            taxableMinor: BigInt(inv.taxableMinor || 0),
            cgstMinor: BigInt(inv.cgstMinor || 0),
            sgstMinor: BigInt(inv.sgstMinor || 0),
            grandTotalMinor: BigInt(inv.grandTotalMinor || 0),
            paidAmountMinor: BigInt(inv.paidAmountMinor || 0),
            dueAmountMinor: BigInt(inv.dueAmountMinor || 0),
            issueDate: inv.issueDate || toLocalDateStr(),
            dueDate: inv.dueDate || toLocalDateStr(),
            salesRepName: inv.salesRepName || 'Front Desk',
            notes: inv.notes || null,
          },
        })

        if (Array.isArray(inv.payments)) {
          for (const p of inv.payments) {
            // Dedupe payments by transactionRef so verify-payment + SYNC_INVOICE never double-record
            if (p.transactionRef) {
              const dupPay = await prisma.payment.findFirst({
                where: { invoiceId: inv.id, transactionRef: p.transactionRef },
                select: { id: true },
              }).catch(() => null)
              if (dupPay) continue
            }
            await prisma.payment.upsert({
              where: { id: p.id },
              update: {},
              create: {
                id: p.id,
                invoiceId: inv.id,
                mode: p.mode || 'UPI',
                amountMinor: BigInt(p.amountMinor || 0),
                transactionRef: p.transactionRef || null,
              },
            })
          }
        }
      }
      return NextResponse.json({ success: true, invoiceNumber: effectiveInvoiceNumber })
    }

    // Create / Upsert Member (from MemberOnboardingModal / createMember)
    if (!isOwner && !userCaps.includes('members.enrol') && !userCaps.includes('members.edit')) {
      return NextResponse.json(
        { error: 'Forbidden: Member enrolment or edit permission required.', code: 'FORBIDDEN' },
        { status: 403 }
      )
    }
    const m = body.member || body
    if (!m || !m.id) {
      return NextResponse.json({ error: 'Member payload required' }, { status: 400 })
    }

    const isMaskedPhone = (p?: string | null) => !p || /[*X•]/.test(p)
    const SHARED_DESK_LAST10 = new Set(['9324462384', '8422824228'])
    const existingById = await prisma.member
      .findUnique({ where: { id: m.id }, select: { id: true } })
      .catch(() => null)

    if (!existingById && !isMaskedPhone(m.phone)) {
      const last10 = String(m.phone).replace(/\D/g, '').slice(-10)
      if (last10.length === 10 && !SHARED_DESK_LAST10.has(last10)) {
        const dup = await prisma.member
          .findFirst({
            where: {
              phone: { endsWith: last10 },
              NOT: { email: { startsWith: 'deleted_' } },
            },
            select: { id: true, name: true, memberCode: true },
          })
          .catch(() => null)
        if (dup) {
          return NextResponse.json(
            {
              error: `A member with this phone number already exists (${dup.name} · ${dup.memberCode}).`,
              code: 'DUPLICATE_PHONE',
            },
            { status: 409 }
          )
        }
      }
    }

    // Prevent memberCode @unique P2002 collision on concurrent onboarding / deletions
    let createMemberCode = m.member_code || m.memberCode || `DNA-POW-${Date.now().toString().slice(-4)}`
    if (!existingById) {
      const codeTaken = await prisma.member
        .findUnique({ where: { memberCode: createMemberCode }, select: { id: true } })
        .catch(() => null)
      if (codeTaken && codeTaken.id !== m.id) {
        createMemberCode = `DNA-POW-${Date.now().toString().slice(-5)}${Math.floor(Math.random() * 9)}`
      }
    }

    const normalizedPhone = isMaskedPhone(m.phone) ? undefined : normaliseIndianPhone(String(m.phone))
    const upserted = await prisma.member.upsert({
      where: { id: m.id },
      update: {
        ...(m.member_code ? { memberCode: m.member_code } : {}),
        firstName: m.first_name || m.firstName || undefined,
        lastName: m.last_name || m.lastName || undefined,
        name: m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim() || undefined,
        email: m.email ?? undefined,
        phone: normalizedPhone,
        gender: m.gender ?? undefined,
        dob: m.dob !== undefined ? m.dob : undefined,
        status: m.status ?? undefined,
        attendanceStreak: typeof m.attendance_streak === 'number' ? m.attendance_streak : undefined,
        totalCheckIns: typeof m.total_check_ins === 'number' ? m.total_check_ins : undefined,
        lastVisitAt: m.last_visit_at ? new Date(m.last_visit_at) : undefined,
        blacklisted: typeof m.blacklisted === 'boolean' ? m.blacklisted : undefined,
        blacklistReason: m.blacklist_reason !== undefined ? m.blacklist_reason : undefined,
        complimentary: typeof m.complimentary === 'boolean' ? m.complimentary : undefined,
        specialInclusions: m.special_inclusions !== undefined ? m.special_inclusions : undefined,
        assignedTrainerId: m.assigned_trainer_id !== undefined ? m.assigned_trainer_id : undefined,
        assignedTrainerName: m.assigned_trainer_name !== undefined ? m.assigned_trainer_name : undefined,
        adjustmentCreditsRemaining: typeof m.adjustment_credits_remaining === 'number' ? m.adjustment_credits_remaining : undefined,
        lifetimeValue: typeof m.lifetime_value === 'number' ? BigInt(Math.round(m.lifetime_value)) : undefined,
      },
      create: {
        id: m.id,
        memberCode: createMemberCode,
        firstName: m.first_name || m.firstName || 'Member',
        lastName: m.last_name || m.lastName || '',
        name: m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim(),
        email: m.email || null,
        phone: m.phone || '+919324462384',
        gender: m.gender || 'other',
        dob: m.dob || null,
        joinedDate: m.joined_date || toLocalDateStr(),
        status: m.status || 'active',
        attendanceStreak: m.attendance_streak || 0,
        totalCheckIns: m.total_check_ins || 0,
        lastVisitAt: m.last_visit_at ? new Date(m.last_visit_at) : null,
        blacklisted: !!m.blacklisted,
        blacklistReason: m.blacklist_reason || null,
        complimentary: !!m.complimentary,
        specialInclusions: m.special_inclusions || null,
        referredBy: m.referred_by || null,
        referralCode: m.referral_code || null,
        lifetimeValue: BigInt(Math.round(m.lifetime_value || 0)),
        adjustmentCreditsRemaining: m.adjustment_credits_remaining ?? 2,
        assignedTrainerId: m.assigned_trainer_id || null,
        assignedTrainerName: m.assigned_trainer_name || null,
      },
    })

    // Immediately revoke all active sessions when a member is blacklisted
    if (m.blacklisted === true || m.status === 'blacklisted') {
      await revokeAllSessionsForUser(upserted.id)
    }

    // Keep physical eSSL door access synchronized with blacklist / freeze / active status
    if (process.env.NODE_ENV !== 'test') {
      try {
        const { DEFAULT_ESSL_CONFIG } = await import('@/lib/essl')
        const { queueAdmsCommandPersistent, buildAdmsBlockCommand } = await import('@/lib/essl-adms-store')
        if (m.blacklisted === true || m.status === 'blacklisted' || m.status === 'frozen') {
          queueAdmsCommandPersistent(
            DEFAULT_ESSL_CONFIG.deviceCode,
            buildAdmsBlockCommand(upserted.memberCode, 'Block')
          ).catch(() => {})
        } else if (m.blacklisted === false && m.status === 'active') {
          queueAdmsCommandPersistent(
            DEFAULT_ESSL_CONFIG.deviceCode,
            buildAdmsBlockCommand(upserted.memberCode, 'Unblock')
          ).catch(() => {})
        }
      } catch {
        // non-blocking hardware sync
      }
    }

    // Sync active_memberships if provided
    if (Array.isArray(m.active_memberships)) {
      for (const ms of m.active_memberships) {
        if (!ms?.id) continue
        await prisma.membership.upsert({
          where: { id: ms.id },
          update: {
            productName: ms.product_name || ms.productName,
            expiryDate: ms.expiry_date || ms.expiryDate || null,
            status: ms.status || 'active',
            sessionsRemaining: ms.sessions_remaining ?? ms.sessionsRemaining ?? null,
            sessionsTotal: ms.sessions_total ?? ms.sessionsTotal ?? null,
            sessionsConsumed: ms.sessions_consumed ?? ms.sessionsConsumed ?? 0,
          },
          create: {
            id: ms.id,
            memberId: upserted.id,
            productId: ms.product_id || ms.productId || 'prod_001',
            productName: ms.product_name || ms.productName || 'Gym Membership',
            category: ms.product_category || ms.category || 'gym_membership',
            enrolmentDate: ms.enrolment_date || toLocalDateStr(),
            activationDate: ms.activation_date || toLocalDateStr(),
            expiryDate: ms.expiry_date || ms.expiryDate || null,
            amountPaid: BigInt(Math.round(ms.amount_paid || 0)),
            discountAmount: BigInt(Math.round(ms.discount_amount || 0)),
            taxRate: ms.tax_rate ?? 0.05,
            status: ms.status || 'active',
            invoiceId: ms.invoice_id || null,
            invoiceNumber: ms.invoice_number || null,
            sessionsTotal: ms.sessions_total ?? null,
            sessionsConsumed: ms.sessions_consumed ?? 0,
            sessionsRemaining: ms.sessions_remaining ?? null,
          },
        })
      }
    }

    // Expire superseded past_memberships if provided (e.g., on renewal)
    if (Array.isArray(m.past_memberships) && m.past_memberships.length > 0) {
      const pastIds = m.past_memberships.map((ms: any) => ms?.id).filter(Boolean)
      if (pastIds.length > 0) {
        await prisma.membership
          .updateMany({
            where: { id: { in: pastIds }, memberId: upserted.id, status: 'active' },
            data: { status: 'expired' },
          })
          .catch(() => null)
      }
    }

    // Sync latest fitness_metric if provided
    if (Array.isArray(m.fitness_metrics) && m.fitness_metrics.length > 0) {
      const latest = m.fitness_metrics[0]
      if (latest && (latest.weight_kg || latest.weightKg)) {
        const metricId = latest.id || `fit_${upserted.id}_${Date.now()}`
        await prisma.bodyMetric.upsert({
          where: { id: metricId },
          update: {
            weightKg: Number(latest.weight_kg ?? latest.weightKg) || null,
            bodyFatPct: Number(latest.body_fat_pct ?? latest.bodyFatPct) || null,
            measurements: {
              muscleMassKg: Number(latest.muscle_mass_kg ?? latest.muscleMassKg) || null,
            },
          },
          create: {
            id: metricId,
            memberId: upserted.id,
            recordedAt: latest.recorded_at ? new Date(latest.recorded_at) : new Date(),
            weightKg: Number(latest.weight_kg ?? latest.weightKg) || null,
            bodyFatPct: Number(latest.body_fat_pct ?? latest.bodyFatPct) || null,
            measurements: {
              muscleMassKg: Number(latest.muscle_mass_kg ?? latest.muscleMassKg) || null,
            },
            photoKeys: [],
            recordedById: upserted.id,
          },
        }).catch(() => null)
      }
    }

    return NextResponse.json({ success: true, memberId: upserted.id })
  } catch (err: any) {
    console.warn('POST /api/members sync error:', err)
    return NextResponse.json({ error: err.message || 'Failed to sync member' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  const { session, error } = await getServerSession(req)
  if (!session?.user) {
    return NextResponse.json(
      { error: error || 'Unauthorized: Authentication required.' },
      { status: 401 }
    )
  }
  if (session.user.type === 'MEMBER' || (session.user.role?.slug || '').toUpperCase() === 'MEMBER') {
    return NextResponse.json(
      { error: 'Forbidden: Members cannot modify member records.', code: 'FORBIDDEN' },
      { status: 403 }
    )
  }
  return POST(req)
}

export async function DELETE(req: NextRequest) {
  try {
    const { session, error } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json(
        { error: error || 'Unauthorized: Authentication required.' },
        { status: 401 }
      )
    }
    if (session.user.type === 'MEMBER' || (session.user.role?.slug || '').toUpperCase() === 'MEMBER') {
      return NextResponse.json(
        { error: 'Forbidden: Members cannot delete member records.', code: 'FORBIDDEN' },
        { status: 403 }
      )
    }
    const delCaps = session.user.role?.capabilities || []
    const delRole = (session.user.role?.slug || '').toLowerCase()
    const canDelete = delRole === 'owner' || delRole === 'owner_admin' || delCaps.includes('members.delete')
    if (!canDelete) {
      return NextResponse.json(
        { error: 'Forbidden: Only authorized administrators can delete member records.', code: 'FORBIDDEN' },
        { status: 403 }
      )
    }

    const url = new URL(req.url)
    const memberId = url.searchParams.get('id')
    if (!memberId) {
      return NextResponse.json({ error: 'id required' }, { status: 400 })
    }
    const { prisma } = await import('@/lib/prisma')
    await prisma.member.delete({ where: { id: memberId } }).catch(() => null)
    return NextResponse.json({ success: true })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete member' }, { status: 500 })
  }
}
