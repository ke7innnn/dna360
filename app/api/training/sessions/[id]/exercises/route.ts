import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, canAccessMemberTraining } from '@/lib/training/auth-guard'
import { getSessionById, getExerciseById, generateCuid } from '@/lib/training/db'
import {
  addExerciseToSession,
  swapSessionExercise,
  getSwapAlternatives,
  skipSessionExercise,
} from '@/lib/training/session-service'
import { prisma } from '@/lib/prisma'

async function resolveSessionMember(sessionId: string) {
  const mem = getSessionById(sessionId)
  if (mem) return { memberId: mem.memberId, mem }
  const db = await prisma.workoutSession.findUnique({ where: { id: sessionId }, select: { memberId: true } }).catch(() => null)
  return db ? { memberId: db.memberId, mem: null } : null
}

async function upsertCatalogExercise(exerciseId: string) {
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
    },
  })
}

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const url = new URL(req.url)
    const exerciseId = url.searchParams.get('exerciseId')
    if (!exerciseId) {
      return NextResponse.json({ error: 'exerciseId required' }, { status: 400 })
    }

    const alternatives = getSwapAlternatives(exerciseId)
    return NextResponse.json({ alternatives })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch swap alternatives' }, { status: 500 })
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const resolved = await resolveSessionMember(params.id)
    if (!resolved) return NextResponse.json({ error: 'Session not found' }, { status: 404 })

    const access = canAccessMemberTraining(auth.user!, resolved.memberId)
    if (!access.allowed) return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })

    const body = await req.json()
    if (!body.exerciseId) return NextResponse.json({ error: 'exerciseId is required' }, { status: 400 })

    const added = resolved.mem
      ? addExerciseToSession(params.id, body.exerciseId, body.source || 'MEMBER_ADDED')
      : {
          id: generateCuid('sex'),
          sessionId: params.id,
          exerciseId: body.exerciseId,
          order: Number(body.order) || 1,
          source: body.source || 'MEMBER_ADDED',
          skipped: false,
          exercise: getExerciseById(body.exerciseId) || undefined,
          setLogs: [],
        }

    if (added && process.env.NODE_ENV !== 'test') {
      try {
        await upsertCatalogExercise(body.exerciseId)
        await prisma.sessionExercise.upsert({
          where: { id: added.id },
          update: {},
          create: {
            id: added.id,
            sessionId: params.id,
            exerciseId: body.exerciseId,
            order: added.order,
            source: (added.source as any) || 'MEMBER_ADDED',
          },
        })
      } catch {}
    }

    return NextResponse.json({ sessionExercise: added }, { status: 201 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to add exercise' }, { status: 500 })
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const resolved = await resolveSessionMember(params.id)
    if (!resolved) return NextResponse.json({ error: 'Session not found' }, { status: 404 })

    const access = canAccessMemberTraining(auth.user!, resolved.memberId)
    if (!access.allowed) return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })

    const body = await req.json()
    const { sessionExerciseId, action } = body

    if (!sessionExerciseId) {
      return NextResponse.json({ error: 'sessionExerciseId is required' }, { status: 400 })
    }

    if (action === 'SWAP') {
      if (!body.targetExerciseId) {
        return NextResponse.json({ error: 'targetExerciseId is required for swap' }, { status: 400 })
      }
      const swapped = resolved.mem
        ? swapSessionExercise(params.id, sessionExerciseId, body.targetExerciseId)
        : null
      if (process.env.NODE_ENV !== 'test') {
        try {
          await upsertCatalogExercise(body.targetExerciseId)
          await prisma.sessionExercise.updateMany({
            where: { id: sessionExerciseId, sessionId: params.id },
            data: {
              swappedFromId: body.fromExerciseId || undefined,
              exerciseId: body.targetExerciseId,
              source: 'SWAPPED',
            },
          })
        } catch {}
      }
      return NextResponse.json({ sessionExercise: swapped || { id: sessionExerciseId, exerciseId: body.targetExerciseId } })
    }

    if (action === 'SKIP') {
      const skipped = resolved.mem ? skipSessionExercise(params.id, sessionExerciseId, body.reason) : true
      if (process.env.NODE_ENV !== 'test') {
        await prisma.sessionExercise
          .updateMany({
            where: { id: sessionExerciseId, sessionId: params.id },
            data: { skipped: true, note: body.reason || null },
          })
          .catch(() => {})
      }
      return NextResponse.json({ success: skipped })
    }

    return NextResponse.json({ error: 'Invalid action. Must be SWAP or SKIP.' }, { status: 400 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update exercise' }, { status: 500 })
  }
}
