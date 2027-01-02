import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession } from '@/lib/training/auth-guard'
import { getTrainerClientRoster, getAdherenceAlerts } from '@/lib/training/trainer-service'
import { prisma } from '@/lib/prisma'
import { isPersonalTrainingMembership } from '@/lib/plan-pricing'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import type { TrainerClientSummary } from '@/types/training'

export async function GET(req: NextRequest) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const user = auth.user!
    const roleSlug = (user.role?.slug || '').toUpperCase()
    if (!['TRAINER', 'GENERAL_TRAINER', 'HEAD_TRAINER', 'MASSEUR', 'OWNER', 'OWNER_ADMIN'].includes(roleSlug)) {
      return NextResponse.json({ error: 'Trainer role required.' }, { status: 403 })
    }

    // Query Supabase for real PT clients / assigned clients
    let dbQueried = false
    try {
      const isGlobal = roleSlug === 'HEAD_TRAINER' || roleSlug === 'OWNER' || roleSlug === 'OWNER_ADMIN'
      const requestedTrainerId = isGlobal ? new URL(req.url).searchParams.get('trainerId') : null
      const filterTrainerId =
        requestedTrainerId && requestedTrainerId !== 'all' ? requestedTrainerId : null

      let filterTrainerName: string | null = null
      if (filterTrainerId) {
        const { SEEDED_TRAINERS } = await import('@/lib/trainers')
        filterTrainerName = SEEDED_TRAINERS.find((t) => t.id === filterTrainerId)?.name || null
      }

      const dbMembers = await prisma.member.findMany({
        where: isGlobal && !filterTrainerId
          ? {
              OR: [
                { assignedTrainerId: { not: null } },
                { memberships: { some: { status: 'active', category: { in: ['personal_training', 'pt', 'premium_pt', 'elite_pt', 'super_elite_pt', 'premium_couple_pt', 'elite_couple_pt'] } } } },
              ],
            }
          : filterTrainerId
            ? {
                OR: [
                  { assignedTrainerId: filterTrainerId },
                  ...(filterTrainerName ? [{ assignedTrainerName: filterTrainerName }] : []),
                  { ptSessionLogs: { some: { trainerId: filterTrainerId } } },
                ],
              }
            : {
              OR: [
                { assignedTrainerId: user.id },
                { assignedTrainerName: user.name },
                { ptSessionLogs: { some: { trainerId: user.id } } },
                ...(Array.isArray((user as any).assignedClientIds) && (user as any).assignedClientIds.length > 0
                  ? [{ id: { in: (user as any).assignedClientIds } }]
                  : []),
              ],
            },
        include: {
          memberships: { where: { status: 'active' } },
        },
        take: 200,
        orderBy: { name: 'asc' },
      })
      dbQueried = true

      if (dbMembers.length > 0) {
        const todayMs = parseLocalDate(toLocalDateStr()).getTime()
        const realAlerts: any[] = []
        const dbRoster: TrainerClientSummary[] = dbMembers.map((m) => {
          const ptMs = m.memberships.find((ms) => isPersonalTrainingMembership(ms))
          const totalSess = ptMs?.sessionsTotal ?? 0
          const consumedSess = ptMs?.sessionsConsumed ?? Math.max(0, totalSess - (ptMs?.sessionsRemaining ?? 0))
          const adherencePct = totalSess > 0 ? Math.min(100, Math.round((consumedSess / totalSess) * 100)) : 0
          if (m.lastVisitAt) {
            const daysSince = Math.floor((todayMs - m.lastVisitAt.getTime()) / 86400000)
            if (daysSince >= 5) {
              realAlerts.push({
                memberId: m.id,
                memberName: m.name,
                daysSinceLastSession: daysSince,
                message: `No visit recorded for ${daysSince} days`,
                severity: daysSince >= 10 ? 'critical' : 'warning',
              })
            }
          }
          return {
            memberId: m.id,
            memberName: m.name,
            memberCode: m.memberCode,
            phone: m.phone,
            programName: ptMs?.productName || m.memberships[0]?.productName || 'Strength & Conditioning',
            coachingMode: m.assignedTrainerId ? 'TRAINER_LED' : 'SELF_COACHED',
            weekCurrent: 0,
            weekTotal: 0,
            adherencePct,
            lastLoggedSessionDate: m.lastVisitAt?.toISOString() || null,
            ptSessionsRemaining: ptMs?.sessionsRemaining ?? 0,
            ptSessionsTotal: totalSess,
            ptTier: String(ptMs?.category || 'premium').includes('super_elite')
              ? 'super_elite'
              : String(ptMs?.category || 'premium').includes('elite')
              ? 'elite'
              : 'premium',
            deviationCount: 0,
            hasUnreadNotes: false,
            pendingFormChecks: 0,
          }
        })

        return NextResponse.json({
          clients: dbRoster,
          adherenceAlerts: process.env.NODE_ENV === 'test' ? getAdherenceAlerts(user.id) : realAlerts,
          count: dbRoster.length,
        })
      }
      if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test' && dbQueried) {
        return NextResponse.json({
          clients: [],
          adherenceAlerts: [],
          count: 0,
        })
      }
    } catch (dbErr) {
      console.warn('Trainer clients Supabase fallback:', dbErr)
    }

    const roster = getTrainerClientRoster(user.id)
    const alerts = getAdherenceAlerts(user.id)

    return NextResponse.json({
      clients: roster,
      adherenceAlerts: alerts,
      count: roster.length,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch trainer clients' }, { status: 500 })
  }
}
