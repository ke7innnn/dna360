'use client'

import React, { useState, useEffect } from 'react'
import { Target, Calendar } from 'lucide-react'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { cn } from '@/lib/utils'

export interface MonthTargetAchievement {
  month: string
  targetLakhs: number
  achievedLakhs: number
  isCurrent?: boolean
}

export interface RevenueTrendPoint {
  month: string
  label: string
  cashCollectedMinor: number
  billedMinor?: number
  membershipBookAddedMinor?: number
  newMembersCount?: number
  invoiceCount?: number
}

function buildTwelveMonthSeries(
  trend: RevenueTrendPoint[] | null,
  invoices: any[],
  mrrMinor: number,
  configuredTargets: Record<string, number>
): { data: MonthTargetAchievement[]; benchmarkLabel: string; usedBookAddedFallback: boolean } {
  const todayStr = toLocalDateStr()
  const [curY, curM] = todayStr.slice(0, 7).split('-').map(Number)
  const byMonthCash = new Map<string, number>()

  if (trend && trend.length > 0) {
    for (const pt of trend) {
      byMonthCash.set(pt.month, pt.cashCollectedMinor || 0)
    }
  } else {
    for (const inv of invoices) {
      if (!inv || inv.status === 'void' || !inv.issueDate) continue
      const ym = String(inv.issueDate).slice(0, 7)
      const paid = Number(inv.paidAmountMinor ?? inv.grandTotalMinor ?? 0)
      byMonthCash.set(ym, (byMonthCash.get(ym) || 0) + paid)
    }
  }

  const totalCash = Array.from(byMonthCash.values()).reduce((a, b) => a + b, 0)
  const usedBookAddedFallback =
    totalCash === 0 && Boolean(trend && trend.some((pt) => (pt.membershipBookAddedMinor || 0) > 0))

  // Honest target: configured monthly target if present, else Active Portfolio MRR benchmark (NOT fake ₹12.0L!)
  const defaultBenchmarkMinor = mrrMinor > 0 ? mrrMinor : 0
  const benchmarkLabel = Object.keys(configuredTargets).length > 0 ? 'Configured Target' : 'Portfolio MRR Benchmark'

  const data: MonthTargetAchievement[] = []
  for (let i = 11; i >= 0; i--) {
    const d = new Date(curY, curM - 1 - i, 1)
    const ymKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const monthShort = d.toLocaleDateString('en-US', { month: 'short' })
    const yearShort = String(d.getFullYear()).slice(-2)
    const isCurrent = i === 0

    const trendPt = trend?.find((pt) => pt.month === ymKey)
    const minorTotal = usedBookAddedFallback
      ? trendPt?.membershipBookAddedMinor || 0
      : byMonthCash.get(ymKey) || 0
    const targetMinor = configuredTargets[ymKey] || defaultBenchmarkMinor

    data.push({
      month: `${monthShort} ${yearShort}`,
      targetLakhs: Math.round((targetMinor / 10000000) * 100) / 100,
      achievedLakhs: Math.round((minorTotal / 10000000) * 100) / 100,
      isCurrent,
    })
  }
  return { data, benchmarkLabel, usedBookAddedFallback }
}

