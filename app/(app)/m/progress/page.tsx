'use client'

import React, { useState, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  TrendingUp,
  Plus,
  Scale,
  CheckCircle2,
  Activity,
  X,
  Flame,
  Dumbbell,
  ShieldCheck,
} from 'lucide-react'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'
import { useAuth } from '@/context/AuthContext'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { downloadOrShareFile } from '@/lib/mobile-links'

interface PrRecord {
  exerciseId: string
  exerciseName: string
  value: number
  unit: string
  achievedAt?: string
}

interface VolumePoint {
  date: string
  volumeKg: number
}

interface BodyMetricPoint {
  id: string
  recordedAt: string
  weightKg: number | null
  bodyFatPct: number | null
  measurements?: any
}

export default function MemberProgressPage() {
  const { user } = useAuth()
  const { profile, refresh: refreshProfile } = useMemberPortalSync()

  const [activeSegment, setActiveSegment] = useState<'strength' | 'body' | 'attendance'>('strength')
  const [metricModalOpen, setMetricModalOpen] = useState(false)
  const [weightInput, setWeightInput] = useState('')
  const [bodyFatInput, setBodyFatInput] = useState('')
  const [muscleMassInput, setMuscleMassInput] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const [prBoard, setPrBoard] = useState<PrRecord[]>([])
  const [volumeTimeline, setVolumeTimeline] = useState<VolumePoint[]>([])
  const [bodyMetrics, setBodyMetrics] = useState<BodyMetricPoint[]>([])

  const loadProgress = useCallback(async () => {
    if (!user?.id || typeof window === 'undefined') return
    try {
      const res = await fetch('/api/training/progress', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        setPrBoard(Array.isArray(data.prBoard) ? data.prBoard : [])
        setVolumeTimeline(Array.isArray(data.volumeTimeline) ? data.volumeTimeline : [])
        setBodyMetrics(Array.isArray(data.bodyMetrics) ? data.bodyMetrics : [])
      }
    } catch {
      // keep existing state on transient offline
    }
  }, [user?.id])

  useEffect(() => {
    loadProgress()
  }, [loadProgress, profile?.totalVisits, profile?.fitnessMetrics?.length])

  const streakCount = profile?.attendanceStreak ?? 0
  const visitCount = profile?.totalVisits ?? 0
  const recentWorkouts = profile?.recentWorkouts || []

  const metricsSource = bodyMetrics.length > 0 ? bodyMetrics : profile?.fitnessMetrics || []
  const latestMetric = metricsSource[0] || null
  const oldestMetric = metricsSource.length > 1 ? metricsSource[metricsSource.length - 1] : null

  const currentWeight =
    latestMetric?.weightKg !== null && latestMetric?.weightKg !== undefined
      ? Number(latestMetric.weightKg).toFixed(1)
      : '—'
  const currentBodyFat =
    latestMetric?.bodyFatPct !== null && latestMetric?.bodyFatPct !== undefined
      ? Number(latestMetric.bodyFatPct).toFixed(1)
      : '—'
  const latestMuscleRaw =
    (latestMetric as any)?.muscleMassKg ?? (latestMetric?.measurements as any)?.muscleMassKg
  const currentMuscleMass =
    latestMuscleRaw !== null && latestMuscleRaw !== undefined
      ? Number(latestMuscleRaw).toFixed(1)
      : '—'

  const weightDelta =
    latestMetric?.weightKg && oldestMetric?.weightKg
      ? (latestMetric.weightKg - oldestMetric.weightKg).toFixed(1)
      : null
  const bodyFatDelta =
    latestMetric?.bodyFatPct && oldestMetric?.bodyFatPct
      ? (latestMetric.bodyFatPct - oldestMetric.bodyFatPct).toFixed(1)
      : null

  const maxVol = Math.max(1, ...volumeTimeline.map((v) => v.volumeKg))
  const latestWeekVolume = volumeTimeline[volumeTimeline.length - 1]?.volumeKg || 0

  const weightSamples = metricsSource
    .filter((m) => m.weightKg !== null && m.weightKg !== undefined)
    .slice(0, 8)
    .reverse()
  const maxWeightSample = Math.max(1, ...weightSamples.map((m) => Number(m.weightKg || 0)))

  const handleSaveMetric = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!weightInput && !bodyFatInput && !muscleMassInput) return
    setIsSaving(true)
    try {
      const payload = {
        memberId: profile?.memberId || user?.id,
        recordedAt: new Date().toISOString(),
        weightKg: weightInput ? parseFloat(weightInput) : null,
        bodyFatPct: bodyFatInput ? parseFloat(bodyFatInput) : null,
        measurements: muscleMassInput ? { muscleMassKg: parseFloat(muscleMassInput), source: 'Self-Logged' } : { source: 'Self-Logged' },
      }
      const res = await fetch('/api/training/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(err.error || 'Could not save body metric')
        return
      }

      setMetricModalOpen(false)
      setWeightInput('')
      setBodyFatInput('')
      setMuscleMassInput('')
      toast.success('Body metric saved to Supabase')
      await Promise.all([loadProgress(), refreshProfile()])
    } catch {
      toast.error('Network error while saving measurement')
    } finally {
      setIsSaving(false)
    }
  }

  const handleExportData = async (format: 'csv' | 'json') => {
    const filename = `dna360-training-export.${format}`
    const mimeType = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json'
    const result = await downloadOrShareFile(`/api/training/export?format=${format}`, filename, mimeType)
    if (!result.ok) {
      toast.error(result.error || `Could not export ${format.toUpperCase()} data right now.`)
      return
    }
    if (!result.cancelled) {
      toast.success(
        result.shared
          ? `Shared ${format.toUpperCase()} fitness export`
          : `Exported fitness telemetry in ${format.toUpperCase()}`,
        { description: 'DPDP-compliant biometric export ready.' }
      )
    }
  }

  return (
    <div className="w-full max-w-5xl mx-auto pt-1 pb-28 px-4 select-none">
      {/* Header */}
      <div className="member-hdr flex items-center justify-between gap-3">
        <div>
          <p className="hi">Your</p>
          <h1 className="nm text-2xl sm:text-3xl text-white">Progress</h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setMetricModalOpen(true)}
            className="member-icbtn shrink-0"
            title="Add Measurement"
          >
            <Plus className="w-4 h-4 text-white" />
          </button>
        </div>
      </div>

      {/* Segments Bar */}
      <div className="flex bg-[var(--surface)] border border-[var(--line)] rounded-full p-1 mb-5 max-w-md mx-auto sm:max-w-none">
        {(['strength', 'body', 'attendance'] as const).map((seg) => (
          <button
            key={seg}
            onClick={() => setActiveSegment(seg)}
            className={cn(
              'flex-1 py-2 text-center rounded-full text-xs transition-all capitalize cursor-pointer font-medium',
              activeSegment === seg
                ? 'bg-gradient-to-r from-[#1E40AF] via-[#3B82F6] to-[#38BDF8] text-white font-bold shadow-[0_4px_12px_rgba(59,130,246,0.5)]'
                : 'text-[var(--ink-3)] hover:text-white'
            )}
          >
            {seg}
          </button>
        ))}
      </div>

      <AnimatePresence mode="wait">
        {/* ─── SEGMENT 1: STRENGTH ─── */}
        {activeSegment === 'strength' && (
          <motion.div
            key="strength"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="grid grid-cols-1 md:grid-cols-2 gap-5"
          >
            <div className="space-y-4">
              <div className="member-sec">
                <h3>Personal bests</h3>
                <span className="text-xs text-[#38BDF8] font-mono">Live Records</span>
              </div>

              {prBoard.length === 0 ? (
                <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--line)] text-center space-y-2">
                  <Dumbbell className="w-7 h-7 text-[var(--ink-3)] mx-auto opacity-50" />
                  <p className="text-sm font-semibold text-white">No lift PRs recorded yet</p>
                  <p className="text-xs text-[var(--ink-3)] max-w-xs mx-auto">
                    Complete a workout session logging sets and weights to unlock personal records.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  {prBoard.slice(0, 6).map((p) => (
                    <div
                      key={p.exerciseId}
                      className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between"
                    >
                      <p className="text-xs text-[var(--ink-3)] font-ui font-medium truncate">
                        {p.exerciseName}
                      </p>
                      <div className="flex items-baseline gap-1 my-1.5">
                        <span className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-none">
                          {p.value}
                        </span>
                        <span className="text-xs text-[var(--ink-3)] font-ui font-medium">
                          {p.unit}
                        </span>
                      </div>
                      <p className="font-sans tabular-nums text-[9px] text-[var(--ok)] font-semibold tracking-wider">
                        {p.achievedAt ? p.achievedAt.slice(0, 10) : 'BEST LIFT'}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <div className="member-sec pt-3">
                <h3>Recent workouts</h3>
                <button
                  onClick={() => handleExportData('csv')}
                  className="text-xs text-[#38BDF8] hover:underline cursor-pointer"
                >
                  Export log
                </button>
              </div>

              {recentWorkouts.length === 0 ? (
                <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--line)] text-center space-y-2">
                  <p className="text-sm font-semibold text-white">No completed workouts yet</p>
                  <p className="text-xs text-[var(--ink-3)] max-w-xs mx-auto">
                    Logged workouts from your active routine or freestyle sessions will appear here.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {recentWorkouts.slice(0, 6).map((w: any) => (
                    <div key={w.id} className="member-lrow">
                      <div className="member-lic" style={{ background: 'var(--t4)' }}>
                        <Dumbbell className="w-4 h-4 text-[#5EE7C4]" />
                      </div>
                      <div className="member-lt">
                        <b>{w.title || 'Workout Session'}</b>
                        <span>
                          {(w.completedAt || w.scheduledDate || '').slice(0, 10)} · {w.memberFeedback || `${w.exerciseCount || 0} exercises`}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-4">
              <div className="member-sec">
                <h3>Session volume</h3>
                <span className="text-xs text-[var(--ink-2)]">
                  {volumeTimeline.length} {volumeTimeline.length === 1 ? 'session' : 'sessions'}
                </span>
              </div>

              <div className="member-card p-4 sm:p-5">
                {volumeTimeline.length === 0 ? (
                  <div className="h-36 flex items-center justify-center text-xs text-[var(--ink-3)] text-center px-4">
                    Volume bars populate automatically from completed sets with weights.
                  </div>
                ) : (
                  <div className="flex items-end gap-2 sm:gap-3 h-36 sm:h-44 pt-4">
                    {volumeTimeline.slice(-8).map((v, idx, arr) => {
                      const heightPct = Math.max(12, Math.round((v.volumeKg / maxVol) * 100))
                      const isLatest = idx === arr.length - 1
                      return (
                        <div
                          key={`${v.date}_${idx}`}
                          className="flex-1 flex flex-col items-center gap-2 justify-end h-full group"
                          title={`${v.date}: ${v.volumeKg.toLocaleString()} kg`}
                        >
                          <div
                            style={{ height: `${heightPct}%` }}
                            className={cn(
                              'w-full max-w-[26px] rounded-lg transition-all duration-300',
                              isLatest
                                ? 'bg-gradient-to-t from-[#1E40AF] via-[#3B82F6] to-[#38BDF8] shadow-[0_0_15px_rgba(59,130,246,0.6)]'
                                : 'bg-[rgba(255,255,255,0.08)]'
                            )}
                          />
                          <span className="text-[10px] font-mono text-[var(--ink-3)]">
                            {v.date.slice(5)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between mt-4 pt-3 border-t border-[var(--line)] text-xs">
                  <span className="text-[var(--ink-3)]">Latest logged volume</span>
                  <span className="font-bold text-white font-display text-sm sm:text-base">
                    {latestWeekVolume.toLocaleString()} kg
                  </span>
                </div>
              </div>

              <div className="member-card p-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[rgba(56,189,248,0.12)] border border-[rgba(56,189,248,0.25)] flex items-center justify-center text-[#38BDF8]">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-white">Training Data Export</p>
                    <p className="text-[11px] text-[var(--ink-3)]">Download complete workout &amp; body log</p>
                  </div>
                </div>
                <button
                  onClick={() => handleExportData('json')}
                  className="text-xs text-[#38BDF8] hover:underline font-medium cursor-pointer"
                >
                  Raw JSON
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {/* ─── SEGMENT 2: BODY COMPOSITION ─── */}
        {activeSegment === 'body' && (
          <motion.div
            key="body"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="grid grid-cols-1 md:grid-cols-2 gap-5"
          >
            <div className="space-y-4">
              <div className="member-sec">
                <h3>Body Composition</h3>
                <span className="text-xs text-[#38BDF8] font-mono">
                  {metricsSource.length} {metricsSource.length === 1 ? 'record' : 'records'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between">
                  <p className="text-xs text-[var(--ink-3)] font-ui font-medium">Body weight</p>
                  <div className="flex items-baseline gap-1 my-1.5">
                    <span className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-none">
                      {currentWeight}
                    </span>
                    <span className="text-xs text-[var(--ink-3)] font-ui font-medium">kg</span>
                  </div>
                  <p className="font-sans tabular-nums text-[9px] text-[var(--ok)] font-semibold tracking-wider">
                    {weightDelta !== null ? `${Number(weightDelta) > 0 ? '+' : ''}${weightDelta} KG CHANGE` : 'NO BASELINE YET'}
                  </p>
                </div>

                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between">
                  <p className="text-xs text-[var(--ink-3)] font-ui font-medium">Body fat</p>
                  <div className="flex items-baseline gap-1 my-1.5">
                    <span className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-none">
                      {currentBodyFat}
                    </span>
                    <span className="text-xs text-[var(--ink-3)] font-ui font-medium">%</span>
                  </div>
                  <p className="font-sans tabular-nums text-[9px] text-[var(--ok)] font-semibold tracking-wider">
                    {bodyFatDelta !== null ? `${Number(bodyFatDelta) > 0 ? '+' : ''}${bodyFatDelta}% CHANGE` : 'NOT LOGGED'}
                  </p>
                </div>

                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between col-span-2">
                  <p className="text-xs text-[var(--ink-3)] font-ui font-medium">Skeletal muscle mass</p>
                  <div className="flex items-baseline gap-1 my-1.5">
                    <span className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-none">
                      {currentMuscleMass}
                    </span>
                    <span className="text-xs text-[var(--ink-3)] font-ui font-medium">kg</span>
                  </div>
                  <p className="font-sans tabular-nums text-[9px] text-[#38BDF8] font-semibold tracking-wider">
                    {latestMetric ? `LOGGED ${latestMetric.recordedAt.slice(0, 10)}` : 'ADD A MEASUREMENT TO TRACK'}
                  </p>
                </div>
              </div>

              {/* Scan Log */}
              <div className="space-y-2 pt-2">
                {metricsSource.length === 0 ? (
                  <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--line)] text-center space-y-2">
                    <Scale className="w-7 h-7 text-[var(--ink-3)] mx-auto opacity-50" />
                    <p className="text-sm font-semibold text-white">No InBody or body metrics yet</p>
                    <p className="text-xs text-[var(--ink-3)]">
                      Tap Record to log your current weight, body fat, or muscle mass.
                    </p>
                  </div>
                ) : (
                  metricsSource.slice(0, 6).map((m) => (
                    <div key={m.id} className="member-lrow">
                      <div className="member-lic" style={{ background: 'var(--t2)' }}>
                        <Scale className="w-4 h-4 text-[#38BDF8]" />
                      </div>
                      <div className="member-lt">
                        <b>
                          {m.weightKg ?? '—'} kg
                          {m.bodyFatPct !== null && m.bodyFatPct !== undefined ? ` · ${m.bodyFatPct}% BF` : ''}
                        </b>
                        <span>
                          {m.recordedAt.slice(0, 10)} · {(m.measurements as any)?.source || 'Powai'}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="space-y-4">
              <div className="member-sec">
                <h3>Weight trend</h3>
                <span className="text-xs text-[var(--ink-2)]">{weightSamples.length} entries</span>
              </div>

              <div className="member-card p-4 sm:p-5">
                {weightSamples.length === 0 ? (
                  <div className="h-36 flex items-center justify-center text-xs text-[var(--ink-3)] text-center">
                    Log at least 1 weight entry to plot your progress trend.
                  </div>
                ) : (
                  <div className="flex items-end gap-2 sm:gap-3 h-36 sm:h-44 pt-4">
                    {weightSamples.map((m, idx) => {
                      const val = Number(m.weightKg || 0)
                      const heightPct = Math.max(20, Math.round((val / maxWeightSample) * 100))
                      const isLatest = idx === weightSamples.length - 1
                      return (
                        <div
                          key={m.id}
                          className="flex-1 flex flex-col items-center gap-2 justify-end h-full"
                          title={`${m.recordedAt.slice(0, 10)}: ${val} kg`}
                        >
                          <div
                            style={{ height: `${heightPct}%` }}
                            className={cn(
                              'w-full max-w-[26px] rounded-lg transition-all duration-300',
                              isLatest
                                ? 'bg-gradient-to-t from-[#1E40AF] via-[#3B82F6] to-[#38BDF8]'
                                : 'bg-[rgba(255,255,255,0.08)]'
                            )}
                          />
                          <span className="text-[10px] font-mono text-[var(--ink-3)]">
                            {m.recordedAt.slice(5, 10)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between mt-4 pt-3 border-t border-[var(--line)] text-xs">
                  <span className="text-[var(--ink-3)]">Latest weight</span>
                  <span className="font-bold text-white font-display text-sm sm:text-base">
                    {currentWeight} {currentWeight !== '—' ? 'kg' : ''}
                  </span>
                </div>
              </div>

              <div className="member-card p-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[rgba(56,189,248,0.12)] border border-[rgba(56,189,248,0.25)] flex items-center justify-center text-[#38BDF8]">
                    <Scale className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-white">Log new measurement</p>
                    <p className="text-[11px] text-[var(--ink-3)]">Update weight, body fat %, or muscle mass</p>
                  </div>
                </div>
                <button
                  onClick={() => setMetricModalOpen(true)}
                  className="px-4 py-2 rounded-full bg-[#3B82F6] text-white font-bold text-xs hover:brightness-110 active:scale-95 transition-all cursor-pointer"
                >
                  Record
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {/* ─── SEGMENT 3: ATTENDANCE ─── */}
        {activeSegment === 'attendance' && (
          <motion.div
            key="attendance"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="grid grid-cols-1 md:grid-cols-2 gap-5"
          >
            <div className="space-y-4">
              <div className="member-sec">
                <h3>Studio Consistency</h3>
                <span className="text-xs text-[#38BDF8] font-mono">Turnstile authenticated</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between">
                  <p className="text-xs text-[var(--ink-3)] font-ui font-medium">Active streak</p>
                  <div className="flex items-baseline gap-1 my-1.5">
                    <span className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-none">
                      {streakCount}
                    </span>
                    <span className="text-xs text-[var(--ink-3)] font-ui font-medium">days</span>
                  </div>
                  <p className="font-sans tabular-nums text-[9px] text-[#F59E0B] font-semibold tracking-wider flex items-center gap-1">
                    <Flame className="w-3 h-3 text-[#F59E0B]" />
                    {streakCount > 0 ? 'CURRENT STREAK' : 'CHECK IN TO START'}
                  </p>
                </div>

                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between">
                  <p className="text-xs text-[var(--ink-3)] font-ui font-medium">Total check-ins</p>
                  <div className="flex items-baseline gap-1 my-1.5">
                    <span className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight leading-none">
                      {visitCount}
                    </span>
                    <span className="text-xs text-[var(--ink-3)] font-ui font-medium">visits</span>
                  </div>
                  <p className="font-sans tabular-nums text-[9px] text-[var(--ok)] font-semibold tracking-wider">
                    {visitCount > 0 ? 'RECORDED CHECK-INS' : '0 VISITS YET'}
                  </p>
                </div>

                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-md)] p-4 flex flex-col justify-between col-span-2">
                  <p className="text-xs text-[var(--ink-3)] font-ui font-medium">Pass Status</p>
                  <div className="flex items-baseline gap-2 my-1.5">
                    <span className="font-display text-xl font-bold text-white tracking-tight leading-none capitalize">
                      {profile?.blacklisted ? 'Restricted' : profile?.status?.replace('_', ' ') || 'Active'}
                    </span>
                  </div>
                  <p className="font-sans tabular-nums text-[9px] text-[var(--ok)] font-semibold tracking-wider flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3 text-[var(--ok)]" /> DNA 360 POWAI ACCESS
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="member-sec">
                <h3>Last studio entry</h3>
                <span className="text-xs text-[var(--ink-3)]">Powai Flagship</span>
              </div>

              {visitCount === 0 && !profile?.lastVisitAt ? (
                <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--line)] text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-[var(--ink-3)] mx-auto opacity-50" />
                  <p className="text-sm font-semibold text-white">No check-in history yet</p>
                  <p className="text-xs text-[var(--ink-3)] max-w-xs mx-auto">
                    Scan your dynamic QR pass at the entrance to log your studio check-ins.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="member-lrow">
                    <div className="member-lic" style={{ background: 'var(--t2)' }}>
                      <CheckCircle2 className="w-4 h-4 text-[#38BDF8]" />
                    </div>
                    <div className="member-lt">
                      <b>Latest Authenticated Studio Visit</b>
                      <span>
                        {profile?.lastVisitAt
                          ? new Date(profile.lastVisitAt).toLocaleString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                              hour: 'numeric',
                              minute: '2-digit',
                            })
                          : `${visitCount} visits recorded`}{' '}
                        · Powai Turnstile
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Log Metric Modal */}
      <AnimatePresence>
        {metricModalOpen && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="w-full max-w-sm rounded-[24px] bg-[#05070E] border border-[rgba(255,255,255,0.1)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between pb-3 border-b border-[var(--line)]">
                <h3 className="font-display font-semibold text-white text-base">
                  Record Body Metric
                </h3>
                <button
                  onClick={() => setMetricModalOpen(false)}
                  className="p-1 text-[var(--muted)] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveMetric} className="space-y-4 pt-4">
                <div>
                  <label className="block text-xs text-[var(--ink-2)] mb-1 font-medium">
                    Body Weight (kg)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="e.g. 68.2"
                    value={weightInput}
                    onChange={(e) => setWeightInput(e.target.value)}
                    required
                    className="w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3.5 py-2.5 text-white font-ui text-sm outline-none focus:border-[#38BDF8]"
                  />
                </div>

                <div>
                  <label className="block text-xs text-[var(--ink-2)] mb-1 font-medium">
                    Body Fat Percentage (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="e.g. 16.8"
                    value={bodyFatInput}
                    onChange={(e) => setBodyFatInput(e.target.value)}
                    className="w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3.5 py-2.5 text-white font-ui text-sm outline-none focus:border-[#38BDF8]"
                  />
                </div>

                <div>
                  <label className="block text-xs text-[var(--ink-2)] mb-1 font-medium">
                    Skeletal Muscle Mass (kg)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder="e.g. 33.4"
                    value={muscleMassInput}
                    onChange={(e) => setMuscleMassInput(e.target.value)}
                    className="w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3.5 py-2.5 text-white font-ui text-sm outline-none focus:border-[#38BDF8]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSaving}
                  className="w-full py-3 rounded-full bg-gradient-to-r from-[#1E40AF] via-[#3B82F6] to-[#38BDF8] text-white font-bold text-xs shadow-lg hover:brightness-110 active:scale-95 transition-all cursor-pointer"
                >
                  {isSaving ? 'Saving...' : 'Save Metric'}
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
