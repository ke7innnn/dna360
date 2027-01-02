import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import { prisma } from '@/lib/prisma'
import { toLocalDateStr, localDateOffset, parseLocalDate } from '@/lib/dates'
import {
  computeLiveMemberStatusFromDates,
  isMembershipCurrentlyValid,
  deriveHappyHoursWindow,
} from '@/lib/live-status'
import { isPersonalTrainingMembership, isSessionPackMembership } from '@/lib/plan-pricing'
import { revokeAllSessionsForUser } from '@/lib/server-auth'

export const dynamic = 'force-dynamic'

const DAY_MS = 24 * 60 * 60 * 1000

function daysUntil(dateStr?: string | null): number {
  if (!dateStr) return 0
  const diff = parseLocalDate(dateStr).getTime() - parseLocalDate(toLocalDateStr()).getTime()
  return Math.max(0, Math.round(diff / DAY_MS))
}

const PROFILE_VIEW_STAFF_ROLES = new Set([
  'OWNER',
  'OWNER_ADMIN',
  'FRONT_DESK',
  'SALES_HEAD',
  'SALES_CONSULTANT',
  'FITNESS_CONSULTANT',
  'HR_HEAD',
  'SUPERVISOR',
  'HEAD_TRAINER',
  'MANAGER',
  'MARKETING_HEAD',
])

const PROFILE_EDIT_STAFF_ROLES = new Set([
  'OWNER',
  'OWNER_ADMIN',
  'FRONT_DESK',
  'SALES_HEAD',
  'SALES_CONSULTANT',
  'FITNESS_CONSULTANT',
  'SUPERVISOR',
  'HEAD_TRAINER',
])

async function resolveTargetMember(req: NextRequest, bodyMemberId?: string | null) {
  const { session } = await getServerSession(req)
  if (!session?.user) return { member: null, forbidden: false, user: null, isMember: false }

  const roleSlug = (session.user.role?.slug || '').toUpperCase()
  const isMember = session.user.type === 'MEMBER' || roleSlug === 'MEMBER'

  const url = new URL(req.url)
  const targetMemberId = isMember
    ? session.user.id
    : bodyMemberId || url.searchParams.get('memberId') || session.user.id

  if (!targetMemberId) return { member: null, forbidden: false, user: session.user, isMember }

  const orConditions: any[] = isMember
    ? [{ id: session.user.id }]
    : [
        { id: targetMemberId },
        { memberCode: targetMemberId },
        { email: targetMemberId },
        { phone: targetMemberId },
        { name: { equals: targetMemberId, mode: 'insensitive' } },
      ]

  let member = await prisma.member.findFirst({
    where: {
      OR: orConditions,
    },
    include: {
      memberships: {
        orderBy: { createdAt: 'desc' },
      },
      bookings: {
        where: {
          status: { in: ['confirmed', 'waitlisted'] },
        },
        include: {
          session: true,
        },
        orderBy: {
          bookedAt: 'desc',
        },
        take: 10,
      },
      ptSessionLogs: {
        orderBy: {
          date: 'desc',
        },
        take: 10,
      },
    },
  })

  // Safe member fallback only if exact session ID was not found (e.g. legacy seeded mapping)
  if (!member && isMember && (session.user.email || session.user.phone)) {
    member = await prisma.member.findFirst({
      where: {
        OR: [
          ...(session.user.email ? [{ email: session.user.email }] : []),
          ...(session.user.phone ? [{ phone: session.user.phone }] : []),
        ],
      },
      include: {
        memberships: { orderBy: { createdAt: 'desc' } },
        bookings: {
          where: { status: { in: ['confirmed', 'waitlisted'] } },
          include: { session: true },
          orderBy: { bookedAt: 'desc' },
          take: 10,
        },
        ptSessionLogs: { orderBy: { date: 'desc' }, take: 10 },
      },
    })
  }

  if (!member) {
    return { member: null, forbidden: false, user: session.user, isMember }
  }

  if (!isMember) {
    const isTrainer = roleSlug === 'TRAINER' || roleSlug === 'GENERAL_TRAINER' || roleSlug === 'MASSEUR'
    const isAllStaff = PROFILE_VIEW_STAFF_ROLES.has(roleSlug)
    if (isTrainer) {
      const assigned =
        member.assignedTrainerId === session.user.id ||
        Boolean(session.user.assignedClientIds?.includes(member.id))
      if (!assigned && member.id !== session.user.id) {
        return { member: null, forbidden: true, user: session.user, isMember }
      }
    } else if (!isAllStaff && member.id !== session.user.id) {
      return { member: null, forbidden: true, user: session.user, isMember }
    }
  }

  return { member, forbidden: false, user: session.user, isMember }
}

