import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, resolveAuthorizedMemberId } from '@/lib/training/auth-guard'
import { getMemberSessions, getActiveMemberProgram, getExerciseById, generateCuid, saveWorkoutSession } from '@/lib/training/db'
import { startFreestyleSession, getLastPerformance } from '@/lib/training/session-service'
import { prisma } from '@/lib/prisma'

async function ensureExerciseInDb(exerciseId: string) {
  const cat = getExerciseById(exerciseId)
  await prisma.exercise.upsert({
    where: { id: exerciseId },
    update: {},
    create: {
      id: exerciseId,
      name: cat?.name || exerciseId.replace(/^ex_/, '').replace(/_/g, ' '),
      primaryMuscle: (cat?.primaryMuscle as any) || 'FULL_BODY',
      secondaryMuscles: (cat?.secondaryMuscles as any) || [],
      equipment: (cat?.equipment as any) || 'OTHER',
      instructions: cat?.instructions || null,
      isCustom: false,
    },
  })
}

export async function GET(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const url = new URL(req.url)
    const targetMemberIdParam = url.searchParams.get('memberId')
    const resolved = resolveAuthorizedMemberId(auth.user!, targetMemberIdParam)
    if (resolved.errorResponse) return resolved.errorResponse

    const memberId = resolved.memberId!
    let sessions = process.env.NODE_ENV === 'test' ? getMemberSessions(memberId) : []
    let activeProgram = process.env.NODE_ENV === 'test' ? getActiveMemberProgram(memberId) : null

    // Hydrate from Supabase PostgreSQL
    try {
      const [dbProgram, dbSessions] = await Promise.all([
        prisma.memberProgram.findFirst({
          where: { memberId, status: 'ACTIVE' },
          orderBy: { startDate: 'desc' },
        }),
        prisma.workoutSession.findMany({
          where: { memberId },
          include: {
            exercises: {
              include: {
                setLogs: { orderBy: { setIndex: 'asc' } },
                exercise: true,
              },
              orderBy: { order: 'asc' },
            },
          },
          orderBy: { scheduledDate: 'desc' },
          take: 20,
        }),
      ])

      if (dbProgram) {
        activeProgram = {
          id: dbProgram.id,
          memberId: dbProgram.memberId,
          trainerId: dbProgram.trainerId,
          coachingMode: dbProgram.coachingMode as any,
          sourceProgramId: dbProgram.sourceProgramId,
          currentVersion: dbProgram.currentVersion,
          snapshot: dbProgram.snapshot as any,
          adaptationPolicy: dbProgram.adaptationPolicy as any,
          scheduleMode: dbProgram.scheduleMode as any,
          scheduleDays: dbProgram.scheduleDays || [],
          sessionsPerWeek: dbProgram.sessionsPerWeek,
          startDate: dbProgram.startDate.toISOString(),
          endDate: dbProgram.endDate ? dbProgram.endDate.toISOString() : null,
          status: dbProgram.status as any,
        }
      }

      if (dbSessions.length > 0) {
        const mapped = dbSessions.map((s) => ({
          id: s.id,
          memberId: s.memberId,
          memberProgramId: s.memberProgramId,
          programVersion: s.programVersion,
          weekIndex: s.weekIndex,
          dayIndex: s.dayIndex,
          title: s.title || 'Workout Session',
          scheduledDate: s.scheduledDate?.toISOString() || null,
          startedAt: s.startedAt?.toISOString() || null,
          completedAt: s.completedAt?.toISOString() || null,
          status: s.status as any,
          memberFeedback: s.memberFeedback,
          perceivedEffort: s.perceivedEffort,
          ptSessionId: s.ptSessionId,
          exercises: (s.exercises || []).map((ex) => ({
            id: ex.id,
            sessionId: ex.sessionId,
            exerciseId: ex.exerciseId,
            order: ex.order,
            prescribed: ex.prescribed as any,
            source: ex.source as any,
            swappedFromId: ex.swappedFromId,
            skipped: ex.skipped,
            note: ex.note,
            exercise: (ex.exercise as any) || getExerciseById(ex.exerciseId) || undefined,
            setLogs: (ex.setLogs || []).map((sl) => ({
              id: sl.id,
              sessionExerciseId: sl.sessionExerciseId,
              setIndex: sl.setIndex,
              reps: sl.reps,
              weightKg: sl.weightKg,
              durationSeconds: sl.durationSeconds,
              distanceMetres: sl.distanceMetres,
              rpe: sl.rpe,
              isWarmup: sl.isWarmup,
              completedAt: sl.completedAt.toISOString(),
              clientLogId: sl.clientLogId,
            })),
          })),
        }))
        const seen = new Set(mapped.map((x) => x.id))
        sessions = [...mapped, ...sessions.filter((x) => !seen.has(x.id))]
      }
    } catch {
      if (sessions.length === 0) sessions = getMemberSessions(memberId)
      if (!activeProgram) activeProgram = getActiveMemberProgram(memberId)
    }

    // Find currently in-progress session if any
    const activeSession = sessions.find(s => s.status === 'IN_PROGRESS') || null

    // Attach inline last-time performance from real completed sessions
    if (activeSession) {
      const completedHistory = sessions.filter((s) => s.status === 'COMPLETED' && s.id !== activeSession.id)
      for (const sex of activeSession.exercises) {
        if (!sex.exercise) sex.exercise = getExerciseById(sex.exerciseId) || undefined
        let lastText: string | null = null
        for (const hist of completedHistory) {
          const match = hist.exercises?.find((e) => e.exerciseId === sex.exerciseId && !e.skipped && e.setLogs?.length)
          if (match) {
            const best = match.setLogs[match.setLogs.length - 1]
            if (best?.weightKg && best?.reps) {
              lastText = `${best.weightKg} kg × ${best.reps}`
              break
            }
          }
        }
        if (!lastText) {
          const memPerf = getLastPerformance(memberId, sex.exerciseId, activeSession.id)
          lastText = memPerf?.text || null
        }
        ;(sex as any).lastPerformance = lastText
      }
    }

    return NextResponse.json({
      activeSession,
      activeProgram,
      history: sessions.filter(s => s.status === 'COMPLETED').slice(0, 10),
      totalSessions: sessions.length,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch sessions' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const body = await req.json().catch(() => ({}))
    const resolved = resolveAuthorizedMemberId(auth.user!, body.memberId)
    if (resolved.errorResponse) return resolved.errorResponse

    const memberId = resolved.memberId!
    const title = body.title || 'Workout Session'
    const session = startFreestyleSession(memberId, title)
    if (body.memberProgramId) session.memberProgramId = body.memberProgramId
    if (typeof body.dayIndex === 'number') session.dayIndex = body.dayIndex

    const requestedExercises: Array<{
      exerciseId: string
      sets?: number
      repsMin?: number | null
      repsMax?: number | null
      targetWeight?: number | null
      restSeconds?: number | null
      rpe?: number | null
      coachNote?: string | null
    }> = Array.isArray(body.exercises) ? body.exercises : []

    if (process.env.NODE_ENV !== 'test') {
      try {
        await prisma.workoutSession.upsert({
          where: { id: session.id },
          update: {
            title,
            status: 'IN_PROGRESS',
          },
          create: {
            id: session.id,
            memberId,
            memberProgramId: body.memberProgramId || null,
            dayIndex: typeof body.dayIndex === 'number' ? body.dayIndex : null,
            title,
            scheduledDate: new Date(),
            startedAt: new Date(),
            status: 'IN_PROGRESS',
          },
        })

        for (let i = 0; i < requestedExercises.length; i++) {
          const item = requestedExercises[i]
          if (!item?.exerciseId) continue
          await ensureExerciseInDb(item.exerciseId)
          const sexId = generateCuid('sex')
          const prescribed = {
            order: i + 1,
            sets: item.sets || 3,
            repsMin: item.repsMin ?? 8,
            repsMax: item.repsMax ?? 12,
            targetWeight: item.targetWeight ?? null,
            restSeconds: item.restSeconds ?? 90,
            rpe: item.rpe ?? null,
            coachNote: item.coachNote ?? null,
            isOptional: false,
          }
          await prisma.sessionExercise.create({
            data: {
              id: sexId,
              sessionId: session.id,
              exerciseId: item.exerciseId,
              order: i + 1,
              prescribed,
              source: body.memberProgramId ? 'PROGRAM' : 'MEMBER_ADDED',
            },
          })
          session.exercises.push({
            id: sexId,
            sessionId: session.id,
            exerciseId: item.exerciseId,
            order: i + 1,
            prescribed,
            source: body.memberProgramId ? 'PROGRAM' : 'MEMBER_ADDED',
            skipped: false,
            exercise: getExerciseById(item.exerciseId) || undefined,
            setLogs: [],
          })
        }
        saveWorkoutSession(session)
      } catch (dbErr) {
        console.warn('Supabase WorkoutSession start notice:', dbErr)
      }
    }

    return NextResponse.json({ session }, { status: 201 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to start workout session' }, { status: 500 })
  }
}
