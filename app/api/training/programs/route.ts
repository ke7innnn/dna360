import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession } from '@/lib/training/auth-guard'
import { getGymPrograms, getMemberPrograms, getExerciseById, saveProgram, generateCuid } from '@/lib/training/db'
import { startGymProgram } from '@/lib/training/revisions-service'
import { prisma } from '@/lib/prisma'
import type { Program } from '@/types/training'

export async function GET(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const gymPrograms = getGymPrograms()
    let memberPrograms = getMemberPrograms(auth.user!.id)

    try {
      const dbMemberPrograms = await prisma.memberProgram.findMany({
        where: { memberId: auth.user!.id, status: 'ACTIVE' },
        orderBy: { startDate: 'desc' },
      })
      if (dbMemberPrograms.length > 0) {
        const mapped = dbMemberPrograms.map((mp) => ({
          id: mp.id,
          memberId: mp.memberId,
          trainerId: mp.trainerId,
          coachingMode: mp.coachingMode as any,
          sourceProgramId: mp.sourceProgramId,
          currentVersion: mp.currentVersion,
          snapshot: mp.snapshot as any,
          adaptationPolicy: mp.adaptationPolicy as any,
          scheduleMode: mp.scheduleMode as any,
          scheduleDays: mp.scheduleDays || [],
          sessionsPerWeek: mp.sessionsPerWeek,
          startDate: mp.startDate.toISOString(),
          endDate: mp.endDate ? mp.endDate.toISOString() : null,
          status: mp.status as any,
        }))
        const seen = new Set(mapped.map((m) => m.id))
        memberPrograms = [...mapped, ...memberPrograms.filter((m) => !seen.has(m.id))]
      }
    } catch (dbErr) {
      console.warn('Programs GET Supabase fallback:', dbErr)
    }

    return NextResponse.json({
      gymPrograms,
      memberPrograms,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch programs' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const body = await req.json()
    const { action } = body

    if (action === 'CLONE_GYM') {
      if (!body.programId) {
        return NextResponse.json({ error: 'programId required' }, { status: 400 })
      }
      const result = startGymProgram(auth.user!, body.programId, {
        scheduleMode: body.scheduleMode,
        scheduleDays: body.scheduleDays,
        adaptationPolicy: body.adaptationPolicy,
      })

      if (result.memberProgram) {
        const mp = result.memberProgram
        try {
          await prisma.memberProgram.updateMany({
            where: { memberId: mp.memberId, status: 'ACTIVE' },
            data: { status: 'ARCHIVED' },
          })
          await prisma.memberProgram.upsert({
            where: { id: mp.id },
            update: {
              status: mp.status || 'ACTIVE',
              snapshot: mp.snapshot as any,
            },
            create: {
              id: mp.id,
              memberId: mp.memberId,
              trainerId: mp.trainerId || null,
              coachingMode: (mp.coachingMode as any) || 'SELF_COACHED',
              sourceProgramId: mp.sourceProgramId || null,
              currentVersion: mp.currentVersion || 1,
              snapshot: (mp.snapshot as any) || {},
              adaptationPolicy: (mp.adaptationPolicy as any) || 'FLEXIBLE',
              scheduleMode: (mp.scheduleMode as any) || 'FLEXIBLE',
              scheduleDays: mp.scheduleDays || [],
              sessionsPerWeek: mp.sessionsPerWeek || 3,
              startDate: new Date(mp.startDate || Date.now()),
              status: mp.status || 'ACTIVE',
            },
          })
        } catch (dbErr) {
          console.warn('Supabase MemberProgram clone sync notice:', dbErr)
        }
      }

      return NextResponse.json(result, { status: 201 })
    }

    if (action === 'BUILD_CUSTOM') {
      const user = auth.user!
      const roleSlug = (user.role?.slug || '').toUpperCase()
      const isTrainerOrAdmin = ['TRAINER', 'GENERAL_TRAINER', 'HEAD_TRAINER', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)
      const targetClientId =
        isTrainerOrAdmin && typeof body.clientId === 'string' && body.clientId.trim()
          ? body.clientId.trim()
          : null

      // Prevent general trainers from reassigning/poaching another trainer's client
      if (targetClientId && !['HEAD_TRAINER', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)) {
        const existingClient = await prisma.member
          .findUnique({ where: { id: targetClientId }, select: { assignedTrainerId: true } })
          .catch(() => null)
        if (existingClient?.assignedTrainerId && existingClient.assignedTrainerId !== user.id) {
          return NextResponse.json(
            { error: 'Forbidden: Client is already assigned to another trainer.' },
            { status: 403 }
          )
        }
      }

      const progId = generateCuid('prog_custom')
      const parseRepRange = (raw: unknown): { repsMin: number; repsMax: number; repRange: string } => {
        const str = String(raw ?? '10').trim()
        const rangeMatch = str.match(/(\d+)\s*[-–]\s*(\d+)/)
        if (rangeMatch) {
          const min = Number(rangeMatch[1]) || 8
          const max = Number(rangeMatch[2]) || min
          return { repsMin: min, repsMax: Math.max(min, max), repRange: `${min}-${Math.max(min, max)}` }
        }
        const single = parseInt(str, 10) || 10
        return { repsMin: single, repsMax: single, repRange: String(single) }
      }

      const normalizedDays = Array.isArray(body.days)
        ? body.days.map((d: any, dIdx: number) => {
            const dayLabel = d.label || d.name || d.dayName || `Day ${dIdx + 1}`
            return {
              id: d.id || generateCuid('pday'),
              programId: progId,
              weekIndex: d.weekIndex ?? 0,
              dayIndex: d.dayIndex ?? dIdx,
              dayNumber: d.dayNumber ?? dIdx + 1,
              label: dayLabel,
              name: dayLabel,
              dayOrder: dIdx + 1,
              exercises: Array.isArray(d.exercises)
                ? d.exercises.map((ex: any, eIdx: number) => {
                    const exId = ex.exerciseId || 'ex_bench'
                    const catalogEx = getExerciseById(exId)
                    const exName = ex.exerciseName || ex.name || catalogEx?.name || 'Exercise'
                    const setsNum = Number(ex.sets ?? ex.targetSets) || 3
                    const { repsMin, repsMax, repRange } = parseRepRange(ex.repRange ?? ex.reps ?? ex.repsMin)
                    const targetWeight = ex.targetWeight != null ? Number(ex.targetWeight) : ex.targetWeightKg != null ? Number(ex.targetWeightKg) : ex.weightKg != null ? Number(ex.weightKg) : null
                    const rpeVal = Number(ex.rpe ?? ex.targetRpe) || 8
                    const restSec = Number(ex.restSeconds) || 90
                    const noteText = ex.coachNote || ex.notes || null
                    return {
                      id: ex.id || generateCuid('pex'),
                      programDayId: d.id || `day_${dIdx + 1}`,
                      exerciseId: exId,
                      exerciseName: exName,
                      exercise: catalogEx || { id: exId, name: exName },
                      order: eIdx + 1,
                      sortOrder: eIdx + 1,
                      sets: setsNum,
                      targetSets: setsNum,
                      repsMin,
                      repsMax,
                      repRange,
                      targetWeight,
                      targetWeightKg: targetWeight ?? undefined,
                      rpe: rpeVal,
                      targetRpe: rpeVal,
                      restSeconds: restSec,
                      progressionRule: ex.progressionRule || 'DOUBLE_PROGRESSION',
                      coachNote: noteText,
                      notes: noteText,
                      isOptional: Boolean(ex.isOptional),
                    }
                  })
                : [],
            }
          })
        : []

      const newProgram: Program = {
        id: progId,
        name: body.name || 'My Custom Program',
        goal: body.goal || 'GENERAL',
        weeks: Number(body.weeks) || 4,
        daysPerWeek: Number(body.daysPerWeek) || Math.max(1, normalizedDays.length) || 3,
        notes: body.notes || null,
        ownerType: targetClientId ? 'TRAINER' : 'MEMBER',
        ownerId: user.id,
        visibility: body.visibility || 'PRIVATE',
        clonedFromId: null,
        days: normalizedDays,
      }
      saveProgram(newProgram)

      let assignedMemberProgram: any = null
      try {
        await prisma.program.create({
          data: {
            id: newProgram.id,
            name: newProgram.name,
            goal: (newProgram.goal as any) || 'GENERAL',
            weeks: newProgram.weeks,
            daysPerWeek: newProgram.daysPerWeek,
            notes: newProgram.notes,
            ownerType: newProgram.ownerType as any,
            ownerId: user.id,
            visibility: (newProgram.visibility as any) || 'PRIVATE',
          },
        })

        if (targetClientId) {
          await prisma.memberProgram.updateMany({
            where: { memberId: targetClientId, status: 'ACTIVE' },
            data: { status: 'ARCHIVED' },
          })
          const mpId = generateCuid('mprog_trainer')
          assignedMemberProgram = await prisma.memberProgram.create({
            data: {
              id: mpId,
              memberId: targetClientId,
              trainerId: user.id,
              coachingMode: 'TRAINER_LED',
              sourceProgramId: newProgram.id,
              currentVersion: 1,
              snapshot: newProgram as any,
              adaptationPolicy: (body.adaptationPolicy as any) || 'FLEXIBLE',
              scheduleMode: 'FLEXIBLE',
              scheduleDays: [1, 3, 5],
              sessionsPerWeek: newProgram.daysPerWeek,
              startDate: new Date(),
              status: 'ACTIVE',
            },
          })
          await prisma.member.update({
            where: { id: targetClientId },
            data: {
              assignedTrainerId: user.id,
              assignedTrainerName: user.name,
            },
          }).catch(() => null)
        }
      } catch (dbErr) {
        console.warn('Supabase Program insert notice:', dbErr)
      }

      return NextResponse.json({ program: newProgram, memberProgram: assignedMemberProgram }, { status: 201 })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to process program action' }, { status: 500 })
  }
}
