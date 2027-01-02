/**
 * DNA 360 — Renewal Collections Forecasting Engine
 *
 * Models forward renewal revenue over 30, 60, and 90-day horizons
 * by valuing EACH expiring member's actual membership (or canonical
 * Powai Studio catalog tariff when imported amount_paid is 0).
 */

import { getStoredMembers } from '@/lib/members'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { resolveEffectiveMembershipValueMinor } from '@/lib/plan-pricing'
import type { Member } from '@/types/member'

export interface HorizonForecast {
  days: number // 30, 60, 90
  label: string
  expiringCount: number
  totalGrossValueMinor: number
  scenarios: {
    low: { ratePct: number; projectedCollectionsMinor: number }
    base: { ratePct: number; projectedCollectionsMinor: number }
    high: { ratePct: number; projectedCollectionsMinor: number }
  }
}

export function getRenewalForecast(inputMembers?: Member[]): HorizonForecast[] {
  const members = inputMembers ?? getStoredMembers()
  const todayStr = toLocalDateStr()
  const todayMs = parseLocalDate(todayStr).getTime()
  const [curY, curM] = todayStr.slice(0, 7).split('-').map(Number)

  const bucketForHorizon = (maxDays: number) => {
    const matched = members.filter((m) => {
      if (m.blacklisted || String(m.status).toLowerCase() === 'blacklisted' || String(m.status).toLowerCase() === 'frozen') return false
      const exp = m.active_memberships?.[0]?.expiry_date
      if (exp) {
        const diff = Math.round((parseLocalDate(exp.slice(0, 10)).getTime() - todayMs) / 86400000)
        // Include 7-day grace window members inside all forward horizons
        return diff >= -7 && diff <= maxDays
      }
      return maxDays === 30 && (m.status === 'expiring_soon' || m.status === 'grace_period')
    })

    const totalGrossValueMinor = matched.reduce((sum, m) => {
      const ms = m.active_memberships?.[0]
      if (!ms) return sum
      return sum + resolveEffectiveMembershipValueMinor(ms).amountMinor
    }, 0)

    return { count: matched.length, totalGrossValueMinor }
  }

  const horizonMonthLabel = (offsetMonths: number) => {
    // Always anchor to day 1 so Jan 31 never skips February!
    const d = new Date(curY, curM - 1 + offsetMonths, 1)
    return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
  }

  const buildHorizon = (days: number, label: string): HorizonForecast => {
    const { count, totalGrossValueMinor } = bucketForHorizon(days)
    return {
      days,
      label,
      expiringCount: count,
      totalGrossValueMinor,
      scenarios: {
        low: {
          ratePct: 65,
          projectedCollectionsMinor: Math.round(totalGrossValueMinor * 0.65),
        },
        base: {
          ratePct: 78,
          projectedCollectionsMinor: Math.round(totalGrossValueMinor * 0.78),
        },
        high: {
          ratePct: 90,
          projectedCollectionsMinor: Math.round(totalGrossValueMinor * 0.90),
        },
      },
    }
  }

  return [
    buildHorizon(30, `Next 30 Days (${horizonMonthLabel(1)})`),
    buildHorizon(60, `Next 60 Days (${horizonMonthLabel(2)})`),
    buildHorizon(90, `Next 90 Days (${horizonMonthLabel(3)})`),
  ]
}
