import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession } from '@/lib/training/auth-guard'
import { signOffPTSession } from '@/lib/training/trainer-service'
import { prisma } from '@/lib/prisma'
import { toLocalDateStr } from '@/lib/dates'

export async function POST(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const user = auth.user!
    const roleSlug = (user.role?.slug || '').toUpperCase()
    if (!['TRAINER', 'GENERAL_TRAINER', 'HEAD_TRAINER', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)) {
      return NextResponse.json({ error: 'Trainer role required to sign off PT sessions.' }, { status: 403 })
    }

    const body = await req.json()
    if (!body.memberId) {
      return NextResponse.json({ error: 'memberId is required' }, { status: 400 })
    }

    const isSuperRole = ['HEAD_TRAINER', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)

    // 1. Authoritative Supabase transaction if member exists in DB
    try {
      const dbMember = await prisma.member.findUnique({
        where: { id: body.memberId },
        include: { memberships: { where: { status: 'active' } } },
      })

      if (dbMember) {
        if (dbMember.blacklisted || dbMember.status === 'blacklisted' || dbMember.status === 'frozen') {
          return NextResponse.json(
            { error: `Cannot deduct PT session while member account is ${dbMember.blacklisted ? 'blacklisted' : dbMember.status}.` },
            { status: 403 }
          )
        }
        if (!isSuperRole) {
          const isAssigned =
            dbMember.assignedTrainerId === user.id || Boolean(user.assignedClientIds?.includes(body.memberId))
          if (!isAssigned) {
            return NextResponse.json(
              { error: 'Forbidden: Client is not assigned to you.' },
              { status: 403 }
            )
          }
        }

        const ptMs = dbMember.memberships.find(
          (m) =>
            m.category !== 'reformer_pilates' &&
            (m.category === 'personal_training' ||
              m.category === 'pt' ||
              (m.sessionsTotal !== null && m.sessionsTotal !== undefined) ||
              /\bpt\b|personal/i.test(m.productName || ''))
        )

        const currentRemaining = ptMs?.sessionsRemaining ?? 0
        if (!ptMs || currentRemaining <= 0) {
          return NextResponse.json(
            { error: 'No remaining PT sessions in member balance', remainingSessions: 0 },
            { status: 400 }
          )
        }

        const logId = `pt_log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`

        const txResult = await prisma.$transaction(async (tx) => {
          const updated = await tx.membership.updateMany({
            where: {
              id: ptMs.id,
              status: 'active',
              sessionsRemaining: { gt: 0 },
            },
            data: {
              sessionsRemaining: { decrement: 1 },
              sessionsConsumed: { increment: 1 },
            },
          })
          if (updated.count === 0) {
            throw new Error('No remaining PT sessions in member balance')
          }

          const refreshedMs = await tx.membership.findUnique({ where: { id: ptMs.id } })
          const newRemaining = Math.max(0, refreshedMs?.sessionsRemaining ?? 0)
          const isStandalonePtPack =
            refreshedMs &&
            (refreshedMs.category === 'personal_training' || refreshedMs.category === 'pt')
          if (newRemaining === 0 && isStandalonePtPack) {
            await tx.membership.update({
              where: { id: refreshedMs.id },
              data: { status: 'expired' },
            })
          }

          await tx.pTSessionLog.create({
            data: {
              id: logId,
              memberId: dbMember.id,
              memberName: dbMember.name,
              trainerId: user.id,
              trainerName: user.name,
              date: toLocalDateStr(),
              durationMinutes: 60,
              workoutFocus: body.note || '1-on-1 PT Session Delivered',
              rating: 5,
              status: 'completed',
              ptTier: 'premium',
            },
          })

          await tx.member.update({
            where: { id: dbMember.id },
            data: {
              lastVisitAt: new Date(),
              ...(dbMember.assignedTrainerId ? {} : { assignedTrainerId: user.id, assignedTrainerName: user.name }),
            },
          })

          return { newRemaining }
        })

        // Also update in-memory fallback (without firing client fetch)
        signOffPTSession(user, body.memberId, body.sessionId, body.note)

        return NextResponse.json({
          success: true,
          remainingSessions: txResult.newRemaining,
          ptSessionId: logId,
        })
      }
    } catch (dbErr: any) {
      if (dbErr?.message?.includes('No remaining PT sessions')) {
        return NextResponse.json(
          { error: dbErr.message, remainingSessions: 0 },
          { status: 400 }
        )
      }
      console.warn('Supabase deduct-pt fallback:', dbErr)
    }

    const result = signOffPTSession(user, body.memberId, body.sessionId, body.note)
    if (!result.success) {
      return NextResponse.json({ error: result.error || 'Failed to sign off PT session' }, { status: 400 })
    }

    return NextResponse.json(result)
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to sign off PT session' }, { status: 500 })
  }
}