export async function GET(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { member, forbidden } = await resolveTargetMember(req)

    if (forbidden) {
      return NextResponse.json({ error: 'Forbidden: Access denied for this member profile.' }, { status: 403 })
    }

    if (!member) {
      return NextResponse.json(
        { error: 'Member not found in database' },
        { status: 404 }
      )
    }

    // Fetch latest body metrics, active program, freeze requests, staff notes, invoices, and workout logs in parallel
    const [recentMetrics, activeProgram, freezeNotes, staffNoteRows, invoiceRows, recentWorkouts] = await Promise.all([
      prisma.bodyMetric.findMany({
        where: { memberId: member.id },
        orderBy: { recordedAt: 'desc' },
        take: 15,
      }).catch(() => []),
      prisma.memberProgram.findFirst({
        where: { memberId: member.id, status: 'ACTIVE' },
        orderBy: { startDate: 'desc' },
      }).catch(() => null),
      prisma.coachNote.findMany({
        where: { authorId: 'FREEZE_REQUEST', memberId: member.id },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }).catch(() => []),
      prisma.coachNote.findMany({
        where: { authorId: 'STAFF_NOTE', memberId: member.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }).catch(() => []),
      prisma.invoice.findMany({
        where: { memberId: member.id },
        include: { payments: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }).catch(() => []),
      prisma.workoutSession.findMany({
        where: { memberId: member.id },
        include: {
          exercises: {
            include: { setLogs: true, exercise: true },
          },
        },
        orderBy: { scheduledDate: 'desc' },
        take: 10,
      }).catch(() => []),
    ])
    const latestMetric = recentMetrics[0] || null

    const liveStatus = computeLiveMemberStatusFromDates(member)
    const activeValidMemberships = member.memberships.filter((ms) => isMembershipCurrentlyValid(ms, true))
    const activeGymMs = activeValidMemberships.find((m) => m.category === 'gym_membership')
    const primaryMs = activeGymMs || activeValidMemberships[0] || member.memberships[0]

    // Strictly classify real 1-on-1 Personal Training (NEVER Fitzone / Spinning / Massage / Pilates!)
    const ptMs = member.memberships.find(
      (m) => isMembershipCurrentlyValid(m, false) && isPersonalTrainingMembership(m)
    )
    const sessionPackMs = member.memberships.find(
      (m) => isMembershipCurrentlyValid(m, false) && isSessionPackMembership(m)
    )

    const expiry = primaryMs?.expiryDate || null

    const freezeRequests = freezeNotes
      .map((n) => {
        try {
          return JSON.parse(n.body)
        } catch {
          return null
        }
      })
      .filter(Boolean)

    const staffNotes = staffNoteRows
      .map((n) => {
        try {
          return JSON.parse(n.body)
        } catch {
          return null
        }
      })
      .filter(Boolean)

    const invoices = invoiceRows.map((inv) => ({
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      issueDate: inv.issueDate,
      dueDate: inv.dueDate,
      status: inv.status,
      grandTotalMinor: Number(inv.grandTotalMinor || 0),
      paidAmountMinor: Number(inv.paidAmountMinor || 0),
      dueAmountMinor: Number(inv.dueAmountMinor || 0),
      taxableMinor: Number(inv.taxableMinor || 0),
      cgstMinor: Number(inv.cgstMinor || 0),
      sgstMinor: Number(inv.sgstMinor || 0),
      notes: inv.notes || '',
      payments: (inv.payments || []).map((p) => ({
        id: p.id,
        mode: p.mode,
        amountMinor: Number(p.amountMinor || 0),
        transactionRef: p.transactionRef || null,
        recordedAt: p.recordedAt?.toISOString() || null,
      })),
    }))

    const profile = {
      memberId: member.id,
      memberName: member.name,
      memberCode: member.memberCode,
      phone: member.phone,
      email: member.email || '',
      gender: member.gender,
      dob: member.dob,
      joinedDate: member.joinedDate,
      status: liveStatus,
      blacklisted: Boolean(member.blacklisted),
      blacklistReason: member.blacklistReason || null,
      referralCode: member.referralCode || member.memberCode,
      lifetimeValue: Number(member.lifetimeValue || 0),
      planName: primaryMs?.productName || 'No active plan',
      planTier: primaryMs?.productName || 'No active plan',
      branchName: 'DNA 360 Powai',
      expiryDate: expiry,
      daysRemaining: daysUntil(expiry),
      activePlans: activeValidMemberships
        .map((ms) => ({
          id: ms.id,
          productId: ms.productId,
          productName: ms.productName,
          category: ms.category,
          activationDate: ms.activationDate || ms.enrolmentDate,
          expiryDate: ms.expiryDate,
          daysRemaining: daysUntil(ms.expiryDate),
          amountPaid: Number(ms.amountPaid || 0),
          sessionsRemaining: ms.sessionsRemaining,
          sessionsTotal: ms.sessionsTotal,
          accessWindow: deriveHappyHoursWindow(ms.productName, ms.category),
        })),
      attendanceStreak: member.attendanceStreak ?? 0,
      totalVisits: member.totalCheckIns ?? 0,
      lastVisitAt: member.lastVisitAt?.toISOString() || null,
      ptSessionsRemaining: ptMs?.sessionsRemaining ?? 0,
      ptSessionsTotal: ptMs?.sessionsTotal ?? 0,
      sessionPack: sessionPackMs
        ? {
            productName: sessionPackMs.productName,
            category: sessionPackMs.category,
            sessionsRemaining: sessionPackMs.sessionsRemaining ?? 0,
            sessionsTotal: sessionPackMs.sessionsTotal ?? 0,
            expiryDate: sessionPackMs.expiryDate,
          }
        : null,
      assignedTrainer: member.assignedTrainerName || null,
      assignedTrainerId: member.assignedTrainerId || null,
      specialInclusions: member.specialInclusions || null,
      adjustmentCreditsRemaining: member.adjustmentCreditsRemaining ?? 0,
      activeProgram: activeProgram || null,
      freezeRequests,
      staffNotes,
      invoices,
      recentWorkouts: recentWorkouts.map((w) => ({
        id: w.id,
        title: w.title,
        status: w.status,
        scheduledDate: w.scheduledDate?.toISOString() || null,
        completedAt: w.completedAt?.toISOString() || null,
        perceivedEffort: w.perceivedEffort,
        memberFeedback: w.memberFeedback,
        exerciseCount: w.exercises?.length || 0,
      })),
      recentBookings: (member.bookings || []).map((b) => ({
        id: b.id,
        sessionId: b.sessionId,
        title: b.session.title,
        date: b.session.date,
        time: `${b.session.startTime} - ${b.session.endTime}`,
        studio: b.session.studioName,
        instructor: b.session.instructorName,
        status: b.status,
      })),
      recentPtLogs: member.ptSessionLogs.map((l) => ({
        id: l.id,
        date: l.date,
        trainerName: l.trainerName,
        workoutFocus: l.workoutFocus,
        durationMinutes: l.durationMinutes,
        status: l.status,
      })),
      biometrics: latestMetric
        ? {
            recordedAt: latestMetric.recordedAt.toISOString(),
            weightKg: latestMetric.weightKg,
            bodyFatPct: latestMetric.bodyFatPct,
            measurements: latestMetric.measurements,
          }
        : null,
      fitnessMetrics: recentMetrics.map((m) => ({
        id: m.id,
        recordedAt: m.recordedAt.toISOString(),
        weightKg: m.weightKg,
        bodyFatPct: m.bodyFatPct,
        muscleMassKg: (m.measurements as any)?.muscleMassKg ?? null,
        measurements: m.measurements,
      })),
    }

    return NextResponse.json({ success: true, profile })
  } catch (err: any) {
    console.error('Member profile GET error:', err)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json()
    const { member, forbidden, isMember } = await resolveTargetMember(req, body.memberId)

    if (forbidden) {
      return NextResponse.json({ error: 'Forbidden: Access denied to modify this member.' }, { status: 403 })
    }

    if (!member) {
      return NextResponse.json({ error: 'Member not found in database' }, { status: 404 })
    }

    const action = body.action || 'UPDATE_PROFILE'
    const roleSlug = (session.user.role?.slug || '').toUpperCase()
    const todayLocal = toLocalDateStr()
    const yesterdayLocal = localDateOffset(-1)
    const lastVisitLocal = member.lastVisitAt ? toLocalDateStr(member.lastVisitAt) : null
    const computeNextStreak = (currentStreak: number, lastLocal: string | null) => {
      if (lastLocal === todayLocal) return Math.max(1, currentStreak || 0)
      if (lastLocal === yesterdayLocal) return (currentStreak || 0) + 1
      return 1
    }
    const liveStatus = computeLiveMemberStatusFromDates(member, todayLocal)
    const isRestrictedMember =
      Boolean(member.blacklisted) ||
      liveStatus === 'blacklisted' ||
      liveStatus === 'frozen' ||
      liveStatus === 'inactive'

    // 0. Gate Check-In -> active-status guard + 30-min dedup cooldown + real streak reset
    if (action === 'GATE_CHECKIN') {
      if (isRestrictedMember) {
        return NextResponse.json(
          {
            error: `Access denied: Account is ${member.blacklisted ? 'blacklisted' : liveStatus}.`,
          },
          { status: 403 }
        )
      }
      const now = new Date()
      if (member.lastVisitAt && now.getTime() - member.lastVisitAt.getTime() < 30 * 60 * 1000) {
        return NextResponse.json({
          success: true,
          deduplicated: true,
          attendanceStreak: member.attendanceStreak,
          totalVisits: member.totalCheckIns,
          lastVisitAt: member.lastVisitAt.toISOString(),
        })
      }
      const updatedMember = await prisma.member.update({
        where: { id: member.id },
        data: {
          totalCheckIns: { increment: 1 },
          attendanceStreak: computeNextStreak(member.attendanceStreak || 0, lastVisitLocal),
          lastVisitAt: now,
        },
      })
      return NextResponse.json({
        success: true,
        attendanceStreak: updatedMember.attendanceStreak,
        totalVisits: updatedMember.totalCheckIns,
        lastVisitAt: updatedMember.lastVisitAt?.toISOString(),
      })
    }

    // 1. Complete workout session -> real daily streak + no double-count if already checked in today
    if (action === 'COMPLETE_WORKOUT') {
      const now = new Date()
      const updatedMember = await prisma.member.update({
        where: { id: member.id },
        data: {
          attendanceStreak: computeNextStreak(member.attendanceStreak || 0, lastVisitLocal),
          ...(lastVisitLocal !== todayLocal ? { totalCheckIns: { increment: 1 } } : {}),
          lastVisitAt: now,
        },
      })

      let workoutSession = null
      try {
        workoutSession = await prisma.workoutSession.create({
          data: {
            memberId: member.id,
            memberProgramId: body.memberProgramId || null,
            title: body.title || 'Freestyle Workout',
            scheduledDate: now,
            startedAt: body.startedAt
              ? new Date(body.startedAt)
              : new Date(now.getTime() - (Number(body.durationSeconds) || 1800) * 1000),
            completedAt: now,
            status: 'COMPLETED',
            memberFeedback: body.feedback || `Volume: ${body.totalVolumeKg || 0} kg`,
            perceivedEffort: Number(body.rpe) || 8,
          },
        })
      } catch (e) {
        console.warn('WorkoutSession DB log note:', e)
      }

      return NextResponse.json({
        success: true,
        attendanceStreak: updatedMember.attendanceStreak,
        totalVisits: updatedMember.totalCheckIns,
        lastVisitAt: updatedMember.lastVisitAt?.toISOString(),
        workoutSession,
      })
    }

    // 2. Freeze Request: Member submits PENDING request for admin review; Staff executes atomic freeze approval
    if (action === 'FREEZE_REQUEST' || action === 'APPROVE_FREEZE') {
      const rawDays = Number(body.daysCount)
      const daysCount = Number.isFinite(rawDays) ? Math.round(rawDays) : 14

      if (daysCount < 1 || daysCount > 60) {
        return NextResponse.json(
          { error: 'Freeze duration must be between 1 and 60 days.' },
          { status: 400 }
        )
      }

      if (isMember) {
        if (isRestrictedMember) {
          return NextResponse.json(
            { error: `Cannot request freeze while account is ${member.blacklisted ? 'blacklisted' : liveStatus}.` },
            { status: 403 }
          )
        }
        const requestedStart = body.startDate ? String(body.startDate).slice(0, 10) : todayLocal
        if (requestedStart < todayLocal) {
          return NextResponse.json(
            { error: 'Freeze start date cannot be in the past.' },
            { status: 400 }
          )
        }
        const existingPending = await prisma.coachNote.findMany({
          where: { authorId: 'FREEZE_REQUEST', memberId: member.id },
          orderBy: { createdAt: 'desc' },
          take: 5,
        })
        const hasPending = existingPending.some((n) => {
          try {
            return JSON.parse(n.body)?.status === 'pending'
          } catch {
            return false
          }
        })
        if (hasPending) {
          return NextResponse.json(
            { error: 'You already have a pending freeze request awaiting front-desk review.' },
            { status: 409 }
          )
        }

        const reqRecord = {
          id: `fr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          memberId: member.id,
          memberName: member.name,
          status: 'pending',
          daysCount,
          startDate: body.startDate || toLocalDateStr(),
          endDate: body.endDate || '',
          reason: String(body.reason || 'Personal / Travel').slice(0, 240),
          requestedAt: new Date().toISOString(),
        }

        await prisma.coachNote.create({
          data: {
            id: reqRecord.id,
            authorId: 'FREEZE_REQUEST',
            memberId: member.id,
            body: JSON.stringify(reqRecord),
          },
        })

        return NextResponse.json({
          success: true,
          status: 'pending',
          request: reqRecord,
          message: 'Freeze request submitted for front-desk approval.',
        })
      }

      // Staff-approved freeze (single extension inside transaction)
      if (!PROFILE_EDIT_STAFF_ROLES.has(roleSlug)) {
        return NextResponse.json({ error: 'Forbidden: Staff permission required to approve freezes.' }, { status: 403 })
      }

      const activeMs =
        member.memberships.find((m) => m.status === 'active' && m.category === 'gym_membership') ||
        member.memberships.find((m) => m.status === 'active')
      let newExpiry: string | null = activeMs?.expiryDate || null

      await prisma.$transaction(async (tx) => {
        if (activeMs && activeMs.expiryDate) {
          const currentExp = parseLocalDate(activeMs.expiryDate)
          currentExp.setDate(currentExp.getDate() + daysCount)
          newExpiry = toLocalDateStr(currentExp)

          await tx.membership.update({
            where: { id: activeMs.id },
            data: { expiryDate: newExpiry },
          })
        }

        const freezeSummary = `Frozen (${daysCount}d: ${body.startDate || ''} to ${body.endDate || ''}) - ${body.reason || 'Approved by staff'}`
        await tx.member.update({
          where: { id: member.id },
          data: {
            status: 'frozen',
            specialInclusions: member.specialInclusions
              ? `${member.specialInclusions} | ${freezeSummary}`
              : freezeSummary,
          },
        })

        if (body.requestId) {
          const note = await tx.coachNote.findUnique({ where: { id: body.requestId } })
          if (!note || note.authorId !== 'FREEZE_REQUEST' || note.memberId !== member.id) {
            throw new Error('FREEZE_REQUEST_NOT_FOUND')
          }
          const parsed = JSON.parse(note.body || '{}')
          if (parsed.status !== 'pending') {
            throw new Error('FREEZE_ALREADY_APPROVED')
          }
          parsed.status = 'approved'
          parsed.approvedBy = session.user.name
          parsed.approvedAt = new Date().toISOString()
          await tx.coachNote.update({
            where: { id: body.requestId },
            data: { body: JSON.stringify(parsed) },
          })
        }
      })

      // Block physical eSSL door access while membership is frozen
      if (process.env.NODE_ENV !== 'test') {
        try {
          const { DEFAULT_ESSL_CONFIG } = await import('@/lib/essl')
          const { queueAdmsCommandPersistent, buildAdmsBlockCommand } = await import('@/lib/essl-adms-store')
          await queueAdmsCommandPersistent(
            DEFAULT_ESSL_CONFIG.deviceCode,
            buildAdmsBlockCommand(member.memberCode, 'Block')
          )
        } catch {
          // non-blocking hardware sync
        }
      }

      return NextResponse.json({
        success: true,
        status: 'approved',
        newExpiryDate: newExpiry,
        daysExtended: daysCount,
      })
    }

    // 2b. Staff Unfreeze Member -> recomputes live status from memberships and unblocks eSSL door
    if (action === 'UNFREEZE_MEMBER') {
      if (!PROFILE_EDIT_STAFF_ROLES.has(roleSlug)) {
        return NextResponse.json({ error: 'Forbidden: Staff permission required to unfreeze members.' }, { status: 403 })
      }
      const restoredStatus = computeLiveMemberStatusFromDates({
        ...member,
        status: 'active',
        blacklisted: Boolean(member.blacklisted),
      })
      await prisma.member.update({
        where: { id: member.id },
        data: { status: restoredStatus },
      })
      if (process.env.NODE_ENV !== 'test' && restoredStatus !== 'blacklisted' && restoredStatus !== 'inactive') {
        try {
          const { DEFAULT_ESSL_CONFIG } = await import('@/lib/essl')
          const { queueAdmsCommandPersistent, buildAdmsBlockCommand } = await import('@/lib/essl-adms-store')
          await queueAdmsCommandPersistent(
            DEFAULT_ESSL_CONFIG.deviceCode,
            buildAdmsBlockCommand(member.memberCode, 'Unblock')
          )
        } catch {
          // non-blocking hardware sync
        }
      }
      return NextResponse.json({
        success: true,
        status: restoredStatus,
      })
    }

    // 2c. Persist Staff Note in Postgres CoachNote under isolated STAFF_NOTE authorId
    if (action === 'ADD_STAFF_NOTE') {
      if (isMember) {
        return NextResponse.json({ error: 'Forbidden: Staff only.' }, { status: 403 })
      }
      const content = String(body.content || '').trim().slice(0, 1000)
      if (!content) {
        return NextResponse.json({ error: 'Note content required.' }, { status: 400 })
      }
      const noteObj = {
        id: `sn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        authorId: session.user.id,
        authorName: session.user.name,
        authorRole: session.user.role?.name || 'Staff',
        timestamp: new Date().toISOString(),
        content,
        type: body.type || 'general',
      }
      await prisma.coachNote.create({
        data: {
          id: noteObj.id,
          authorId: 'STAFF_NOTE',
          memberId: member.id,
          body: JSON.stringify(noteObj),
        },
      })
      return NextResponse.json({ success: true, note: noteObj })
    }

    // 3. Record Body Metric directly
    if (action === 'RECORD_METRIC') {
      const metric = await prisma.bodyMetric.create({
        data: {
          memberId: member.id,
          recordedAt: body.recordedAt ? new Date(body.recordedAt) : new Date(),
          weightKg: body.weightKg !== undefined && body.weightKg !== null ? Number(body.weightKg) : null,
          bodyFatPct: body.bodyFatPct !== undefined && body.bodyFatPct !== null ? Number(body.bodyFatPct) : null,
          measurements: body.measurements || (body.muscleMassKg ? { muscleMassKg: Number(body.muscleMassKg) } : {}),
          photoKeys: body.photoKeys || [],
          recordedById: session.user.id,
        },
      })

      return NextResponse.json({ success: true, metric })
    }

    // 4. Generic profile update — block members from modifying privileged fields
    const updateData: any = {}
    if (isMember) {
      if (typeof body.mood === 'string' && body.mood.trim()) {
        const cleanMood = body.mood.trim().slice(0, 40)
        await prisma.coachNote.create({
          data: {
            authorId: 'MEMBER_MOOD',
            memberId: member.id,
            body: JSON.stringify({ mood: cleanMood, recordedAt: new Date().toISOString() }),
          },
        }).catch(() => {})
      }
      if (body.coachingMode === 'SELF_COACHED' || body.coachingMode === 'TRAINER_LED') {
        await prisma.coachNote.create({
          data: {
            authorId: 'COACHING_PREF',
            memberId: member.id,
            body: JSON.stringify({ coachingMode: body.coachingMode, updatedAt: new Date().toISOString() }),
          },
        }).catch(() => {})
      }
      return NextResponse.json({ success: true, memberId: member.id })
    }

    if (!PROFILE_EDIT_STAFF_ROLES.has(roleSlug)) {
      return NextResponse.json({ error: 'Forbidden: Management or front-desk role required to modify privileged profile fields.' }, { status: 403 })
    }

    if (typeof body.attendanceStreak === 'number') updateData.attendanceStreak = body.attendanceStreak
    if (typeof body.attendance_streak === 'number') updateData.attendanceStreak = body.attendance_streak
    if (typeof body.totalCheckIns === 'number') updateData.totalCheckIns = body.totalCheckIns
    if (typeof body.total_check_ins === 'number') updateData.totalCheckIns = body.total_check_ins
    if (body.lastVisitAt || body.last_visit_at) {
      updateData.lastVisitAt = new Date(body.lastVisitAt || body.last_visit_at)
    }
    if (body.status) updateData.status = body.status
    if (typeof body.blacklisted === 'boolean') updateData.blacklisted = body.blacklisted
    if (body.blacklistReason !== undefined || body.blacklist_reason !== undefined) {
      updateData.blacklistReason = body.blacklistReason ?? body.blacklist_reason
    }
    if (body.assignedTrainerId !== undefined || body.assigned_trainer_id !== undefined) {
      updateData.assignedTrainerId = body.assignedTrainerId ?? body.assigned_trainer_id
    }
    if (body.assignedTrainerName !== undefined || body.assigned_trainer_name !== undefined) {
      updateData.assignedTrainerName = body.assignedTrainerName ?? body.assigned_trainer_name
    }
    if (typeof body.adjustmentCreditsRemaining === 'number' || typeof body.adjustment_credits_remaining === 'number') {
      updateData.adjustmentCreditsRemaining = body.adjustmentCreditsRemaining ?? body.adjustment_credits_remaining
    }
    if (body.specialInclusions !== undefined || body.special_inclusions !== undefined) {
      updateData.specialInclusions = body.specialInclusions ?? body.special_inclusions
    }
    if (typeof body.lifetimeValue === 'number' || typeof body.lifetime_value === 'number') {
      updateData.lifetimeValue = BigInt(Math.round(body.lifetimeValue ?? body.lifetime_value))
    }

    const updated = Object.keys(updateData).length > 0
      ? await prisma.member.update({ where: { id: member.id }, data: updateData })
      : member

    // Sync blacklist/freeze status changes to eSSL door & revoke active member sessions immediately
    const becameBlacklisted =
      updateData.blacklisted === true || String(updateData.status || '').toLowerCase() === 'blacklisted'
    const becameFrozen = String(updateData.status || '').toLowerCase() === 'frozen'
    const becameUnblocked = updateData.blacklisted === false && !member.blacklisted === false

    if (becameBlacklisted) {
      await revokeAllSessionsForUser(member.id)
    }
    if (process.env.NODE_ENV !== 'test' && (becameBlacklisted || becameFrozen || becameUnblocked)) {
      try {
        const { DEFAULT_ESSL_CONFIG } = await import('@/lib/essl')
        const { queueAdmsCommandPersistent, buildAdmsBlockCommand } = await import('@/lib/essl-adms-store')
        await queueAdmsCommandPersistent(
          DEFAULT_ESSL_CONFIG.deviceCode,
          buildAdmsBlockCommand(member.memberCode, becameUnblocked ? 'Unblock' : 'Block')
        )
      } catch {
        // non-blocking hardware sync
      }
    }

    return NextResponse.json({ success: true, memberId: updated.id })
  } catch (err: any) {
    if (err?.message === 'FREEZE_ALREADY_APPROVED') {
      return NextResponse.json({ error: 'Freeze request has already been approved.' }, { status: 409 })
    }
    if (err?.message === 'FREEZE_REQUEST_NOT_FOUND') {
      return NextResponse.json({ error: 'Freeze request not found.' }, { status: 404 })
    }
    console.error('Member profile PATCH error:', err)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  return PATCH(req)
}
