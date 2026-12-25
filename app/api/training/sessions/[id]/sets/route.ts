import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, canAccessMemberTraining } from '@/lib/training/auth-guard'
import { getSessionById, generateCuid } from '@/lib/training/db'
import { logSet } from '@/lib/training/session-service'
import { prisma } from '@/lib/prisma'

export async function POST(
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
    if (!memberId) return NextResponse.json({ error: 'Session not found' }, { status: 404 })

    const access = canAccessMemberTraining(auth.user!, memberId)
    if (!access.allowed) return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })

    const body = await req.json()
    const {
      sessionExerciseId,
      clientLogId,
      setIndex,
      weightKg,
      reps,
      durationSeconds,
      distanceMetres,
      rpe,
      isWarmup,
      completedAt,
    } = body

    if (!sessionExerciseId || !clientLogId || setIndex === undefined) {
      return NextResponse.json(
        { error: 'sessionExerciseId, clientLogId, and setIndex are required.' },
        { status: 400 }
      )
    }

    const setLog = memSession
      ? logSet(params.id, sessionExerciseId, {
          clientLogId,
          setIndex,
          weightKg,
          reps,
          durationSeconds,
          distanceMetres,
          rpe,
          isWarmup,
          completedAt,
        })
      : {
          id: generateCuid('set'),
          sessionExerciseId,
          setIndex: Number(setIndex),
          reps: reps ?? null,
          weightKg: weightKg ?? null,
          durationSeconds: durationSeconds ?? null,
          distanceMetres: distanceMetres ?? null,
          rpe: rpe ?? null,
          isWarmup: Boolean(isWarmup),
          completedAt: completedAt || new Date().toISOString(),
          clientLogId,
        }

    if (!setLog) {
      return NextResponse.json({ error: 'Failed to record set log' }, { status: 500 })
    }

    if (process.env.NODE_ENV !== 'test') {
      try {
        await prisma.setLog.upsert({
          where: { clientLogId },
          update: {
            setIndex: Number(setIndex),
            reps: reps !== undefined && reps !== null ? Number(reps) : null,
            weightKg: weightKg !== undefined && weightKg !== null ? Number(weightKg) : null,
            durationSeconds: durationSeconds !== undefined && durationSeconds !== null ? Number(durationSeconds) : null,
            distanceMetres: distanceMetres !== undefined && distanceMetres !== null ? Number(distanceMetres) : null,
            rpe: rpe !== undefined && rpe !== null ? Number(rpe) : null,
            isWarmup: Boolean(isWarmup),
          },
          create: {
            id: setLog.id,
            sessionExerciseId,
            setIndex: Number(setIndex),
            reps: reps !== undefined && reps !== null ? Number(reps) : null,
            weightKg: weightKg !== undefined && weightKg !== null ? Number(weightKg) : null,
            durationSeconds: durationSeconds !== undefined && durationSeconds !== null ? Number(durationSeconds) : null,
            distanceMetres: distanceMetres !== undefined && distanceMetres !== null ? Number(distanceMetres) : null,
            rpe: rpe !== undefined && rpe !== null ? Number(rpe) : null,
            isWarmup: Boolean(isWarmup),
            completedAt: completedAt ? new Date(completedAt) : new Date(),
            clientLogId,
          },
        })
      } catch (dbErr) {
        console.warn('Supabase SetLog upsert notice:', dbErr)
      }
    }

    return NextResponse.json({ setLog }, { status: 201 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to log set' }, { status: 500 })
  }
}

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
    if (!memberId) return NextResponse.json({ error: 'Session not found' }, { status: 404 })

    const access = canAccessMemberTraining(auth.user!, memberId)
    if (!access.allowed) return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })

    const url = new URL(req.url)
    let clientLogId = url.searchParams.get('clientLogId')
    if (!clientLogId) {
      const body = await req.json().catch(() => ({}))
      clientLogId = body.clientLogId
    }
    if (!clientLogId) {
      return NextResponse.json({ error: 'clientLogId is required' }, { status: 400 })
    }

    if (memSession) {
      for (const ex of memSession.exercises || []) {
        ex.setLogs = (ex.setLogs || []).filter((sl) => sl.clientLogId !== clientLogId)
      }
    }

    if (process.env.NODE_ENV !== 'test') {
      await prisma.setLog.deleteMany({ where: { clientLogId } }).catch((dbErr) => {
        console.warn('Supabase SetLog delete notice:', dbErr)
      })
    }

    return NextResponse.json({ success: true, clientLogId })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete set' }, { status: 500 })
  }
}
