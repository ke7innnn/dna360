import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, resolveAuthorizedMemberId, auditTrainingEvent } from '@/lib/training/auth-guard'
import { hit } from '@/lib/rate-limit'
import { logAuditEvent } from '@/lib/audit'
import {
  getMemberSessions,
  getMemberBodyMetrics,
  getMemberPrograms,
  getExerciseById,
} from '@/lib/training/db'

export async function GET(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1'

    // Rate limiting: Max 3 exports per hour per user (§5.4)
    const rateLimit = await hit(`export:${auth.user!.id}`, 3, 60 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: 'Rate limit exceeded: Maximum 3 training exports per hour.',
          code: 'RATE_LIMIT_EXCEEDED',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateLimit.retryAfterSec) },
        }
      )
    }

    const url = new URL(req.url)
    const format = url.searchParams.get('format') || 'json'

    const resolved = resolveAuthorizedMemberId(auth.user!)
    if (resolved.errorResponse) return resolved.errorResponse

    const memberId = resolved.memberId!
    let sessions = process.env.NODE_ENV === 'test' ? getMemberSessions(memberId) : []
    let metrics = process.env.NODE_ENV === 'test' ? getMemberBodyMetrics(memberId) : []
    const programs = getMemberPrograms(memberId)

    try {
      const { prisma } = await import('@/lib/prisma')
      const [dbMetrics, dbSessions] = await Promise.all([
        prisma.bodyMetric.findMany({
          where: { memberId },
          orderBy: { recordedAt: 'desc' },
        }),
        prisma.workoutSession.findMany({
          where: { memberId },
          include: { exercises: { include: { setLogs: true, exercise: true } } },
          orderBy: { scheduledDate: 'desc' },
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
            setLogs: (ex.setLogs || []).map((sl) => ({
              id: sl.id,
              sessionExerciseId: sl.sessionExerciseId,
              setIndex: sl.setIndex,
              reps: sl.reps,
              weightKg: sl.weightKg,
              durationSeconds: sl.durationSeconds,
              rpe: sl.rpe,
              isWarmup: sl.isWarmup,
              completedAt: sl.completedAt.toISOString(),
              clientLogId: sl.clientLogId,
            })),
          })),
        }))
        const seenS = new Set(mappedSessions.map((x) => x.id))
        sessions = [...mappedSessions, ...sessions.filter((x) => !seenS.has(x.id))]
      }
      if (dbMetrics.length > 0) {
        const mapped = dbMetrics.map((m) => ({
          id: m.id,
          memberId: m.memberId,
          recordedAt: m.recordedAt.toISOString(),
          weightKg: m.weightKg,
          bodyFatPct: m.bodyFatPct,
          measurements: (m.measurements as any) || null,
          photoKeys: m.photoKeys || [],
          recordedById: m.recordedById,
        }))
        const seen = new Set(mapped.map((x) => x.id))
        metrics = [...mapped, ...metrics.filter((x) => !seen.has(x.id))]
      }
    } catch {
      if (sessions.length === 0) sessions = getMemberSessions(memberId)
      if (metrics.length === 0) metrics = getMemberBodyMetrics(memberId)
    }

    // Write mandatory immutable audit log with actor, role, IP, row count (§5.4)
    logAuditEvent({
      actor: {
        id: auth.user!.id,
        name: auth.user!.name,
        email: auth.user!.email || undefined,
        role: auth.user!.role?.name || 'Member',
      },
      action: 'EXPORT',
      entity: 'TrainingData',
      entityId: `exp_trn_${Date.now()}`,
      branchId: auth.user!.branchId || 'pow',
      ipAddress: clientIp,
      description: `${auth.user!.name} exported training data (${sessions.length} sessions) in ${format.toUpperCase()} from ${clientIp}.`,
      afterState: { rowCount: sessions.length, ip: clientIp, format, memberId },
    })

    auditTrainingEvent(
      auth.user!,
      'EXPORT',
      'MEMBER_DATA',
      memberId,
      `Member ${auth.user!.name} exported personal training data in ${format.toUpperCase()} format (DPDP-aligned)`
    )

    if (format === 'csv') {
      const safeCsv = (v: any) => {
        let s = String(v ?? '').trim()
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
        return `"${s.replace(/"/g, '""')}"`
      }
      // Build flattened CSV rows
      const header = 'SessionID,Date,Title,Status,Exercise,SetIndex,WeightKg,Reps,DurationSec,RPE\n'
      const rows: string[] = []

      for (const s of sessions) {
        const date = s.completedAt || s.scheduledDate || ''
        for (const sex of s.exercises) {
          const exName = getExerciseById(sex.exerciseId)?.name || sex.exerciseId
          for (const set of sex.setLogs) {
            rows.push(
              [
                safeCsv(s.id),
                safeCsv(date),
                safeCsv(s.title || ''),
                safeCsv(s.status),
                safeCsv(exName),
                set.setIndex,
                set.weightKg ?? '',
                set.reps ?? '',
                set.durationSeconds ?? '',
                set.rpe ?? '',
              ].join(',')
            )
          }
        }
      }

      const csvContent = header + rows.join('\n')
      return new NextResponse(csvContent, {
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': `attachment; filename="dna360_workout_history_${memberId}.csv"`,
        },
      })
    }

    // Default JSON format
    const exportPayload = {
      exportTimestamp: new Date().toISOString(),
      memberId,
      memberName: auth.user!.name,
      programs,
      sessions,
      bodyMetrics: metrics,
    }

    return new NextResponse(JSON.stringify(exportPayload, null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="dna360_workout_export_${memberId}.json"`,
      },
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to export member data' }, { status: 500 })
  }
}
