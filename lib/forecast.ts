/**
 * DNA 360 — Renewal Collections Forecasting Engine
 *
 * Models forward renewal revenue over 30, 60, and 90-day horizons
 * across Conservative (Low), Expected (Base), and Optimistic (High) scenarios.
 */

import { getStoredMembers } from '@/lib/members'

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

export function getRenewalForecast(): HorizonForecast[] {
  const members = getStoredMembers()
  const now = Date.now()

  const countExpiringWithinDays = (maxDays: number) =>
    members.filter((m) => {
      const exp = m.active_memberships?.[0]?.expiry_date
      if (exp) {
        const diff = Math.ceil((new Date(exp).getTime() - now) / 86400000)
        return diff >= 0 && diff <= maxDays
      }
      return maxDays === 30 && (m.status === 'expiring_soon' || m.status === 'grace_period')
    }).length

  const expiring30 = Math.max(
    members.filter((m) => m.status === 'expiring_soon' || m.status === 'grace_period').length,
    countExpiringWithinDays(30)
  )
  const expiring60 = Math.max(expiring30, countExpiringWithinDays(60))
  const expiring90 = Math.max(expiring60, countExpiringWithinDays(90))

  const paidValues = members
    .map((m) => m.active_memberships?.[0]?.amount_paid || 0)
    .filter((v) => v > 0)
  const avgPackagePriceMinor =
    paidValues.length > 0
      ? Math.round(paidValues.reduce((s, v) => s + v, 0) / paidValues.length)
      : 4350000

  const horizonMonthLabel = (offsetMonths: number) => {
    const d = new Date()
    d.setMonth(d.getMonth() + offsetMonths)
    return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
  }

  const buildHorizon = (days: number, label: string, count: number): HorizonForecast => {
    const totalGross = count * avgPackagePriceMinor
    return {
      days,
      label,
      expiringCount: count,
      totalGrossValueMinor: totalGross,
      scenarios: {
        low: {
          ratePct: 65,
          projectedCollectionsMinor: Math.round(totalGross * 0.65),
        },
        base: {
          ratePct: 78,
          projectedCollectionsMinor: Math.round(totalGross * 0.78),
        },
        high: {
          ratePct: 90,
          projectedCollectionsMinor: Math.round(totalGross * 0.90),
        },
      },
    }
  }

  return [
    buildHorizon(30, `Next 30 Days (${horizonMonthLabel(1)})`, expiring30),
    buildHorizon(60, `Next 60 Days (${horizonMonthLabel(2)})`, expiring60),
    buildHorizon(90, `Next 90 Days (${horizonMonthLabel(3)})`, expiring90),
  ]
}
