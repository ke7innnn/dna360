import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerSession } from '@/lib/server-auth'
import { toLocalDateStr } from '@/lib/dates'

export async function GET(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const user = session.user
    const roleSlug = (user.role?.slug || '').toUpperCase()
    const isMember = user.type === 'MEMBER' || roleSlug === 'MEMBER'
    const isTrainer = roleSlug === 'TRAINER' || roleSlug === 'GENERAL_TRAINER'
    const isPrivilegeStaff = ['OWNER', 'OWNER_ADMIN', 'HEAD_TRAINER', 'FRONT_DESK', 'SALES_HEAD', 'SALES_CONSULTANT', 'FITNESS_CONSULTANT', 'MANAGER', 'HR_HEAD', 'SUPERVISOR'].includes(roleSlug)

    if (!isMember && !isTrainer && !isPrivilegeStaff) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const url = new URL(req.url)
    let memberId = url.searchParams.get('memberId')
    let trainerId = url.searchParams.get('trainerId')

    if (isMember) {
      // Members may ONLY view their own PT ledger (IDOR protection)
      memberId = user.id
      trainerId = null
    } else if (isTrainer) {
      if (memberId) {
        const dbMem = await prisma.member.findUnique({
          where: { id: memberId },
          select: { assignedTrainerId: true },
        })
        const isAssigned =
          dbMem?.assignedTrainerId === user.id || Boolean(user.assignedClientIds?.includes(memberId))
        if (!isAssigned) {
          return NextResponse.json(
            { error: 'Forbidden: Client is not assigned to you.' },
            { status: 403 }
          )
        }
      } else {
        trainerId = user.id
      }
    }

    const where: any = {}
    if (memberId) where.memberId = memberId
    if (trainerId) {
      where.trainerId =
        trainerId === 'usr_trainer_01' || trainerId === 'usr_tr_head_01' || trainerId === 'usr_staff_03'
          ? { in: ['usr_trainer_01', 'usr_tr_head_01', 'usr_staff_03'] }
          : trainerId
    }

    const logs = await prisma.pTSessionLog.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    })

    // Also fetch PT membership balance if memberId is given (prefer active, fallback to most recent PT pack)
    let ptBalance: {
      total: number
      consumed: number
      remaining: number
      productName: string | null
      expiryDate: string | null
    } = {
      total: 0,
      consumed: 0,
      remaining: 0,
      productName: null,
      expiryDate: null,
    }

    if (memberId) {
      const ptWhere = {
        memberId,
        NOT: { category: 'reformer_pilates' },
        OR: [
          { category: { in: ['personal_training', 'pt'] } },
          { productName: { contains: 'PT', mode: 'insensitive' as const } },
          { productName: { contains: 'Personal', mode: 'insensitive' as const } },
        ],
      }
      const todayPtStr = toLocalDateStr()
      const ptMembership =
        (await prisma.membership.findFirst({
          where: {
            ...ptWhere,
            status: 'active',
            OR: [
              ...(ptWhere.OR || []),
            ],
            AND: [
              {
                OR: [{ expiryDate: null }, { expiryDate: { gte: todayPtStr } }],
              },
            ],
          },
          orderBy: { expiryDate: 'desc' },
        })) ||
        (await prisma.membership.findFirst({
          where: ptWhere,
          orderBy: { createdAt: 'desc' },
        }))

      if (ptMembership && (!ptMembership.expiryDate || ptMembership.expiryDate >= todayPtStr)) {
        ptBalance = {
          total: ptMembership.sessionsTotal || 0,
          consumed: ptMembership.sessionsConsumed || 0,
          remaining: ptMembership.sessionsRemaining || 0,
          productName: ptMembership.productName,
          expiryDate: ptMembership.expiryDate,
        }
      }
    }

    return NextResponse.json({
      logs: logs.map(l => ({
        id: l.id,
        memberId: l.memberId,
        memberName: l.memberName,
        trainerId: l.trainerId,
        trainerName: l.trainerName,
        date: l.date,
        durationMinutes: l.durationMinutes,
        workoutFocus: l.workoutFocus,
        rating: l.rating,
        clientFeedback: l.clientFeedback,
        status: l.status,
        createdAt: l.createdAt.toISOString(),
      })),
      ptBalance,
    })
  } catch (err: any) {
    console.error('Error fetching PT ledger:', err)
    return NextResponse.json(
      { error: err.message || 'Failed to fetch PT ledger' },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const user = session.user
    const roleSlug = (user.role?.slug || '').toUpperCase()
    const allowedRoles = ['OWNER', 'OWNER_ADMIN', 'HEAD_TRAINER', 'TRAINER', 'GENERAL_TRAINER']
    if (user.type === 'MEMBER' || !allowedRoles.includes(roleSlug)) {
      return NextResponse.json(
        { error: 'Forbidden: Only trainers and managers can sign off PT sessions.' },
        { status: 403 }
      )
    }

    const body = await req.json()
    const {
      memberId,
      workoutFocus,
      durationMinutes = 60,
      clientFeedback = '',
      rating = 5,
      date = toLocalDateStr(),
    } = body

    const isSuperRole = roleSlug === 'OWNER' || roleSlug === 'OWNER_ADMIN' || roleSlug === 'HEAD_TRAINER'
    const effectiveTrainerId = isSuperRole ? (body.trainerId || user.id) : user.id
    const effectiveTrainerName = isSuperRole ? (body.trainerName || user.name) : user.name

    if (!memberId || !workoutFocus) {
      return NextResponse.json(
        { error: 'memberId and workoutFocus are required' },
        { status: 400 }
      )
    }

    // 1. Validate member & trainer assignment
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      include: {
        memberships: {
          where: {
            NOT: { category: 'reformer_pilates' },
            OR: [
              { category: { in: ['personal_training', 'pt'] } },
              { productName: { contains: 'PT', mode: 'insensitive' } },
              { productName: { contains: 'Personal', mode: 'insensitive' } },
            ],
            status: 'active',
          },
          orderBy: { expiryDate: 'desc' },
        },
      },
    })

    if (!member) {
      return NextResponse.json({ error: 'Member not found' }, { status: 404 })
    }
    if (member.blacklisted || member.status === 'blacklisted' || member.status === 'frozen') {
      return NextResponse.json(
        { error: `Cannot deduct PT session while member account is ${member.blacklisted ? 'blacklisted' : member.status}.` },
        { status: 403 }
      )
    }

    if (!isSuperRole) {
      const isAssigned =
        member.assignedTrainerId === user.id || Boolean(user.assignedClientIds?.includes(memberId))
      if (!isAssigned) {
        return NextResponse.json(
          { error: 'Forbidden: You can only log PT sessions for your assigned clients.' },
          { status: 403 }
        )
      }
    }

    const todayPtDeductStr = toLocalDateStr()
    const ptMembership = member.memberships.find(
      (ms) => !ms.expiryDate || ms.expiryDate >= todayPtDeductStr
    )
    if (!ptMembership || (ptMembership.sessionsRemaining ?? 0) <= 0) {
      return NextResponse.json(
        { error: 'No active unexpired Personal Training sessions remaining on member account.' },
        { status: 400 }
      )
    }

    // 2. Perform sign-off atomically in transaction with optimistic balance guard
    const result = await prisma.$transaction(async tx => {
      const decremented = await tx.membership.updateMany({
        where: {
          id: ptMembership.id,
          status: 'active',
          sessionsRemaining: { gt: 0 },
        },
        data: {
          sessionsConsumed: { increment: 1 },
          sessionsRemaining: { decrement: 1 },
        },
      })

      if (decremented.count === 0) {
        throw new Error('No active Personal Training sessions remaining on member account.')
      }

      const freshMs = await tx.membership.findUnique({ where: { id: ptMembership.id } })
      const newRemaining = Math.max(0, freshMs?.sessionsRemaining ?? 0)
      const newConsumed = freshMs?.sessionsConsumed ?? ((ptMembership.sessionsConsumed || 0) + 1)

      const isStandalonePtPack =
        freshMs && (freshMs.category === 'personal_training' || freshMs.category === 'pt')
      if (newRemaining === 0 && isStandalonePtPack) {
        await tx.membership.update({
          where: { id: freshMs.id },
          data: { status: 'expired' },
        })
      }

      const logId = `pt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
      const log = await tx.pTSessionLog.create({
        data: {
          id: logId,
          memberId: member.id,
          memberName: member.name,
          trainerId: effectiveTrainerId,
          trainerName: effectiveTrainerName || 'Trainer',
          date,
          durationMinutes: Number(durationMinutes) || 60,
          workoutFocus,
          rating: Number(rating) || 5,
          clientFeedback: clientFeedback || null,
          status: 'completed',
        },
      })

      await tx.member.update({
        where: { id: member.id },
        data: {
          assignedTrainerId: effectiveTrainerId,
          assignedTrainerName: effectiveTrainerName || 'Trainer',
          lastVisitAt: new Date(),
        },
      })

      return {
        log,
        remaining: newRemaining,
        consumed: newConsumed,
      }
    })

    return NextResponse.json({
      success: true,
      message: 'PT session successfully recorded and balance updated.',
      ...result,
    })
  } catch (err: any) {
    console.error('Error signing off PT session:', err)
    return NextResponse.json(
      { error: err.message || 'PT sign-off failed' },
      { status: 400 }
    )
  }
}
