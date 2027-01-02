import type {
  ExecutiveKpis,
  BranchPerformance,
  RevenueStreamMix,
  CohortRetentionData,
  ChurnRiskMember,
  GstSummaryReport,
} from '@/types/analytics'
import { logAuditEvent } from '@/lib/audit'

import { getSystemMetrics } from '@/lib/metrics'
import { getStoredMembers } from '@/lib/members'
import { getStoredInvoices } from '@/lib/billing'
import { getStoredPosSales } from '@/lib/frontdesk'
import { getLiveOccupancy } from '@/lib/attendance'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { isPersonalTrainingMembership } from '@/lib/plan-pricing'
import type { Member } from '@/types/member'

const CHURN_CONTACTED_KEY = 'dna360_churn_contacted_v2'

function getContactedIds(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(CHURN_CONTACTED_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Churn radar derived 100% from real member records:
 * active/expiring members with no visit for 14+ days, and members in the grace window.
 */
export function getStoredChurnRadar(): ChurnRiskMember[] {
  const contacted = new Set(getContactedIds())
  const nowMs = Date.now()
  const list: ChurnRiskMember[] = []

  for (const m of getStoredMembers()) {
    if (m.status === 'blacklisted' || m.blacklisted) continue
    if (m.status === 'inactive') continue
    const lastVisitMs = m.last_visit_at ? new Date(m.last_visit_at).getTime() : null
    const daysAgo = lastVisitMs ? Math.floor((nowMs - lastVisitMs) / 86400000) : null
    const isGrace = m.status === 'grace_period'
    const isLapsing = daysAgo === null || daysAgo >= 14
    if (!isGrace && !isLapsing) continue

    const visitScore = daysAgo === null ? 40 : Math.min(60, Math.round(daysAgo * 1.5))
    const riskScore = Math.min(99, visitScore + (isGrace ? 30 : 0) + (m.status === 'expiring_soon' ? 15 : 0))
    const factors: string[] = []
    if (isGrace) factors.push('Plan expired (in 7-day grace window)')
    if (m.status === 'expiring_soon') factors.push('Plan expiring soon')
    factors.push(daysAgo === null ? 'No check-in recorded yet' : `No check-in in ${daysAgo} days`)

    list.push({
      memberId: m.id,
      memberName: m.name,
      memberCode: m.member_code,
      phone: m.phone,
      planName: m.active_memberships?.[0]?.product_name || 'Membership',
      riskScore,
      riskLevel: riskScore >= 75 ? 'High' : riskScore >= 45 ? 'Medium' : 'Low',
      primaryRiskFactor: factors.join(' + '),
      lastVisitDaysAgo: daysAgo ?? 0,
      recommendedAction: isGrace
        ? 'Call to settle dues and renew before turnstile lockout'
        : 'WhatsApp check-in + invite for a complimentary 1-on-1 session',
      retentionStatus: contacted.has(m.id) ? 'contacted' : 'uncontacted',
    } as ChurnRiskMember)
  }

  return list.sort((x, y) => y.riskScore - x.riskScore).slice(0, 25)
}

export function saveChurnRadar(members: ChurnRiskMember[]) {
  if (typeof window === 'undefined') return
  const ids = members.filter((m) => m.retentionStatus === 'contacted').map((m) => m.memberId)
  localStorage.setItem(CHURN_CONTACTED_KEY, JSON.stringify(Array.from(new Set([...getContactedIds(), ...ids]))))
  window.dispatchEvent(new Event('dna360_analytics_updated'))
}

export function getExecutiveKpis(): ExecutiveKpis {
  const metrics = getSystemMetrics()
  return {
    mrrMinor: metrics.collectionsMtdMinor,
    arrMinor: metrics.collectionsMtdMinor * 12,
    totalActiveMembers: metrics.activeMembers,
    arpmMinor: metrics.totalMembers > 0 ? Math.round(metrics.collectionsMtdMinor / metrics.totalMembers) : 0,
    churnRatePct: metrics.churnRatePct,
    gstCollectedMinor: metrics.gstLiabilityMinor,
    mrrGrowthPct: 0,
  }
}

export function getBranchPerformance(): BranchPerformance[] {
  const metrics = getSystemMetrics()
  const floor = getLiveOccupancy()
  return [
    {
      branchId: 'pow',
      branchName: 'Powai Studio & Flagship',
      monthlyRevenueMinor: metrics.collectionsMtdMinor,
      memberCount: metrics.totalMembers,
      occupancyPct: Math.round((floor.currentCount / floor.maxCapacity) * 100),
      ptSessionsDelivered: 0,
      growthPct: 0,
    },
  ]
}

/** Revenue mix computed from real invoice line items + un-invoiced POS retail sales issued this month (IST). */
export function getRevenueMix(): RevenueStreamMix {
  const monthPrefix = toLocalDateStr().slice(0, 7)
  let membership = 0
  let pt = 0
  let lockers = 0
  let retail = 0
  const invoices = getStoredInvoices()
  const invoiceNumbers = new Set<string>()
  for (const inv of invoices) {
    if (inv.status === 'void' || !String(inv.issueDate).startsWith(monthPrefix)) continue
    if (inv.invoiceNumber) invoiceNumbers.add(inv.invoiceNumber)
    const isPosInvoice = String(inv.invoiceNumber || '').startsWith('DNA/POS/')
    for (const item of inv.items || []) {
      const d = (item.description || '').toLowerCase()
      const amt = item.totalMinor || 0
      if (isPosInvoice || item.sacCode === '21069099') retail += amt
      else if (isPersonalTrainingMembership({ productName: d })) pt += amt
      else if (d.includes('locker')) lockers += amt
      else membership += amt
    }
  }
  retail += getStoredPosSales()
    .filter(
      (s) =>
        toLocalDateStr(new Date(s.timestamp)).startsWith(monthPrefix) &&
        (!s.receiptNumber || !invoiceNumbers.has(s.receiptNumber))
    )
    .reduce((acc, s) => acc + (s.totalMinor || 0), 0)
  const total = membership + pt + lockers + retail
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0)
  return { membershipPct: pct(membership), ptPct: pct(pt), retailPct: pct(retail), lockersPct: pct(lockers) }
}

/**
 * Cohort retention computed from real member join dates & membership expiry intervals.
 * Defaults to 6 months for backward compatibility; pass `months = 12` for full 12-month view.
 */
export function getCohortData(inputMembers?: Member[], months = 6): CohortRetentionData[] {
  const members = inputMembers ?? getStoredMembers()
  const todayStr = toLocalDateStr()
  const [curY, curM] = todayStr.slice(0, 7).split('-').map(Number)
  const rows: CohortRetentionData[] = []

  const retainedAtHorizon = (cohort: Member[], startY: number, startM: number, offsetMonths: number): number | null => {
    const target = new Date(startY, startM - 1 + offsetMonths, 1)
    const targetYm = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}`
    const currentYm = `${curY}-${String(curM).padStart(2, '0')}`
    if (targetYm >= currentYm) return null
    if (cohort.length === 0) return null
    const endOfTarget = new Date(target.getFullYear(), target.getMonth() + 1, 0)
    const endStr = `${endOfTarget.getFullYear()}-${String(endOfTarget.getMonth() + 1).padStart(2, '0')}-${String(endOfTarget.getDate()).padStart(2, '0')}`

    const kept = cohort.filter((m) => {
      if (m.blacklisted || m.status === 'blacklisted') return false
      const allMs = [...(m.active_memberships || []), ...(m.past_memberships || [])].filter(
        (ms) => String(ms.status || '').toLowerCase() !== 'void' && Boolean(ms.expiry_date)
      )
      if (allMs.length === 0) {
        return m.status === 'active' || m.status === 'expiring_soon'
      }
      return allMs.some((ms) => String(ms.expiry_date || '').slice(0, 10) >= endStr)
    }).length
    return Math.round((kept / cohort.length) * 100)
  }

  for (let back = months - 1; back >= 0; back--) {
    const d = new Date(curY, curM - 1 - back, 1)
    const y = d.getFullYear()
    const mNum = d.getMonth() + 1
    const prefix = `${y}-${String(mNum).padStart(2, '0')}`
    const cohort = members.filter((m) => String(m.joined_date || '').startsWith(prefix))
    rows.push({
      cohort: parseLocalDate(`${prefix}-01`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
      size: cohort.length,
      month1: retainedAtHorizon(cohort, y, mNum, 1) as any,
      month3: retainedAtHorizon(cohort, y, mNum, 3) as any,
      month6: retainedAtHorizon(cohort, y, mNum, 6) as any,
      month12: retainedAtHorizon(cohort, y, mNum, 12) as any,
    })
  }
  return rows
}

export function getGstTaxReport(): GstSummaryReport {
  const metrics = getSystemMetrics()
  const monthPrefix = toLocalDateStr().slice(0, 7)
  const invoiceCount = getStoredInvoices().filter(
    (inv) => inv.status !== 'void' && String(inv.issueDate).startsWith(monthPrefix)
  ).length
  return {
    sacCode: metrics.gstSacCode,
    taxRate: metrics.gstRatePct / 100,
    taxableValueMinor: metrics.taxableRevenueMinor,
    cgstMinor: metrics.cgstMinor,
    sgstMinor: metrics.sgstMinor,
    totalTaxMinor: metrics.gstLiabilityMinor,
    invoiceCount,
  }
}

export function logChurnActionTaken(memberId: string, actionNote: string, actorName: string) {
  const members = getStoredChurnRadar()
  const updated = members.map((m) =>
    m.memberId === memberId
      ? { ...m, retentionStatus: 'contacted' as const }
      : m
  )
  saveChurnRadar(updated)

  logAuditEvent({
    actor: { id: 'usr_001', name: actorName, email: 'owner@dna360.in', role: 'Owner' },
    action: 'UPDATE',
    entity: 'ChurnRadar',
    entityId: memberId,
    branchId: 'pow',
    branchName: 'Powai Flagship',
    description: `Retention outreach recorded for member ${memberId}: ${actionNote}`,
  })
}

export const getChurnRiskRadar = getStoredChurnRadar

export function triggerRetentionOutreach(memberId: string, actionNote: string) {
  logChurnActionTaken(memberId, actionNote, 'Operations Manager')
}
