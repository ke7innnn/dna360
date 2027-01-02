/**
 * DNA 360 — Churn Risk Scoring Engine (Real Attendance Signals)
 *
 * Uses ONLY real persisted `last_visit_at`, `total_check_ins`, and
 * membership expiry signals — zero synthetic modulo math.
 */

import { getStoredMembers } from '@/lib/members'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import type { Member } from '@/types/member'

export interface ChurnRiskProfile {
  memberId: string
  memberName: string
  memberCode: string
  phone: string
  planName: string
  riskScore: number // 0 to 100
  riskLevel: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'
  baselineVisitsPerWeek: number
  recentVisitsPerWeek: number
  frequencyDropPct: number
  daysSinceLastVisit: number
  primaryRiskFactor: string
  recommendedIntervention: string
  assignedTrainer?: string
}

export function computeChurnRadar(inputMembers?: Member[]): ChurnRiskProfile[] {
  const members = inputMembers ?? getStoredMembers()
  const todayMs = parseLocalDate(toLocalDateStr()).getTime()
  const atRiskMembers: ChurnRiskProfile[] = []

  const candidates = members.filter(
    (m) =>
      !m.blacklisted &&
      (m.status === 'active' || m.status === 'expiring_soon' || m.status === 'grace_period')
  )

  for (const m of candidates) {
    if (!m.last_visit_at && m.status === 'active') continue // Do not flag freshly imported members without turnstile history
    const daysSinceLastVisit = m.last_visit_at
      ? Math.max(0, Math.round((todayMs - new Date(m.last_visit_at).getTime()) / 86400000))
      : 0
    const isGrace = m.status === 'grace_period'
    const isExpiring = m.status === 'expiring_soon'
    if (!isGrace && !isExpiring && daysSinceLastVisit < 10) continue

    const joinedMs = m.joined_date ? parseLocalDate(m.joined_date.slice(0, 10)).getTime() : todayMs
    const weeksMember = Math.max(1, (todayMs - joinedMs) / (7 * 86400000))
    const baselineVisitsPerWeek = Math.round(((m.total_check_ins || 0) / weeksMember) * 10) / 10
    const recentVisitsPerWeek = daysSinceLastVisit >= 7 ? 0 : Math.min(baselineVisitsPerWeek, 1)
    const frequencyDropPct =
      baselineVisitsPerWeek > 0
        ? Math.min(100, Math.round(((baselineVisitsPerWeek - recentVisitsPerWeek) / baselineVisitsPerWeek) * 100))
        : 0

    let riskScore = Math.min(
      99,
      (isGrace ? 55 : 0) + (isExpiring ? 25 : 0) + Math.min(45, daysSinceLastVisit * 2)
    )
    const riskLevel: ChurnRiskProfile['riskLevel'] =
      riskScore >= 80 || isGrace ? 'CRITICAL' : riskScore >= 60 ? 'HIGH' : riskScore >= 35 ? 'MEDIUM' : 'LOW'

    if (riskLevel === 'LOW') continue

    const factorParts: string[] = []
    if (isGrace) factorParts.push('Membership expired — in 7-day grace window')
    else if (isExpiring) factorParts.push('Membership expiring soon')
    if (m.last_visit_at && daysSinceLastVisit >= 10) {
      factorParts.push(`Inactive for ${daysSinceLastVisit} days`)
    }

    atRiskMembers.push({
      memberId: m.id,
      memberName: m.name,
      memberCode: m.member_code,
      phone: m.phone,
      planName: m.active_memberships?.[0]?.product_name || 'Annual Gym Membership',
      riskScore,
      riskLevel,
      baselineVisitsPerWeek,
      recentVisitsPerWeek,
      frequencyDropPct,
      daysSinceLastVisit,
      primaryRiskFactor: factorParts.join(' · ') || 'Renewal window approaching',
      recommendedIntervention: isGrace
        ? 'Call immediately to renew before turnstile lockout'
        : 'Send WhatsApp renewal reminder & offer complimentary session check-in',
      assignedTrainer: m.assigned_trainer_name || undefined,
    })
  }

  return atRiskMembers.sort((a, b) => b.riskScore - a.riskScore).slice(0, 10)
}
