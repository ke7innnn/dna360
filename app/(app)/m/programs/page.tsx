'use client'

import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import {
  ChevronLeft,
  Plus,
  Play,
  Clock,
  Dumbbell,
  Activity,
  ArrowUpRight,
  FastForward,
  BookOpen,
  X,
  Check,
  Sparkles,
} from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { SEEDED_EXERCISES } from '@/lib/training/exercises-seed'
import type { Program, MemberProgram } from '@/types/training'

export default function MemberProgramsPage() {
  const router = useRouter()
  const { user } = useAuth()
  const { profile } = useMemberPortalSync()

  const trainerName = profile?.assignedTrainer || 'Self-Coached'
  const trainerInitials =
    trainerName
      .split(' ')
      .filter(Boolean)
      .map((n) => n[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'SC'

  const [activeTab, setActiveTab] = useState<'my_routine' | 'gym_library'>('my_routine')
  const [gymPrograms, setGymPrograms] = useState<Program[]>([])
  const [activeProgram, setActiveProgram] = useState<MemberProgram | null>(null)
  const [selectedDayIdx, setSelectedDayIdx] = useState(0)
  const [loading, setLoading] = useState(true)
  const [cloningId, setCloningId] = useState<string | null>(null)

  // Shift Plan Modal
  const [shiftModalOpen, setShiftModalOpen] = useState(false)
  const [shiftDays, setShiftDays] = useState(7)
  const [isShifting, setIsShifting] = useState(false)

  const loadPrograms = useCallback(async () => {
    try {
      const [progRes, sessRes] = await Promise.all([
        fetch('/api/training/programs', { cache: 'no-store' }),
        fetch('/api/training/sessions', { cache: 'no-store' }),
      ])
      if (progRes.ok) {
        const data = await progRes.json()
        setGymPrograms(data.gymPrograms || [])
        if (data.memberPrograms?.[0]) {
          setActiveProgram(data.memberPrograms[0])
        } else if (profile?.activeProgram) {
          setActiveProgram(profile.activeProgram)
        }
      }
      if (sessRes.ok) {
        const sessData = await sessRes.json()
        if (sessData.activeProgram) {
          setActiveProgram(sessData.activeProgram)
        }
      }
    } catch {
      // Keep current state if offline
    } finally {
      setLoading(false)
    }
  }, [profile?.activeProgram])

  useEffect(() => {
    loadPrograms()
  }, [loadPrograms])

  useRealtimeSync({
    tables: ['MemberProgram', 'Program', 'WorkoutSession'],
    localEvents: ['dna360_memberportal_updated'],
    onSync: loadPrograms,
    enabled: Boolean(user?.id),
    channelKey: 'member_programs',
  })

  const handleCloneGymProgram = async (program: Program) => {
    if (cloningId) return
    setCloningId(program.id)
    try {
      const res = await fetch('/api/training/programs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'CLONE_GYM',
          programId: program.id,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || 'Could not start program')
        return
      }
      if (data.memberProgram) {
        setActiveProgram(data.memberProgram)
        setSelectedDayIdx(0)
        setActiveTab('my_routine')
        toast.success(`Started "${program.name}"`)
      }
      await loadPrograms()
    } catch {
      toast.error('Network error while activating program')
    } finally {
      setCloningId(null)
    }
  }

  const handleShiftPlan = async () => {
    if (!activeProgram?.id || isShifting) return
    setIsShifting(true)
    try {
      const res = await fetch(`/api/training/programs/${encodeURIComponent(activeProgram.id)}/shift`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: shiftDays }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || 'Failed to shift schedule')
        return
      }
      toast.success(`Schedule shifted forward by ${shiftDays} days`)
      setShiftModalOpen(false)
      await loadPrograms()
    } catch {
      toast.error('Network error shifting schedule')
    } finally {
      setIsShifting(false)
    }
  }

  const sourceProgram: Program | undefined = activeProgram?.snapshot as Program | undefined
  const programDays = sourceProgram?.days || []
  const safeDayIdx = Math.min(selectedDayIdx, Math.max(0, programDays.length - 1))
  const currentDay = programDays[safeDayIdx]

  const exercises = useMemo(() => {
    if (!currentDay?.exercises?.length) return []
    return currentDay.exercises.map((pe) => {
      const catalogEx = pe.exercise || SEEDED_EXERCISES.find((e) => e.id === pe.exerciseId)
      const name = catalogEx?.name || pe.exerciseId.replace(/^ex_/, '').replace(/_/g, ' ')
      const sets = pe.sets || 3
      const reps = pe.repsMax || pe.repsMin || 10
      const hasWeight = typeof pe.targetWeight === 'number' && pe.targetWeight > 0
      const hasRpe = typeof pe.rpe === 'number' && pe.rpe > 0
      return {
        id: pe.id || pe.exerciseId,
        exerciseId: pe.exerciseId,
        name,
        sets,
        reps,
        loadLabel: hasWeight ? `${pe.targetWeight}` : hasRpe ? `${pe.rpe}` : 'BW',
        unit: hasWeight ? ('kg' as const) : hasRpe ? ('rpe' as const) : ('bw' as const),
        isCable: catalogEx?.equipment === 'CABLE',
        targetWeightNum: hasWeight ? Number(pe.targetWeight) : 0,
      }
    })
  }, [currentDay])

  const estimatedMinutes = exercises.length > 0 ? Math.max(15, exercises.length * 8) : 0
  const prescribedVolumeKg = exercises.reduce(
    (sum, ex) => sum + ex.sets * ex.reps * ex.targetWeightNum,
    0
  )

  const startSessionHref = activeProgram?.id
    ? `/m/session?programId=${encodeURIComponent(activeProgram.id)}&dayIndex=${safeDayIdx}`
    : '/m/session'

  return (
    <div className="max-w-4xl mx-auto py-2 sm:py-6 px-3 sm:px-6 space-y-6 select-none pb-28 relative">
      {/* Ambient Glows */}
      <div
        className="pointer-events-none absolute top-12 right-4 w-72 h-72 rounded-full opacity-35 -z-10 blur-3xl"
        style={{
          background:
            'radial-gradient(circle, rgba(59,130,246,0.35) 0%, rgba(139,92,246,0.2) 50%, transparent 70%)',
        }}
      />

      {/* Top Header */}
      <div className="flex items-center justify-between pb-1">
        <button
          onClick={() => router.push('/m')}
          className="w-10 h-10 rounded-full bg-[#111726]/90 backdrop-blur-md border border-white/[0.10] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] flex items-center justify-center text-white hover:border-[#8B5CF6] transition-colors cursor-pointer"
          aria-label="Back to Member Home"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2">
          {activeProgram && (
            <button
              onClick={() => setShiftModalOpen(true)}
              className="px-3 py-1.5 rounded-full bg-[#111726]/90 border border-white/[0.10] text-white text-xs font-semibold hover:border-[#3B82F6] transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <FastForward className="w-3.5 h-3.5 text-[#38BDF8]" /> Shift Plan
            </button>
          )}
          <button
            onClick={() => router.push('/m/session')}
            className="px-3.5 py-1.5 rounded-full bg-[#111726]/90 backdrop-blur-md border border-white/[0.10] text-white text-xs font-semibold hover:border-[#3B82F6] transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Freestyle
          </button>
        </div>
      </div>

      {/* Mode Switch Tabs: My Routine / Gym Library */}
      <div className="flex bg-[var(--surface)] border border-[var(--line)] rounded-full p-1">
        <button
          type="button"
          onClick={() => setActiveTab('my_routine')}
          className={cn(
            'flex-1 py-2 rounded-full text-xs font-semibold transition-all cursor-pointer',
            activeTab === 'my_routine'
              ? 'bg-gradient-to-r from-[#2563EB] to-[#3B82F6] text-white shadow-md'
              : 'text-[var(--ink-3)] hover:text-white'
          )}
        >
          My Active Program
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('gym_library')}
          className={cn(
            'flex-1 py-2 rounded-full text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5',
            activeTab === 'gym_library'
              ? 'bg-gradient-to-r from-[#2563EB] to-[#3B82F6] text-white shadow-md'
              : 'text-[var(--ink-3)] hover:text-white'
          )}
        >
          <BookOpen className="w-3.5 h-3.5" /> Gym Library ({gymPrograms.length})
        </button>
      </div>

      {activeTab === 'gym_library' ? (
        <div className="space-y-3">
          {gymPrograms.length === 0 ? (
            <div className="p-8 rounded-[22px] bg-[#0E131F]/90 border border-white/[0.08] text-center text-xs text-[var(--ink-3)]">
              No gym templates available yet.
            </div>
          ) : (
            gymPrograms.map((prog) => {
              const isCurrent = activeProgram?.sourceProgramId === prog.id
              return (
                <div
                  key={prog.id}
                  className="p-4 sm:p-5 rounded-[22px] bg-[#0E131F]/90 border border-white/[0.09] space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-ui text-base font-bold text-white">{prog.name}</h3>
                        {isCurrent && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold text-emerald-400">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--ink-3)] mt-1">
                        {prog.goal.replace('_', ' ')} · {prog.weeks} weeks · {prog.daysPerWeek} days/week
                      </p>
                      {prog.notes && (
                        <p className="text-xs text-[var(--ink-2)] mt-1.5">{prog.notes}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={cloningId === prog.id}
                      onClick={() => handleCloneGymProgram(prog)}
                      className="px-3.5 py-2 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                    >
                      {isCurrent ? <Check className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
                      {cloningId === prog.id ? 'Activating...' : isCurrent ? 'Restart' : 'Start Plan'}
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      ) : loading ? (
        <div className="p-8 rounded-[24px] bg-[#0E131F]/90 border border-white/[0.08] text-center text-xs text-[var(--ink-3)] animate-pulse">
          Loading your training program...
        </div>
      ) : !sourceProgram ? (
        <div className="p-8 rounded-[24px] bg-[#0E131F]/90 border border-white/[0.08] text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#3B82F6]/15 border border-[#3B82F6]/30 mx-auto flex items-center justify-center text-[#60A5FA]">
            <Dumbbell className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="font-serif text-2xl text-white">No Active Routine Yet</h2>
            <p className="text-xs text-[var(--ink-3)] max-w-sm mx-auto leading-relaxed">
              Pick a curated plan from the DNA 360 Gym Library, ask your trainer to assign one, or start a live Freestyle session now.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setActiveTab('gym_library')}
              className="px-5 py-2.5 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold cursor-pointer"
            >
              Browse Gym Library
            </button>
            <button
              type="button"
              onClick={() => router.push('/m/session')}
              className="px-5 py-2.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white text-xs font-bold cursor-pointer"
            >
              Start Freestyle Workout
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Routine Title & Subtitle */}
          <div>
            <h1 className="font-serif text-3xl sm:text-4xl text-white font-normal tracking-tight">
              {currentDay?.label || sourceProgram.name}
            </h1>
            <p className="font-ui text-xs sm:text-[13px] text-[var(--ink-2)] mt-1">
              {sourceProgram.name}
              {sourceProgram.notes ? ` · ${sourceProgram.notes}` : ''}
            </p>
          </div>

          {/* Day Selector */}
          {programDays.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
              {programDays.map((d, idx) => (
                <button
                  key={d.id || idx}
                  type="button"
                  onClick={() => setSelectedDayIdx(idx)}
                  className={cn(
                    'px-3.5 py-2 rounded-xl text-xs font-semibold border shrink-0 transition-all cursor-pointer',
                    safeDayIdx === idx
                      ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                      : 'bg-white/[0.03] border-white/[0.08] text-[var(--ink-3)] hover:text-white'
                  )}
                >
                  Day {idx + 1}: {d.label}
                </button>
              ))}
            </div>
          )}

          {/* Coach / Program Telemetry Card */}
          <div className="p-5 rounded-[24px] bg-[#0E131F]/90 border border-white/[0.09] shadow-[0_12px_32px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl space-y-4">
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-full bg-gradient-to-tr from-[#1D4ED8] to-[#3B82F6] border border-[#60A5FA]/60 flex items-center justify-center text-white font-ui text-xs font-bold">
                {trainerInitials}
              </div>
              <div>
                <h3 className="font-ui text-sm font-bold text-white">{trainerName}</h3>
                <p className="font-ui text-xs text-[var(--ink-3)]">
                  {activeProgram?.coachingMode === 'TRAINER_LED'
                    ? 'Trainer-Led Prescription · DNA 360'
                    : 'Self-Coached Plan · DNA 360'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-white/[0.06] text-xs">
              <div className="px-3 py-2 rounded-2xl bg-white/[0.03] border border-white/[0.08] space-y-0.5">
                <span className="text-[10px] font-ui text-[var(--ink-3)] flex items-center gap-1 font-medium uppercase tracking-wider">
                  <Clock className="w-3 h-3 text-[#60A5FA]" /> Est. Time
                </span>
                <div className="flex items-baseline gap-1 font-sans">
                  <span className="font-bold text-white text-sm tabular-nums">{estimatedMinutes}</span>
                  <span className="text-[11px] text-[var(--ink-3)] font-medium">mins</span>
                </div>
              </div>

              <div className="px-3 py-2 rounded-2xl bg-white/[0.03] border border-white/[0.08] space-y-0.5">
                <span className="text-[10px] font-ui text-[var(--ink-3)] flex items-center gap-1 font-medium uppercase tracking-wider">
                  <Dumbbell className="w-3 h-3 text-[#60A5FA]" /> Target Vol
                </span>
                <div className="flex items-baseline gap-1 font-sans">
                  <span className="font-bold text-white text-sm tabular-nums">
                    {prescribedVolumeKg > 0 ? prescribedVolumeKg.toLocaleString() : `${exercises.length}`}
                  </span>
                  <span className="text-[11px] text-[var(--ink-3)] font-medium">
                    {prescribedVolumeKg > 0 ? 'kg' : 'moves'}
                  </span>
                </div>
              </div>

              <div className="px-3 py-2 rounded-2xl bg-white/[0.03] border border-white/[0.08] space-y-0.5">
                <span className="text-[10px] font-ui text-[var(--ink-3)] flex items-center gap-1 font-medium uppercase tracking-wider">
                  <Activity className="w-3 h-3 text-[#60A5FA]" /> Focus
                </span>
                <span className="font-ui font-bold text-white text-xs block truncate pt-0.5 capitalize">
                  {sourceProgram.goal.toLowerCase().replace('_', ' ')}
                </span>
              </div>
            </div>
          </div>

          {/* Exercise List */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="font-ui text-sm font-bold text-white tracking-tight">Exercises</h3>
                <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[11px] font-bold font-sans tabular-nums bg-white/[0.07] text-white/90 border border-white/10">
                  {exercises.length}
                </span>
              </div>
            </div>

            <div className="space-y-2.5">
              {exercises.map((ex, idx) => {
                const Icon = ex.isCable ? Activity : Dumbbell
                return (
                  <div
                    key={ex.id || idx}
                    onClick={() => router.push(startSessionHref)}
                    className="p-3.5 sm:p-4 rounded-[22px] bg-[#0E131F]/90 backdrop-blur-xl border border-white/[0.08] hover:border-[#3B82F6]/50 transition-all duration-200 flex items-center justify-between gap-3 group min-w-0 cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0 flex-1">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[rgba(59,130,246,0.18)] to-[rgba(139,92,246,0.10)] border border-[rgba(59,130,246,0.30)] flex items-center justify-center text-[#60A5FA] shrink-0">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <h4 className="font-ui text-sm font-bold text-white truncate">{ex.name}</h4>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-sans tabular-nums bg-white/[0.05] border border-white/[0.12] text-white/90">
                            <span className="font-bold text-white text-[12px]">{ex.sets}</span>
                            <span className="text-[10px] text-[var(--ink-3)] font-semibold uppercase tracking-wider">
                              sets
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-sans tabular-nums bg-white/[0.05] border border-white/[0.12] text-white/90">
                            <span className="font-bold text-white text-[12px]">{ex.reps}</span>
                            <span className="text-[10px] text-[var(--ink-3)] font-semibold uppercase tracking-wider">
                              reps
                            </span>
                          </span>
                          {ex.unit === 'kg' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-sans tabular-nums bg-[rgba(59,130,246,0.14)] border border-[rgba(59,130,246,0.32)] text-[#93C5FD]">
                              <span className="font-bold text-[#DBEAFE] text-[12px]">{ex.loadLabel}</span>
                              <span className="text-[10px] font-bold uppercase">kg</span>
                            </span>
                          ) : ex.unit === 'rpe' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-sans tabular-nums bg-[rgba(168,85,247,0.14)] border border-[rgba(168,85,247,0.32)] text-[#D8B4FE]">
                              <span className="text-[10px] font-bold uppercase">RPE</span>
                              <span className="font-bold text-[#F3E8FF] text-[12px]">{ex.loadLabel}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-sans bg-white/[0.06] border border-white/[0.12] text-white/80">
                              Bodyweight
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <ArrowUpRight className="w-4 h-4 text-[var(--ink-3)] group-hover:text-white shrink-0" />
                  </div>
                )
              })}
            </div>
          </div>

          {/* Start Workout CTA */}
          <div className="pt-2">
            <button
              onClick={() => router.push(startSessionHref)}
              className="w-full py-4 rounded-full bg-gradient-to-r from-[#2563EB] to-[#3B82F6] hover:from-[#1D4ED8] hover:to-[#2563EB] text-white font-bold font-ui text-sm shadow-[0_0_24px_rgba(37,99,235,0.45)] active:scale-[0.99] transition-all cursor-pointer flex items-center justify-center gap-2"
            >
              <Play className="w-4 h-4 fill-current text-white" />
              Start {currentDay?.label || 'Workout'}
            </button>
          </div>
        </>
      )}

      {/* Shift Schedule Modal */}
      {shiftModalOpen && (
        <div
          onClick={() => setShiftModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-3xl bg-[#0D1220] border border-white/[0.12] p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <h3 className="text-sm font-bold text-white">Shift Program Schedule</h3>
              <button
                type="button"
                onClick={() => setShiftModalOpen(false)}
                className="p-1 text-white/60 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--ink-2)]">
              Missed a few days? Shift your remaining schedule forward without losing workout history.
            </p>
            <div className="grid grid-cols-3 gap-2">
              {[3, 7, 14].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setShiftDays(d)}
                  className={cn(
                    'py-2 rounded-xl text-xs font-bold border cursor-pointer',
                    shiftDays === d
                      ? 'bg-[#2563EB] text-white border-[#60A5FA]'
                      : 'bg-white/[0.04] text-white/70 border-white/10'
                  )}
                >
                  +{d} days
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={isShifting}
              onClick={handleShiftPlan}
              className="w-full py-3 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isShifting ? 'Updating Schedule...' : `Shift Forward +${shiftDays} Days`}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
