import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, canAccessMemberTraining } from '@/lib/training/auth-guard'
import { getSessionById, getExerciseById, generateCuid } from '@/lib/training/db'
import { finishWorkoutSession, getLastPerformance } from '@/lib/training/session-service'
import { prisma } from '@/lib/prisma'
import { toLocalDateStr } from '@/lib/dates'

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    let session: any = getSessionById(params.id)
    if (!session) {
      const dbSess = await prisma.workoutSession
        .findUnique({
          where: { id: params.id },
          include: {
            exercises: {
              include: { setLogs: { orderBy: { setIndex: 'asc' } }, exercise: true },
              orderBy: { order: 'asc' },
            },
          },
        })
        .catch(() => null)
      if (dbSess) {
        session = {
          ...dbSess,
          scheduledDate: dbSess.scheduledDate?.toISOString() || null,
          startedAt: dbSess.startedAt?.toISOString() || null,
          completedAt: dbSess.completedAt?.toISOString() || null,
        }
      }
    }
    if (!session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }

    const access = canAccessMemberTraining(auth.user!, session.memberId)
    if (!access.allowed) {
      return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })
    }

    for (const sex of session.exercises || []) {
      if (!sex.exercise) sex.exercise = getExerciseById(sex.exerciseId) || undefined
      const lastPerf = getLastPerformance(session.memberId, sex.exerciseId, session.id)
      ;(sex as any).lastPerformance = lastPerf?.text || null
    }

    return NextResponse.json({ session })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch session' }, { status: 500 })
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    let session: any = getSessionById(params.id)
    if (!session) {
      session = await prisma.workoutSession
        .findUnique({ where: { id: params.id } })
        .catch(() => null)
    }
    if (!session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }

    const access = canAccessMemberTraining(auth.user!, session.memberId)
    if (!access.allowed) {
      return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })
    }

    const body = await req.json().catch(() => ({}))
    let completed = session
    let prs: any[] = []
    if (getSessionById(params.id)) {
      const memFinish = finishWorkoutSession(params.id, {
        perceivedEffort: body.perceivedEffort,
        memberFeedback: body.memberFeedback,
        ptSessionId: body.ptSessionId,
      })
      completed = memFinish.session
      prs = memFinish.prs
    }

    if (process.env.NODE_ENV !== 'test') {
      try {
        await prisma.workoutSession.upsert({
          where: { id: params.id },
          update: {
            status: 'COMPLETED',
            completedAt: new Date(),
            perceivedEffort: body.perceivedEffort ?? null,
            memberFeedback: body.memberFeedback ?? null,
            ptSessionId: body.ptSessionId ?? null,
          },
          create: {
            id: params.id,
            memberId: session.memberId,
            title: body.title || session.title || 'Workout Session',
            scheduledDate: session.scheduledDate ? new Date(session.scheduledDate) : new Date(),
            startedAt: session.startedAt ? new Date(session.startedAt) : new Date(),
            completedAt: new Date(),
            status: 'COMPLETED',
            perceivedEffort: body.perceivedEffort ?? null,
            memberFeedback: body.memberFeedback ?? null,
            ptSessionId: body.ptSessionId ?? null,
          },
        })

        // Persist final exercise/set snapshot if supplied on finish
        if (Array.isArray(body.exercises)) {
          for (let i = 0; i < body.exercises.length; i++) {
            const exItem = body.exercises[i]
            if (!exItem?.exerciseId) continue
            const cat = getExerciseById(exItem.exerciseId)
            await prisma.exercise.upsert({
              where: { id: exItem.exerciseId },
              update: {},
              create: {
                id: exItem.exerciseId,
                name: cat?.name || exItem.name || exItem.exerciseId,
                primaryMuscle: (cat?.primaryMuscle as any) || 'FULL_BODY',
                secondaryMuscles: (cat?.secondaryMuscles as any) || [],
                equipment: (cat?.equipment as any) || 'OTHER',
              },
            })
            const sexId = exItem.sessionExerciseId || generateCuid('sex')
            await prisma.sessionExercise.upsert({
              where: { id: sexId },
              update: { exerciseId: exItem.exerciseId, order: i + 1 },
              create: {
                id: sexId,
                sessionId: params.id,
                exerciseId: exItem.exerciseId,
                order: i + 1,
                source: 'MEMBER_ADDED',
              },
            })
            for (const s of exItem.sets || []) {
              if (!s.isDone) continue
              const clientLogId = s.clientLogId || `${params.id}_${sexId}_set_${s.setNum}`
              await prisma.setLog.upsert({
                where: { clientLogId },
                update: {
                  weightKg: parseFloat(s.kg) || 0,
                  reps: parseInt(s.reps, 10) || 0,
                  isWarmup: s.type === 'WARMUP',
                },
                create: {
                  sessionExerciseId: sexId,
                  setIndex: s.setNum || 1,
                  weightKg: parseFloat(s.kg) || 0,
                  reps: parseInt(s.reps, 10) || 0,
                  isWarmup: s.type === 'WARMUP',
                  clientLogId,
                },
              })
            }
          }
        }

        const dbMember = await prisma.member.findUnique({ where: { id: session.memberId } })
        if (dbMember) {
          const todayLocal = toLocalDateStr()
          const yesterdayLocal = toLocalDateStr(new Date(Date.now() - 86400000))
          const lastLocal = dbMember.lastVisitAt ? toLocalDateStr(dbMember.lastVisitAt) : null
          const nextStreak =
            lastLocal === todayLocal
              ? Math.max(1, dbMember.attendanceStreak || 0)
              : lastLocal === yesterdayLocal
                ? (dbMember.attendanceStreak || 0) + 1
                : 1
          await prisma.member.update({
            where: { id: session.memberId },
            data: {
              attendanceStreak: nextStreak,
              lastVisitAt: new Date(),
            },
          })
        }
      } catch (dbErr) {
        console.warn('Supabase finishWorkoutSession sync notice:', dbErr)
      }
    }

    return NextResponse.json({ session: completed, prs })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to finish session' }, { status: 500 })
  }
}

export const PATCH = PUT

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const memSession = getSessionById(params.id)
    const dbSession = !memSession
      ? await prisma.workoutSession.findUnique({ where: { id: params.id }, select: { memberId: true } }).catch(() => null)
      : null
    const memberId = memSession?.memberId || dbSession?.memberId

    if (memberId) {
      const access = canAccessMemberTraining(auth.user!, memberId)
      if (!access.allowed) {
        return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })
      }
    }

    if (memSession) {
      memSession.status = 'SKIPPED'
    }

    if (process.env.NODE_ENV !== 'test') {
      await prisma.workoutSession
        .updateMany({
          where: { id: params.id },
          data: { status: 'SKIPPED' },
        })
        .catch(() => null)
    }

    return NextResponse.json({ success: true, id: params.id, status: 'SKIPPED' })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to discard session' }, { status: 500 })
  }
}
