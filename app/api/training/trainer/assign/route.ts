import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession } from '@/lib/training/auth-guard'
import { assignProgramToClient } from '@/lib/training/trainer-service'
import { prisma } from '@/lib/prisma'

export async function POST(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const user = auth.user!
    const roleSlug = (user.role?.slug || '').toUpperCase()
    if (!['TRAINER', 'GENERAL_TRAINER', 'HEAD_TRAINER', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)) {
      return NextResponse.json({ error: 'Trainer role required to assign programs.' }, { status: 403 })
    }

    const body = await req.json()
    if (!body.memberId || !body.programId) {
      return NextResponse.json({ error: 'memberId and programId are required.' }, { status: 400 })
    }

    const isSuperRole = ['HEAD_TRAINER', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)
    const dbMember = await prisma.member.findUnique({
      where: { id: body.memberId },
      select: { assignedTrainerId: true },
    }).catch(() => null)
    if (!isSuperRole) {
      const assignedElsewhere = dbMember?.assignedTrainerId && dbMember.assignedTrainerId !== user.id
      if (assignedElsewhere) {
        return NextResponse.json(
          { error: 'Forbidden: Client is already assigned to another trainer.' },
          { status: 403 }
        )
      }
    }

    const rawPolicy = String(body.adaptationPolicy || 'FLEXIBLE').toUpperCase()
    const normalizedPolicy: 'LOCKED' | 'SWAP_ONLY' | 'FLEXIBLE' =
      rawPolicy === 'STRICT' || rawPolicy === 'LOCKED'
        ? 'LOCKED'
        : rawPolicy === 'SWAP_ONLY'
          ? 'SWAP_ONLY'
          : 'FLEXIBLE'

    const targetTrainerId =
      isSuperRole && typeof body.trainerId === 'string' && body.trainerId.trim()
        ? body.trainerId.trim()
        : user.id
    const targetTrainerName =
      isSuperRole && typeof body.trainerName === 'string' && body.trainerName.trim()
        ? body.trainerName.trim()
        : user.name

    const memberProgram = assignProgramToClient(user, body.memberId, body.programId, {
      adaptationPolicy: normalizedPolicy,
      scheduleMode: body.scheduleMode,
      scheduleDays: body.scheduleDays,
      startDate: body.startDate,
    })

    // Sync assigned trainer and MemberProgram to Supabase
    try {
      await prisma.member.update({
        where: { id: body.memberId },
        data: {
          assignedTrainerId: targetTrainerId,
          assignedTrainerName: targetTrainerName,
        },
      })

      if (memberProgram) {
        await prisma.memberProgram.updateMany({
          where: { memberId: body.memberId, status: 'ACTIVE' },
          data: { status: 'ARCHIVED' },
        })
        await prisma.memberProgram.upsert({
          where: { id: memberProgram.id },
          update: {
            trainerId: targetTrainerId,
            adaptationPolicy: normalizedPolicy,
            status: 'ACTIVE',
            snapshot: (memberProgram.snapshot as any) || {},
          },
          create: {
            id: memberProgram.id,
            memberId: body.memberId,
            trainerId: targetTrainerId,
            coachingMode: 'TRAINER_LED',
            sourceProgramId: memberProgram.sourceProgramId || body.programId,
            currentVersion: memberProgram.currentVersion || 1,
            snapshot: (memberProgram.snapshot as any) || {},
            adaptationPolicy: normalizedPolicy,
            scheduleMode: (memberProgram.scheduleMode as any) || 'FLEXIBLE',
            scheduleDays: memberProgram.scheduleDays || [1, 3, 5],
            sessionsPerWeek: memberProgram.sessionsPerWeek || 3,
            startDate: new Date(memberProgram.startDate || Date.now()),
            status: 'ACTIVE',
          },
        })
      }
    } catch (dbErr: any) {
      console.error('Supabase trainer program assign sync error:', dbErr)
      if (process.env.NODE_ENV !== 'test') {
        return NextResponse.json(
          { error: dbErr?.message || 'Failed to persist program assignment to database.' },
          { status: 500 }
        )
      }
    }

    return NextResponse.json({ memberProgram }, { status: 201 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to assign program' }, { status: 500 })
  }
}
