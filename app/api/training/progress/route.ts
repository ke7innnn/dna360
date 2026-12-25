import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, resolveAuthorizedMemberId } from '@/lib/training/auth-guard'
import {
  getMemberSessions,
  getMemberBodyMetrics,
  recordBodyMetric,
  getExerciseById,
} from '@/lib/training/db'
import { calculateEpley1RM } from '@/lib/training/session-service'
import { prisma } from '@/lib/prisma'
import type { PersonalRecord } from '@/types/training'

export async function GET(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const url = new URL(req.url)
    const resolved = resolveAuthorizedMemberId(auth.user!, url.searchParams.get('memberId'))
    if (resolved.errorResponse) return resolved.errorResponse

    const memberId = resolved.memberId!
    let sessions = process.env.NODE_ENV === 'test' ? getMemberSessions(memberId).filter(s => s.status === 'COMPLETED') : []
    let metrics = process.env.NODE_ENV === 'test' ? getMemberBodyMetrics(memberId) : []

    // Query authoritative workout sessions + body metrics from Supabase
    try {
      const [dbMetrics, dbSessions] = await Promise.all([
        prisma.bodyMetric.findMany({
          where: { memberId },
          orderBy: { recordedAt: 'desc' },
          take: 25,
        }),
        prisma.workoutSession.findMany({
          where: { memberId, status: 'COMPLETED' },
          include: {
            exercises: {
              include: { setLogs: true, exercise: true },
            },
          },
          orderBy: { completedAt: 'desc' },
          take: 30,
        }),
      ])

      if (dbSessions.length > 0) {
        const mappedSessions = dbSessions.map((s) => ({
          id: s.id,
          memberId: s.memberId,
          memberProgramId: s.memberProgramId,
          programVersion: s.programVersion,
          weekIndex: s.weekIndex,
          dayIndex: s.dayIndex,
          title: s.title,
          scheduledDate: s.scheduledDate?.toISOString() || null,
          startedAt: s.startedAt?.toISOString() || null,
          completedAt: s.completedAt?.toISOString() || null,
          status: s.status as any,
          exercises: (s.exercises || []).map((ex) => ({
            id: ex.id,
            sessionId: ex.sessionId,
            exerciseId: ex.exerciseId,
            order: ex.order,
            source: ex.source as any,
            skipped: ex.skipped,
            exercise: (ex.exercise as any) || getExerciseById(ex.exerciseId) || undefined,
            setLogs: (ex.setLogs || []).map((sl) => ({
              id: sl.id,
              sessionExerciseId: sl.sessionExerciseId,
              setIndex: sl.setIndex,
              reps: sl.reps,
              weightKg: sl.weightKg,
              rpe: sl.rpe,
              isWarmup: sl.isWarmup,
              completedAt: sl.completedAt.toISOString(),
              clientLogId: sl.clientLogId,
            })),
          })),
        }))
        const seenSess = new Set(mappedSessions.map((x) => x.id))
        sessions = [...mappedSessions, ...sessions.filter((x) => !seenSess.has(x.id))]
      }

      if (dbMetrics.length > 0) {
        const mapped = dbMetrics.map(m => ({
          id: m.id,
          memberId: m.memberId,
          recordedAt: m.recordedAt.toISOString(),
          weightKg: m.weightKg,
          bodyFatPct: m.bodyFatPct,
          measurements: (m.measurements as Record<string, number>) || null,
          photoKeys: m.photoKeys || [],
          recordedById: m.recordedById,
        }))
        const seenIds = new Set(mapped.map(x => x.id))
        metrics = [...mapped, ...metrics.filter(x => !seenIds.has(x.id))]
      }
    } catch (dbErr) {
      if (sessions.length === 0) sessions = getMemberSessions(memberId).filter(s => s.status === 'COMPLETED')
      if (metrics.length === 0) metrics = getMemberBodyMetrics(memberId)
    }

    // Compute All-Time PRs & Exercise Timeline
    const prMap: Record<string, { maxWeight: number; best1RM: number; reps: number; achievedAt: string; exerciseName: string }> = {}
    const volumeTimeline: { date: string; volumeKg: number }[] = []

    for (const session of sessions) {
      let sessionVol = 0
      const dateStr = session.completedAt?.slice(0, 10) || session.scheduledDate?.slice(0, 10) || ''

      for (const sex of session.exercises) {
        if (sex.skipped) continue
        const exercise = getExerciseById(sex.exerciseId)
        const name = exercise?.name || 'Exercise'

        if (!prMap[sex.exerciseId]) {
          prMap[sex.exerciseId] = { maxWeight: 0, best1RM: 0, reps: 0, achievedAt: '', exerciseName: name }
        }

        for (const set of sex.setLogs) {
          const w = set.weightKg || 0
          const r = set.reps || 0
          sessionVol += w * r

          if (set.isWarmup) continue

          if (w > prMap[sex.exerciseId].maxWeight) {
            prMap[sex.exerciseId].maxWeight = w
            prMap[sex.exerciseId].achievedAt = set.completedAt
          }

          const est1RM = calculateEpley1RM(w, r)
          if (est1RM > prMap[sex.exerciseId].best1RM) {
            prMap[sex.exerciseId].best1RM = est1RM
            prMap[sex.exerciseId].reps = r
          }
        }
      }

      if (dateStr && sessionVol > 0) {
        volumeTimeline.push({ date: dateStr, volumeKg: Math.round(sessionVol) })
      }
    }

    const prBoard: PersonalRecord[] = Object.entries(prMap)
      .filter(([_, data]) => data.maxWeight > 0)
      .map(([exerciseId, data]) => ({
        exerciseId,
        exerciseName: data.exerciseName,
        category: 'MAX_WEIGHT',
        value: data.maxWeight,
        unit: 'kg',
        achievedAt: data.achievedAt,
        sessionId: '',
      }))

    return NextResponse.json({
      prBoard,
      volumeTimeline: volumeTimeline.slice(0, 15).reverse(),
      bodyMetrics: metrics,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch progress data' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const body = await req.json()
    const resolved = resolveAuthorizedMemberId(auth.user!, body.memberId)
    if (resolved.errorResponse) return resolved.errorResponse

    const memberId = resolved.memberId!
    const weightKg = body.weightKg ? parseFloat(body.weightKg) : null
    const bodyFatPct = body.bodyFatPct ? parseFloat(body.bodyFatPct) : null
    const recordedAt = body.recordedAt || new Date().toISOString()

    const metric = recordBodyMetric({
      memberId,
      recordedAt,
      weightKg,
      bodyFatPct,
      measurements: body.measurements || null,
      photoKeys: body.photoKeys || [],
      recordedById: auth.user!.id,
    })

    // Persist into Supabase BodyMetric table (upsert prevents P2002 collision)
    if (process.env.NODE_ENV !== 'test') {
      try {
        await prisma.bodyMetric.upsert({
          where: { id: metric.id },
          update: {
            weightKg,
            bodyFatPct,
            measurements: body.measurements || {},
          },
          create: {
            id: metric.id,
            memberId,
            recordedAt: new Date(recordedAt),
            weightKg,
            bodyFatPct,
            measurements: body.measurements || {},
            photoKeys: body.photoKeys || [],
            recordedById: auth.user!.id,
          },
        })
      } catch (dbErr) {
        console.warn('Supabase BodyMetric insert notice:', dbErr)
      }
    }

    return NextResponse.json({ bodyMetric: metric }, { status: 201 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to record body metric' }, { status: 500 })
  }
}