export default function TargetAchievementChart({
  className,
  compact = false,
  monthlyTrend: externalTrend,
  mrrMinor: externalMrrMinor,
  revenueTargets: externalTargets,
}: {
  className?: string
  compact?: boolean
  monthlyTrend?: RevenueTrendPoint[] | null
  mrrMinor?: number
  revenueTargets?: Record<string, number>
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [fetchedTrend, setFetchedTrend] = useState<RevenueTrendPoint[] | null>(null)
  const [fetchedMrr, setFetchedMrr] = useState<number>(0)
  const [fetchedTargets, setFetchedTargets] = useState<Record<string, number>>({})
  const [invoices, setInvoices] = useState<any[]>([])

  useEffect(() => {
    const load = () => {
      if (!externalTrend) {
        fetch('/api/revenue')
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (Array.isArray(data?.monthlyTrend)) setFetchedTrend(data.monthlyTrend)
            if (typeof data?.portfolio?.mrrMinor === 'number') setFetchedMrr(data.portfolio.mrrMinor)
            if (data?.revenueTargets) setFetchedTargets(data.revenueTargets)
          })
          .catch(() => null)
      }
      fetch('/api/members?includeInvoices=true')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (Array.isArray(data?.invoices)) setInvoices(data.invoices)
        })
        .catch(() => null)
    }
    load()
    window.addEventListener('dna360_invoices_updated', load)
    window.addEventListener('dna360_members_updated', load)
    return () => {
      window.removeEventListener('dna360_invoices_updated', load)
      window.removeEventListener('dna360_members_updated', load)
    }
  }, [externalTrend])

  const activeTrend = externalTrend ?? fetchedTrend
  const activeMrr = externalMrrMinor ?? fetchedMrr
  const activeTargets = externalTargets ?? fetchedTargets

  const { data: twelveMonthData, benchmarkLabel, usedBookAddedFallback } = React.useMemo(
    () => buildTwelveMonthSeries(activeTrend, invoices, activeMrr, activeTargets),
    [activeTrend, invoices, activeMrr, activeTargets]
  )

  const currentMonthLabel = React.useMemo(
    () => parseLocalDate(`${toLocalDateStr().slice(0, 7)}-01`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    []
  )
  const dayOfMonth = Number(toLocalDateStr().slice(8, 10))
  const [yNow, mNow] = toLocalDateStr().slice(0, 7).split('-').map(Number)
  const daysInMonth = new Date(yNow, mNow, 0).getDate()

  const currentMonthData = twelveMonthData.find((d) => d.isCurrent) || twelveMonthData[twelveMonthData.length - 1]
  const currentTargetLakhs = currentMonthData?.targetLakhs || 0
  const currentAchievedLakhs = currentMonthData?.achievedLakhs || 0
  const currentPct = currentTargetLakhs > 0 ? Math.round((currentAchievedLakhs / currentTargetLakhs) * 1000) / 10 : 0
  const currentRemainingLakhs = Math.max(0, Math.round((currentTargetLakhs - currentAchievedLakhs) * 100) / 100)

  const maxLakhs = Math.max(...twelveMonthData.map((d) => Math.max(d.targetLakhs, d.achievedLakhs)), 1)
  const totalTargetLakhs = twelveMonthData.reduce((acc, d) => acc + d.targetLakhs, 0)
  const totalAchievedLakhs = twelveMonthData.reduce((acc, d) => acc + d.achievedLakhs, 0)
  const overallPct = totalTargetLakhs > 0 ? Math.round((totalAchievedLakhs / totalTargetLakhs) * 1000) / 10 : 0

  return (
    <div
      className={cn(
        'rounded-[var(--r-card)] border border-[var(--line)] bg-[var(--surface)] p-5 space-y-5',
        className
      )}
    >
      {/* ─── Header & Current Month Callout Strip ─── */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[var(--line)] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#38BDF8]/15 border border-[#38BDF8]/30 flex items-center justify-center text-[#38BDF8]">
              <Target className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display font-semibold text-lg text-white">
                {usedBookAddedFallback ? 'Membership Book Added vs. MRR Run-Rate' : 'Target vs. Achievement'}
              </h3>
              <p className="font-ui text-xs text-[var(--ink-3)]">
                {usedBookAddedFallback
                  ? 'Estimated catalog book value from imported join dates (post-cutover cash invoices start 1 Jan)'
                  : `Last 12 months actual cash collections vs. ${benchmarkLabel.toLowerCase()}`}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.08]">
            <p className="text-[10px] uppercase font-bold text-[var(--ink-3)] font-data tracking-wider">
              {benchmarkLabel.toUpperCase()}
            </p>
            <p className="text-base font-bold text-white font-data tabular-nums">
              {currentTargetLakhs > 0 ? `₹${currentTargetLakhs.toFixed(2)}L` : 'Not set'}
            </p>
          </div>

          <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
            <p className="text-[10px] uppercase font-bold text-emerald-400 font-data tracking-wider">
              {usedBookAddedFallback ? 'BOOK ADDED (MTD)' : 'COLLECTED (MTD)'}
            </p>
            <p className="text-base font-bold text-emerald-300 font-data tabular-nums">
              ₹{currentAchievedLakhs.toFixed(2)}L{' '}
              {currentTargetLakhs > 0 && (
                <span className="text-xs font-semibold text-emerald-400/80">({currentPct}%)</span>
              )}
            </p>
          </div>

          <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25">
            <p className="text-[10px] uppercase font-bold text-amber-300 font-data tracking-wider">
              DAY {dayOfMonth} OF {daysInMonth}
            </p>
            <p className="text-base font-bold text-amber-200 font-data tabular-nums">
              {currentTargetLakhs > 0 ? `₹${currentRemainingLakhs.toFixed(2)}L left` : '—'}
            </p>
          </div>
        </div>
      </div>

      {/* ─── Current Month Progress Meter ─── */}
      <div className="space-y-2 p-3.5 rounded-xl bg-white/[0.02] border border-white/[0.06]">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-ui">
          <span className="text-white/80 font-medium flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>{currentMonthLabel} {usedBookAddedFallback ? 'Membership Value Added' : 'Collection Pace'}</span>
          </span>
          <span className="font-data font-bold text-[#38BDF8] tabular-nums">
            {currentTargetLakhs > 0
              ? `${currentPct}% · ₹${currentAchievedLakhs.toFixed(2)}L / ₹${currentTargetLakhs.toFixed(2)}L`
              : `₹${currentAchievedLakhs.toFixed(2)}L`}
          </span>
        </div>

        <div className="h-2.5 w-full bg-white/[0.08] rounded-full overflow-hidden p-0.5">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#38BDF8] via-emerald-400 to-[#10B981] transition-all duration-700"
            style={{ width: `${Math.min(currentPct, 100)}%` }}
          />
        </div>

        <div className="flex items-center justify-between text-[11px] text-[var(--ink-3)] font-data">
          <span>0%</span>
          <span>12M Total: ₹{totalAchievedLakhs.toFixed(2)}L{totalTargetLakhs > 0 ? ` (${overallPct}%)` : ''}</span>
          <span>100%</span>
        </div>
      </div>

      {/* ─── 12-Month Dual Comparison Bar Chart ─── */}
      <div className="space-y-3 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-ui text-xs font-semibold text-white/90">
            Last 12 Months Dual Comparison (₹ Lakhs)
          </span>
          <div className="flex items-center gap-4 text-xs font-ui">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-white/20 border border-white/40 inline-block" />
              <span className="text-[var(--ink-3)]">{benchmarkLabel}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-gradient-to-t from-emerald-500 to-[#38BDF8] inline-block" />
              <span className="text-emerald-400 font-medium">
                {usedBookAddedFallback ? 'Book Added' : 'Collected'}
              </span>
            </div>
          </div>
        </div>

        <div className={cn('grid grid-cols-6 sm:grid-cols-12 gap-2 items-end pt-6', compact ? 'h-44' : 'h-56')}>
          {twelveMonthData.map((d, i) => {
            const tH = Math.max(4, Math.round((d.targetLakhs / maxLakhs) * 100))
            const aH = d.achievedLakhs > 0 ? Math.max(4, Math.round((d.achievedLakhs / maxLakhs) * 100)) : 2
            const isHovered = hoveredIdx === i
            return (
              <div
                key={d.month}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="relative flex flex-col items-center justify-end h-full gap-1.5 group cursor-pointer"
              >
                {isHovered && (
                  <div className="absolute -top-2 z-20 whitespace-nowrap rounded-lg bg-[#090D18] border border-white/15 px-2 py-1 text-[10px] font-data shadow-xl pointer-events-none">
                    <div className="font-bold text-white">{d.month}</div>
                    <div className="text-emerald-300">₹{d.achievedLakhs.toFixed(2)}L</div>
                    {d.targetLakhs > 0 && (
                      <div className="text-white/50">Ref: ₹{d.targetLakhs.toFixed(2)}L</div>
                    )}
                  </div>
                )}
                <div className="flex items-end justify-center gap-1 w-full h-full px-0.5">
                  <div
                    className="w-2 sm:w-2.5 rounded-t bg-white/15 border border-white/25 transition-all"
                    style={{ height: `${tH}%` }}
                  />
                  <div
                    className={cn(
                      'w-2 sm:w-2.5 rounded-t transition-all',
                      d.isCurrent
                        ? 'bg-gradient-to-t from-[#38BDF8] to-emerald-300 shadow-[0_0_12px_rgba(56,189,248,0.45)]'
                        : 'bg-gradient-to-t from-emerald-600/80 to-emerald-400/90'
                    )}
                    style={{ height: `${aH}%` }}
                  />
                </div>
                <span className={cn('text-[9px] font-data', d.isCurrent ? 'text-[#38BDF8] font-bold' : 'text-[var(--ink-3)]')}>
                  {d.month.split(' ')[0]}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
