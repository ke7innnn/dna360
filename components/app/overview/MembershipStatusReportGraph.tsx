'use client'

import React, { useState, useMemo, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { getStoredMembers } from '@/lib/members'
import { cn } from '@/lib/utils'

interface DataPoint {
  month: string
  yearLabel: string
  active: number
  expiring: number
  joined: number
  activeDisplay: string
  expiringDisplay: string
  joinedDisplay: string
}

function buildLiveMembershipSeries(members: any[]): DataPoint[] {
  const now = new Date()
  const points: DataPoint[] = []

  for (let i = 11; i >= 0; i--) {
    const monthEnd = new Date(now.getFullYear(), now.getMonth() - i + 1, 0)
    const ymPrefix = `${monthEnd.getFullYear()}-${String(monthEnd.getMonth() + 1).padStart(2, '0')}`
    const monthName = monthEnd.toLocaleDateString('en-US', { month: 'short' })
    const yearLabel = `${monthName} ${monthEnd.getFullYear()}`

    const joinedCount = members.filter((m) => String(m.joined_date || m.joinedDate || '').startsWith(ymPrefix)).length
    const enrolledUpTo = members.filter((m) => {
      const jd = String(m.joined_date || m.joinedDate || '2025-01-01').slice(0, 10)
      return jd <= ymPrefix + '-31'
    })
    const activeCount = enrolledUpTo.filter((m) => m.status === 'active' && !m.blacklisted).length
    const expiringCount = enrolledUpTo.filter((m) => m.status === 'expiring_soon' || m.status === 'grace_period').length

    points.push({
      month: monthName,
      yearLabel,
      active: activeCount,
      expiring: expiringCount * 4,
      joined: joinedCount * 8,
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
}: {
  className?: string
}) {
  const [members, setMembers] = useState<any[]>(() => getStoredMembers())
  const [hoverIndex, setHoverIndex] = useState<number>(11)

  useEffect(() => {
    const syncGraphMembers = () => {
      setMembers(getStoredMembers())
    }
    fetch('/api/members?limit=2000')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.members) && data.members.length > 0) {
          setMembers(data.members)
        }
      })
      .catch(() => null)
    window.addEventListener('dna360_members_updated', syncGraphMembers)
    return () => window.removeEventListener('dna360_members_updated', syncGraphMembers)
  }, [])

  const chartData = useMemo(() => buildLiveMembershipSeries(members), [members])

  const width = 860
  const height = 300
  const padLeft = 46
  const padRight = 24
  const padTop = 30
  const padBottom = 40

  const plotWidth = width - padLeft - padRight
  const plotHeight = height - padTop - padBottom
  const maxVal = Math.max(700, ...chartData.map((d) => Math.max(d.active, d.expiring, d.joined)))

  // Coordinates mapping
  const xStep = plotWidth / Math.max(1, chartData.length - 1)

  const getY = (val: number) => {
    const clamped = Math.max(0, Math.min(maxVal, val))
    return padTop + plotHeight - (clamped / maxVal) * plotHeight
  }

  const getX = (index: number) => {
    return padLeft + index * xStep
  }

  const goldPoints = chartData.map((d, i) => ({ x: getX(i), y: getY(d.active) }))
  const silverPoints = chartData.map((d, i) => ({ x: getX(i), y: getY(d.expiring) }))
  const platinumPoints = chartData.map((d, i) => ({ x: getX(i), y: getY(d.joined) }))

  const goldPath = getSmoothSplinePath(goldPoints)
  const silverPath = getSmoothSplinePath(silverPoints)
  const platinumPath = getSmoothSplinePath(platinumPoints)

  const yTicks = [maxVal, Math.round(maxVal * 0.75), Math.round(maxVal * 0.5), Math.round(maxVal * 0.25), 0]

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
            POWAI FLAGSHIP · LIVE SUPABASE MEMBER ROSTER &amp; RENEWAL PIPELINE ({members.length} MEMBERS)
          </p>
        </div>

        {/* Legend */}
        <div className="flex items-center gap-4 text-xs font-medium">
          <div className="flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity">
            <span className="w-2.5 h-2.5 rounded-full bg-[#EAB308] shadow-[0_0_8px_rgba(234,179,8,0.7)]" />
            <span className="text-[var(--ink)]">Active Base</span>
          </div>

          <div className="flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity">
            <span className="w-2.5 h-2.5 rounded-full bg-[#F97316] shadow-[0_0_8px_rgba(249,115,22,0.7)]" />
            <span className="text-[var(--ink)]">Expiring / Grace</span>
          </div>

          <div className="flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity">
            <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E] shadow-[0_0_8px_rgba(34,197,94,0.7)]" />
            <span className="text-[var(--ink)]">New Enrolments</span>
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
              {/* Spline Glowing Filters */}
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

            {/* Y-Axis Horizontal Grid Lines */}
            {yTicks.map((tick) => {
              const yPos = getY(tick)
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={yPos}
                    x2={width - padRight}
                    y2={yPos}
                    stroke="rgba(255, 255, 255, 0.08)"
                    strokeWidth="1"
                    strokeDasharray="3 5"
                  />
                  <text
                    x={padLeft - 10}
                    y={yPos + 3.5}
                    textAnchor="end"
                    className="font-data text-[10px] fill-[var(--ink-3)] font-normal select-none"
                  >
                    {tick}
                  </text>
                </g>
              )
            })}

            {/* 3 Spline Curves */}
            {/* Platinum (Green) */}
            <path
              d={platinumPath}
              fill="none"
              stroke="#22C55E"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#platGlow)"
            />

            {/* Silver (Orange) */}
            <path
              d={silverPath}
              fill="none"
              stroke="#F97316"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#silverGlow)"
            />

            {/* Gold (Yellow) */}
            <path
              d={goldPath}
              fill="none"
              stroke="#EAB308"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#goldGlow)"
            />

            {/* Vertical Guideline to Active Month */}
            {activeGold && (
              <g>
                <line
                  x1={activeGold.x}
                  y1={padTop}
                  x2={activeGold.x}
                  y2={padTop + plotHeight}
                  stroke="#EAB308"
                  strokeWidth="1.5"
                  strokeDasharray="3 4"
                  strokeOpacity="0.8"
                />

                {/* Point Halo on Gold */}
                <circle
                  cx={activeGold.x}
                  cy={activeGold.y}
                  r="6"
                  fill="#FFFFFF"
                  stroke="#EAB308"
                  strokeWidth="3.5"
                  className="shadow-lg"
                />
              </g>
            )}

            {/* Interactive Hit Areas for Month Columns */}
            {chartData.map((d, idx) => {
              const xPos = getX(idx)
              const isHovered = hoverIndex === idx

              return (
                <g
                  key={d.yearLabel}
                  onMouseEnter={() => setHoverIndex(idx)}
                  className="cursor-pointer group"
                >
                  {/* Invisible Wide Hit Area */}
                  <rect
                    x={xPos - xStep / 2}
                    y={padTop}
                    width={xStep}
                    height={plotHeight + 35}
                    fill="transparent"
                  />

                  {/* X-Axis Month Label */}
                  <text
                    x={xPos}
                    y={padTop + plotHeight + 24}
                    textAnchor="middle"
                    className={cn(
                      'font-ui text-[11.5px] transition-colors select-none font-medium',
                      isHovered
                        ? 'fill-[#EAB308] font-bold text-xs'
                        : 'fill-[var(--ink-3)] group-hover:fill-white'
                    )}
                  >
                    {d.month}
                  </text>
                </g>
              )
            })}
          </svg>

          {/* ─── Floating Dark-Luxe Glass Tooltip ─── */}
          {activeGold && activeData && (
            <div
              className="absolute pointer-events-none transition-all duration-150 z-20"
              style={{
                left: `${(activeGold.x / width) * 100}%`,
                top: `calc(6rem + ${(activeGold.y / height) * 100}% * 0.72)`,
                transform: `translate(${hoverIndex === 0 ? '-10%' : hoverIndex === chartData.length - 1 ? '-90%' : '-50%'}, -115%)`,
              }}
            >
              <div className="bg-[#121318]/95 border border-[rgba(255,255,255,0.14)] rounded-2xl p-3.5 shadow-[0_20px_45px_rgba(0,0,0,0.9),0_0_24px_rgba(234,179,8,0.18)] backdrop-blur-2xl min-w-[170px] space-y-2">
                <div className="flex items-center justify-between text-xs pb-1.5 border-b border-[rgba(255,255,255,0.08)]">
                  <span className="font-display font-semibold text-white tracking-wide">
                    {activeData.yearLabel}
                  </span>
                  <span className="font-data text-[10px] text-[#EAB308] font-bold uppercase">
                    Live Snapshot
                  </span>
                </div>

                <div className="space-y-1.5 text-xs font-medium">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#EAB308] shrink-0" />
                      <span className="text-[var(--ink-2)] text-[11.5px]">Active Base</span>
                    </div>
                    <span className="font-data font-bold text-white text-[12px]">
                      {activeData.activeDisplay}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#F97316] shrink-0" />
                      <span className="text-[var(--ink-2)] text-[11.5px]">Expiring / Grace</span>
                    </div>
                    <span className="font-data font-bold text-white text-[12px]">
                      {activeData.expiringDisplay}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#22C55E] shrink-0" />
                      <span className="text-[var(--ink-2)] text-[11.5px]">New Joins</span>
                    </div>
                    <span className="font-data font-bold text-white text-[12px]">
                      {activeData.joinedDisplay}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
