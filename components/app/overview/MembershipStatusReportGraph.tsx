'use client'

import React, { useState, useMemo, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { getStoredMembers } from '@/lib/members'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { cn } from '@/lib/utils'

interface DataPoint {
  month: string
  yearLabel: string
  ymPrefix: string
  active: number
  expiring: number
  joined: number
  activeDisplay: string
  expiringDisplay: string
  joinedDisplay: string
}

/**
 * Reconstructs genuine historical month-by-month membership counts from
 * real `[enrolment_date/activation_date, expiry_date]` intervals — ZERO hidden multipliers!
 */
function buildLiveMembershipSeries(members: any[]): DataPoint[] {
  const todayStr = toLocalDateStr()
  const [curY, curM] = todayStr.slice(0, 7).split('-').map(Number)
  const points: DataPoint[] = []

  for (let i = 11; i >= 0; i--) {
    const startDateObj = new Date(curY, curM - 1 - i, 1)
    const endDateObj = new Date(curY, curM - i, 0)
    const ymPrefix = `${startDateObj.getFullYear()}-${String(startDateObj.getMonth() + 1).padStart(2, '0')}`
    const monthStart = `${ymPrefix}-01`
    const monthEnd = `${ymPrefix}-${String(endDateObj.getDate()).padStart(2, '0')}`
    const monthName = startDateObj.toLocaleDateString('en-US', { month: 'short' })
    const yearLabel = `${monthName} ${startDateObj.getFullYear()}`

    let activeCount = 0
    let expiringCount = 0
    let joinedCount = 0

    for (const m of members) {
      const jd = String(m.joined_date || m.joinedDate || '').slice(0, 10)
      if (jd.startsWith(ymPrefix)) joinedCount++

      if (m.blacklisted || m.status === 'blacklisted') continue
      const allMs: any[] = [
        ...(Array.isArray(m.active_memberships) ? m.active_memberships : []),
        ...(Array.isArray(m.past_memberships) ? m.past_memberships : []),
        ...(Array.isArray(m.memberships) ? m.memberships : []),
      ].filter((ms) => String(ms?.status || '').toLowerCase() !== 'void')

      if (allMs.length === 0) {
        if (jd && jd <= monthEnd && (m.status === 'active' || m.status === 'expiring_soon')) {
          activeCount++
        }
        continue
      }

      const wasActiveDuringMonth = allMs.some((ms) => {
        const s = String(ms.activation_date || ms.activationDate || ms.enrolment_date || ms.enrolmentDate || jd || '').slice(0, 10)
        const e = String(ms.expiry_date || ms.expiryDate || '').slice(0, 10)
        if (!e) return s <= monthEnd
        return (!s || s <= monthEnd) && e >= monthStart
      })
      if (wasActiveDuringMonth) activeCount++

      const expiresInMonth = allMs.some((ms) => {
        const e = String(ms.expiry_date || ms.expiryDate || '').slice(0, 10)
        return e.startsWith(ymPrefix)
      })
      if (expiresInMonth) expiringCount++
    }

    points.push({
      month: monthName,
      yearLabel,
      ymPrefix,
      active: activeCount,
      expiring: expiringCount,
      joined: joinedCount,
      activeDisplay: String(activeCount),
      expiringDisplay: String(expiringCount),
      joinedDisplay: `+${joinedCount}`,
    })
  }
  return points
}

function getSmoothSplinePath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return ''
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? 0 : i - 1]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] || p2

    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = p1.y + (p2.y - p0.y) / 6
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = p2.y - (p3.y - p1.y) / 6

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return d
}

export default function MembershipStatusReportGraph({
  className,
  members: externalMembers,
}: {
  className?: string
  members?: any[]
}) {
  const [internalMembers, setInternalMembers] = useState<any[]>(() => getStoredMembers())
  const [hoverIndex, setHoverIndex] = useState<number>(11)

  useEffect(() => {
    if (externalMembers) return
    const syncGraphMembers = () => setInternalMembers(getStoredMembers())
    fetch('/api/members?limit=2000')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.members) && data.members.length > 0) {
          setInternalMembers(data.members)
        }
      })
      .catch(() => null)
    window.addEventListener('dna360_members_updated', syncGraphMembers)
    return () => window.removeEventListener('dna360_members_updated', syncGraphMembers)
  }, [externalMembers])

  const members = externalMembers ?? internalMembers
  const chartData = useMemo(() => buildLiveMembershipSeries(members), [members])

  const width = 860
  const height = 300
  const padLeft = 46
  const padRight = 46
  const padTop = 30
  const padBottom = 40

  const plotWidth = width - padLeft - padRight
  const plotHeight = height - padTop - padBottom

  // True dual Y-axis: Left = Active Base, Right = Monthly Expiries & New Enrolments (NO hidden multipliers!)
  const maxActive = Math.max(100, Math.ceil(Math.max(...chartData.map((d) => d.active), 1) / 100) * 100)
  const maxMonthly = Math.max(20, Math.ceil(Math.max(...chartData.map((d) => Math.max(d.expiring, d.joined)), 1) / 20) * 20)

  const xStep = plotWidth / Math.max(1, chartData.length - 1)
  const getX = (index: number) => padLeft + index * xStep
  const getYLeft = (val: number) => padTop + plotHeight - (Math.max(0, Math.min(maxActive, val)) / maxActive) * plotHeight
  const getYRight = (val: number) => padTop + plotHeight - (Math.max(0, Math.min(maxMonthly, val)) / maxMonthly) * plotHeight

  const goldPoints = chartData.map((d, i) => ({ x: getX(i), y: getYLeft(d.active) }))
  const silverPoints = chartData.map((d, i) => ({ x: getX(i), y: getYRight(d.expiring) }))
  const platinumPoints = chartData.map((d, i) => ({ x: getX(i), y: getYRight(d.joined) }))

  const goldPath = getSmoothSplinePath(goldPoints)
  const silverPath = getSmoothSplinePath(silverPoints)
  const platinumPath = getSmoothSplinePath(platinumPoints)

  const leftTicks = [maxActive, Math.round(maxActive * 0.75), Math.round(maxActive * 0.5), Math.round(maxActive * 0.25), 0]
  const rightTicks = [maxMonthly, Math.round(maxMonthly * 0.75), Math.round(maxMonthly * 0.5), Math.round(maxMonthly * 0.25), 0]

  const activeData = chartData[hoverIndex] || chartData[chartData.length - 1]
  const activeGold = goldPoints[hoverIndex] || goldPoints[goldPoints.length - 1]

  return (
    <div
      className={cn(
        'bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-card)] p-5 sm:p-6 relative overflow-hidden shadow-2xl select-none',
        className
      )}
    >
      {/* ─── Header: Title & Legend ─── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="text-lg sm:text-xl font-medium text-white font-display tracking-tight">
            Membership Status Report
          </h3>
          <p className="text-xs text-[var(--ink-3)] font-data mt-0.5">
            POWAI FLAGSHIP · ACTUAL 12-MONTH COHORT &amp; EXPIRY HISTORY ({members.length} MEMBERS) · DUAL AXIS
          </p>
        </div>

        {/* Legend */}
        <div className="flex items-center gap-4 text-xs font-medium flex-wrap">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#EAB308] shadow-[0_0_8px_rgba(234,179,8,0.7)]" />
            <span className="text-[var(--ink)]">Active Base (L)</span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#F97316] shadow-[0_0_8px_rgba(249,115,22,0.7)]" />
            <span className="text-[var(--ink)]">Expiring (R)</span>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E] shadow-[0_0_8px_rgba(34,197,94,0.7)]" />
            <span className="text-[var(--ink)]">New Joins (R)</span>
          </div>
        </div>
      </div>

      {/* ─── Responsive Graph SVG Container ─── */}
      <div className="relative w-full overflow-x-auto no-scrollbar pt-2">
        <div className="relative min-w-[680px] pt-24">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto overflow-visible cursor-crosshair"
            onMouseLeave={() => setHoverIndex(chartData.length - 1)}
          >
            <defs>
              <filter id="goldGlow" x="-20%" y="-20%" width="140%" height="140%">
                <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor="#EAB308" floodOpacity="0.45" />
              </filter>
              <filter id="silverGlow" x="-20%" y="-20%" width="140%" height="140%">
                <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor="#F97316" floodOpacity="0.45" />
              </filter>
              <filter id="platGlow" x="-20%" y="-20%" width="140%" height="140%">
                <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor="#22C55E" floodOpacity="0.45" />
              </filter>
              <linearGradient id="areaGold" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#EAB308" stopOpacity="0.12" />
                <stop offset="100%" stopColor="#EAB308" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Horizontal Grid Lines + Left Axis (Active Base) + Right Axis (Monthly Flows) */}
            {leftTicks.map((tick, idx) => {
              const yPos = getYLeft(tick)
              const rTick = rightTicks[idx]
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={yPos}
                    x2={width - padRight}
                    y2={yPos}
                    stroke="rgba(255,255,255,0.06)"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 10}
                    y={yPos + 4}
                    textAnchor="end"
                    className="fill-[#EAB308]/70 font-data text-[10px]"
                  >
                    {tick}
                  </text>
                  <text
                    x={width - padRight + 10}
                    y={yPos + 4}
                    textAnchor="start"
                    className="fill-white/40 font-data text-[10px]"
                  >
                    {rTick}
                  </text>
                </g>
              )
            })}

            {/* Gold Area Fill */}
            <path
              d={`${goldPath} L ${getX(chartData.length - 1)} ${padTop + plotHeight} L ${padLeft} ${padTop + plotHeight} Z`}
              fill="url(#areaGold)"
            />

            {/* Curves */}
            <path d={goldPath} fill="none" stroke="#EAB308" strokeWidth="2.5" filter="url(#goldGlow)" />
            <path d={silverPath} fill="none" stroke="#F97316" strokeWidth="2" filter="url(#silverGlow)" />
            <path d={platinumPath} fill="none" stroke="#22C55E" strokeWidth="2" filter="url(#platGlow)" />

            {/* Vertical hover crosshair */}
            <line
              x1={activeGold.x}
              y1={padTop}
              x2={activeGold.x}
              y2={padTop + plotHeight}
              stroke="rgba(255,255,255,0.2)"
              strokeDasharray="3 3"
            />

            {/* Points */}
            {goldPoints.map((p, i) => (
              <circle
                key={`g_${i}`}
                cx={p.x}
                cy={p.y}
                r={i === hoverIndex ? 5 : 2.5}
                fill={i === hoverIndex ? '#FDE047' : '#EAB308'}
                stroke="#0B1120"
                strokeWidth="1.5"
              />
            ))}
            {silverPoints.map((p, i) => (
              <circle
                key={`s_${i}`}
                cx={p.x}
                cy={p.y}
                r={i === hoverIndex ? 4.5 : 2}
                fill="#F97316"
                stroke="#0B1120"
                strokeWidth="1.2"
              />
            ))}
            {platinumPoints.map((p, i) => (
              <circle
                key={`p_${i}`}
                cx={p.x}
                cy={p.y}
                r={i === hoverIndex ? 4.5 : 2}
                fill="#22C55E"
                stroke="#0B1120"
                strokeWidth="1.2"
              />
            ))}

            {/* X-axis Labels */}
            {chartData.map((d, i) => (
              <text
                key={d.ymPrefix}
                x={getX(i)}
                y={padTop + plotHeight + 22}
                textAnchor="middle"
                className={cn(
                  'font-data text-[10px] transition-colors',
                  i === hoverIndex ? 'fill-white font-semibold' : 'fill-white/40'
                )}
              >
                {d.month}
              </text>
            ))}

            {/* Invisible hover columns */}
            {chartData.map((d, i) => (
              <rect
                key={`hit_${i}`}
                x={getX(i) - xStep / 2}
                y={padTop}
                width={xStep}
                height={plotHeight + 24}
                fill="transparent"
                onMouseEnter={() => setHoverIndex(i)}
              />
            ))}
          </svg>

          {/* Dynamic Floating Callout Card */}
          <AnimatePresence mode="wait">
            <motion.div
              key={activeData.ymPrefix}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
              className="absolute top-0 left-4 right-4 sm:right-auto sm:min-w-[290px] rounded-xl border border-white/10 bg-[#0B1221]/95 backdrop-blur-md px-4 py-2.5 shadow-xl"
            >
              <div className="flex items-center justify-between gap-4 border-b border-white/10 pb-1.5 mb-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-white/90 font-data">
                  {activeData.yearLabel}
                </span>
                <span className="text-[10px] text-white/40 font-data">Exact counts (unscaled)</span>
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs font-data">
                <div>
                  <span className="block text-[9px] uppercase text-[#EAB308]/80">Active</span>
                  <span className="text-sm font-bold text-[#FDE047] tabular-nums">{activeData.activeDisplay}</span>
                </div>
                <div>
                  <span className="block text-[9px] uppercase text-[#F97316]/80">Expiring</span>
                  <span className="text-sm font-bold text-[#FB923C] tabular-nums">{activeData.expiringDisplay}</span>
                </div>
                <div>
                  <span className="block text-[9px] uppercase text-[#22C55E]/80">New Joins</span>
                  <span className="text-sm font-bold text-[#4ADE80] tabular-nums">{activeData.joinedDisplay}</span>
                </div>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}
