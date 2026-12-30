'use client'

import React, { useState, useEffect, useMemo, useRef, Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  X,
  Plus,
  Minus,
  Check,
  Dumbbell,
  Trophy,
  ArrowRightLeft,
  Clock,
  ChevronRight,
  ChevronLeft,
  Calculator,
  Play,
  CheckCircle2,
  AlertCircle,
  Info,
  Trash2,
  Award,
  Search,
} from 'lucide-react'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'
import { useAuth } from '@/context/AuthContext'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { SEEDED_EXERCISES } from '@/lib/training/exercises-seed'
import type { Exercise, Program } from '@/types/training'

type SetType = 'NORMAL' | 'WARMUP' | 'DROP' | 'FAILURE'

interface WorkoutSet {
  id: string
  clientLogId: string
  setNum: number
  type: SetType
  kg: string
  reps: string
  isDone: boolean
  lastKg: string
  lastReps: string
}

interface PlannedExercise {
  id: string
  sessionExerciseId?: string
  exerciseId: string
  name: string
  primaryMuscle: string
  equipment: string
  targetSets: number
  targetReps: string
  suggestedRestSec: number
  personalRecord: string
  notes: string
  sets: WorkoutSet[]
}

function ActiveWorkoutSessionContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user } = useAuth()
  const { profile } = useMemberPortalSync()

  const dayIndexParam = Number(searchParams.get('dayIndex') || '0') || 0

  const [sessionId, setSessionId] = useState<string | null>(null)
  const [sessionTitle, setSessionTitle] = useState<string>('Training Session')
  const [exercises, setExercises] = useState<PlannedExercise[]>([])
  const [catalog, setCatalog] = useState<Exercise[]>([])
  const [prMap, setPrMap] = useState<Record<string, number>>({})
  const [loadingSession, setLoadingSession] = useState(true)
  const [isSavingWorkout, setIsSavingWorkout] = useState(false)

  const [currentExerciseIdx, setCurrentExerciseIdx] = useState(0)
  const activeExercise = exercises[currentExerciseIdx] || exercises[0] || null

  // Stopwatch & Rest timer (useRef prevents recreating interval every second)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [isSessionPaused, setIsSessionPaused] = useState(false)
  const [restRemaining, setRestRemaining] = useState(0)
  const [restTotal, setRestTotal] = useState(90)
  const [isRestActive, setIsRestActive] = useState(false)
  const activeExerciseNameRef = useRef('Next Set')
  activeExerciseNameRef.current = activeExercise?.name || 'Next Set'

  // Modals
  const [plateModalOpen, setPlateModalOpen] = useState(false)
  const [swapModalOpen, setSwapModalOpen] = useState(false)
  const [addExerciseModalOpen, setAddExerciseModalOpen] = useState(false)
  const [exerciseSearch, setExerciseSearch] = useState('')
  const [notesModalOpen, setNotesModalOpen] = useState(false)
  const [finishModalOpen, setFinishModalOpen] = useState(false)

  const [barWeight, setBarWeight] = useState<number>(20)
  const [customPlateWeight, setCustomPlateWeight] = useState<string>('40')

  const haptic = (pattern: number | number[] = 15) => {
    if (typeof window !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(pattern)
      } catch {}
    }
  }

  // Hydrate live exercises, PRs, and active/program workout session
  useEffect(() => {
    if (!user?.id) return
    let cancelled = false

    const init = async () => {
      try {
        const [exRes, sessRes, progRes] = await Promise.all([
          fetch('/api/training/exercises', { cache: 'no-store' }),
          fetch('/api/training/sessions', { cache: 'no-store' }),
          fetch('/api/training/progress', { cache: 'no-store' }),
        ])

        const exData = exRes.ok ? await exRes.json() : { exercises: [] }
        const sessData = sessRes.ok ? await sessRes.json() : {}
        const progData = progRes.ok ? await progRes.json() : { prBoard: [] }

        if (cancelled) return

        const allEx: Exercise[] = exData.exercises || []
        setCatalog(allEx)

        const prs: Record<string, number> = {}
        for (const pr of progData.prBoard || []) {
          prs[pr.exerciseId] = pr.value
        }
        setPrMap(prs)

        // 1. Resume existing IN_PROGRESS session if one has exercises
        if (sessData.activeSession?.exercises?.length) {
          const s = sessData.activeSession
          setSessionId(s.id)
          setSessionTitle(s.title || 'Active Workout')
          setExercises(
            s.exercises.map((sex: any, idx: number) => {
              const catEx = sex.exercise || allEx.find((e) => e.id === sex.exerciseId) || SEEDED_EXERCISES.find((e) => e.id === sex.exerciseId)
              const targetSets = sex.prescribed?.sets || Math.max(3, sex.setLogs?.length || 3)
              const lastPerfText: string = sex.lastPerformance || ''
              const lastMatch = lastPerfText.match(/([\d.]+)\s*kg\s*×\s*(\d+)/i)
              const lastKg = lastMatch?.[1] || (sex.prescribed?.targetWeight ? String(sex.prescribed.targetWeight) : '')
              const lastReps = lastMatch?.[2] || String(sex.prescribed?.repsMin || 10)
              const setList: WorkoutSet[] = []
              for (let n = 1; n <= targetSets; n++) {
                const logged = (sex.setLogs || []).find((l: any) => l.setIndex === n)
                setList.push({
                  id: `${sex.id}_set_${n}`,
                  clientLogId: logged?.clientLogId || `${s.id}_${sex.id}_set_${n}`,
                  setNum: n,
                  type: logged?.isWarmup ? 'WARMUP' : 'NORMAL',
                  kg: logged?.weightKg !== undefined && logged?.weightKg !== null ? String(logged.weightKg) : lastKg || '20',
                  reps: logged?.reps !== undefined && logged?.reps !== null ? String(logged.reps) : lastReps || '10',
                  isDone: Boolean(logged),
                  lastKg: lastKg || '—',
                  lastReps: lastReps || '—',
                })
              }
              return {
                id: sex.id || `ex_${idx}`,
                sessionExerciseId: sex.id,
                exerciseId: sex.exerciseId,
                name: catEx?.name || sex.exerciseId,
                primaryMuscle: String(catEx?.primaryMuscle || 'FULL_BODY').replace('_', ' '),
                equipment: String(catEx?.equipment || 'GYM').replace('_', ' '),
                targetSets,
                targetReps: sex.prescribed?.repsMax
                  ? `${sex.prescribed.repsMin || 8}–${sex.prescribed.repsMax}`
                  : String(sex.prescribed?.repsMin || 10),
                suggestedRestSec: sex.prescribed?.restSeconds || 90,
                personalRecord: prs[sex.exerciseId] ? `${prs[sex.exerciseId]} kg` : 'No PR yet',
                notes: catEx?.instructions || sex.prescribed?.coachNote || 'Control tempo and full range of motion.',
                sets: setList,
              }
            })
          )
          setLoadingSession(false)
          return
        }

        // 2. Otherwise start from active MemberProgram day if available
        const activeProgram = sessData.activeProgram
        const programSnap = activeProgram?.snapshot as Program | undefined
        const targetDay = programSnap?.days?.[dayIndexParam] || programSnap?.days?.[0]

        if (targetDay?.exercises?.length) {
          const title = `${targetDay.label || programSnap?.name || 'Workout'}`
          setSessionTitle(title)
          const createRes = await fetch('/api/training/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title,
              memberProgramId: activeProgram.id,
              dayIndex: dayIndexParam,
              exercises: targetDay.exercises.map((pe) => ({
                exerciseId: pe.exerciseId,
                sets: pe.sets || 3,
                repsMin: pe.repsMin ?? 8,
                repsMax: pe.repsMax ?? 12,
                targetWeight: pe.targetWeight ?? null,
                restSeconds: pe.restSeconds ?? 90,
                rpe: pe.rpe ?? null,
                coachNote: pe.coachNote ?? null,
              })),
            }),
          })
          if (createRes.ok) {
            const createdData = await createRes.json()
            const s = createdData.session
            if (s && !cancelled) {
              setSessionId(s.id)
              setExercises(
                (s.exercises || []).map((sex: any, idx: number) => {
                  const catEx = sex.exercise || allEx.find((e) => e.id === sex.exerciseId) || SEEDED_EXERCISES.find((e) => e.id === sex.exerciseId)
                  const count = sex.prescribed?.sets || 3
                  const defWeight = sex.prescribed?.targetWeight ? String(sex.prescribed.targetWeight) : ''
                  const defReps = String(sex.prescribed?.repsMin || 10)
                  const sets: WorkoutSet[] = Array.from({ length: count }).map((_, sIdx) => ({
                    id: `${sex.id}_set_${sIdx + 1}`,
                    clientLogId: `${s.id}_${sex.id}_set_${sIdx + 1}`,
                    setNum: sIdx + 1,
                    type: 'NORMAL',
                    kg: defWeight || '20',
                    reps: defReps,
                    isDone: false,
                    lastKg: defWeight || '—',
                    lastReps: defReps,
                  }))
                  return {
                    id: sex.id || `ex_${idx}`,
                    sessionExerciseId: sex.id,
                    exerciseId: sex.exerciseId,
                    name: catEx?.name || sex.exerciseId,
                    primaryMuscle: String(catEx?.primaryMuscle || 'FULL_BODY').replace('_', ' '),
                    equipment: String(catEx?.equipment || 'GYM').replace('_', ' '),
                    targetSets: count,
                    targetReps: sex.prescribed?.repsMax
                      ? `${sex.prescribed.repsMin || 8}–${sex.prescribed.repsMax}`
                      : defReps,
                    suggestedRestSec: sex.prescribed?.restSeconds || 90,
                    personalRecord: prs[sex.exerciseId] ? `${prs[sex.exerciseId]} kg` : 'No PR yet',
                    notes: catEx?.instructions || sex.prescribed?.coachNote || 'Control tempo and clean posture.',
                    sets,
                  }
                })
              )
            }
          }
          setLoadingSession(false)
          return
        }

        // 3. No active program: start clean Freestyle session & open Exercise Picker
        setSessionTitle('Freestyle Workout')
        const freeRes = await fetch('/api/training/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Freestyle Workout' }),
        })
        if (freeRes.ok && !cancelled) {
          const freeData = await freeRes.json()
          setSessionId(freeData.session?.id || null)
        }
        setAddExerciseModalOpen(true)
      } catch {
        // offline resilience
      } finally {
        if (!cancelled) setLoadingSession(false)
      }
    }

    init()
    return () => {
      cancelled = true
    }
  }, [user?.id, dayIndexParam])

  // Stopwatch timer
  useEffect(() => {
    if (isSessionPaused) return
    const timer = setInterval(() => setElapsedSeconds((prev) => prev + 1), 1000)
    return () => clearInterval(timer)
  }, [isSessionPaused])

  // Stable Rest Countdown Ticker (never restarts every second)
  useEffect(() => {
    if (!isRestActive) return
    const timer = setInterval(() => {
      setRestRemaining((prev) => {
        if (prev <= 1) {
          setIsRestActive(false)
          haptic([40, 80, 40])
          toast.success('Rest interval complete! Ready for next set.', {
            description: `${activeExerciseNameRef.current} · Next Set`,
          })
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [isRestActive])

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }

  const totalSetsAcrossWorkout = useMemo(
    () => exercises.reduce((sum, ex) => sum + ex.sets.length, 0),
    [exercises]
  )

  const completedSetsAcrossWorkout = useMemo(
    () => exercises.reduce((sum, ex) => sum + ex.sets.filter((s) => s.isDone).length, 0),
    [exercises]
  )

  const totalVolumeAcrossWorkout = useMemo(() => {
    return exercises.reduce((sum, ex) => {
      return (
        sum +
        ex.sets
          .filter((s) => s.isDone)
          .reduce((sSum, s) => sSum + (parseFloat(s.kg) || 0) * (parseInt(s.reps, 10) || 0), 0)
      )
    }, 0)
  }, [exercises])

  const persistSetToServer = async (ex: PlannedExercise, set: WorkoutSet) => {
    if (!sessionId || !ex.sessionExerciseId) return
    try {
      await fetch(`/api/training/sessions/${encodeURIComponent(sessionId)}/sets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionExerciseId: ex.sessionExerciseId,
          clientLogId: set.clientLogId,
          setIndex: set.setNum,
          weightKg: parseFloat(set.kg) || 0,
          reps: parseInt(set.reps, 10) || 0,
          isWarmup: set.type === 'WARMUP',
        }),
      })
    } catch {
      // Final finish payload also carries all sets as backup
    }
  }

  const handleToggleSet = (setId: string) => {
    if (!activeExercise) return
    haptic(20)
    setExercises((prev) =>
      prev.map((ex, exIdx) => {
        if (exIdx !== currentExerciseIdx) return ex
        const updatedSets = ex.sets.map((s) => {
          if (s.id !== setId) return s
          const willBeDone = !s.isDone
          const updated = { ...s, isDone: willBeDone }
          if (willBeDone) {
            const kgNum = parseFloat(s.kg) || 0
            const prevPr = prMap[ex.exerciseId] || 0
            if (prevPr > 0 && kgNum > prevPr) {
              toast.success(`New Personal Best on ${ex.name}!`, {
                description: `${s.kg} kg × ${s.reps} reps (previous best: ${prevPr} kg)`,
              })
            } else {
              toast.success(`Set ${s.setNum} logged: ${s.kg} kg × ${s.reps} reps`)
            }
            setRestTotal(ex.suggestedRestSec || 90)
            setRestRemaining(ex.suggestedRestSec || 90)
            setIsRestActive(true)
            persistSetToServer(ex, updated)
          } else if (sessionId && s.clientLogId) {
            fetch(
              `/api/training/sessions/${encodeURIComponent(sessionId)}/sets?clientLogId=${encodeURIComponent(s.clientLogId)}`,
              { method: 'DELETE' }
            ).catch(() => {})
          }
          return updated
        })
        return { ...ex, sets: updatedSets }
      })
    )
  }

  const handleUpdateSetValue = (setId: string, field: 'kg' | 'reps', value: string) => {
    setExercises((prev) =>
      prev.map((ex, exIdx) => {
        if (exIdx !== currentExerciseIdx) return ex
        return {
          ...ex,
          sets: ex.sets.map((s) => (s.id === setId ? { ...s, [field]: value } : s)),
        }
      })
    )
  }

  const handleNudgeSet = (setId: string, field: 'kg' | 'reps', delta: number) => {
    haptic(10)
    setExercises((prev) =>
      prev.map((ex, exIdx) => {
        if (exIdx !== currentExerciseIdx) return ex
        return {
          ...ex,
          sets: ex.sets.map((s) => {
            if (s.id !== setId) return s
            if (field === 'kg') {
              const current = parseFloat(s.kg) || 0
              const nextVal = Math.max(0, current + delta)
              return { ...s, kg: String(nextVal % 1 === 0 ? nextVal : nextVal.toFixed(1)) }
            }
            const current = parseInt(s.reps, 10) || 0
            const nextVal = Math.max(1, current + delta)
            return { ...s, reps: String(nextVal) }
          }),
        }
      })
    )
  }

  const handleCycleSetType = (setId: string) => {
    haptic(10)
    const types: SetType[] = ['NORMAL', 'WARMUP', 'DROP', 'FAILURE']
    setExercises((prev) =>
      prev.map((ex, exIdx) => {
        if (exIdx !== currentExerciseIdx) return ex
        return {
          ...ex,
          sets: ex.sets.map((s) => {
            if (s.id !== setId) return s
            return { ...s, type: types[(types.indexOf(s.type) + 1) % types.length] }
          }),
        }
      })
    )
  }

  const handleAddSet = () => {
    if (!activeExercise) return
    haptic(15)
    setExercises((prev) =>
      prev.map((ex, exIdx) => {
        if (exIdx !== currentExerciseIdx) return ex
        const nextNum = ex.sets.length + 1
        const prevSet = ex.sets[ex.sets.length - 1]
        const newSet: WorkoutSet = {
          id: `s_${Date.now()}_${nextNum}`,
          clientLogId: `${sessionId || 'sess'}_${ex.sessionExerciseId || ex.id}_set_${nextNum}_${Date.now()}`,
          setNum: nextNum,
          type: 'NORMAL',
          kg: prevSet ? prevSet.kg : '20',
          reps: prevSet ? prevSet.reps : '10',
          isDone: false,
          lastKg: prevSet && prevSet.lastKg !== '—' ? prevSet.lastKg : prevSet?.kg || '—',
          lastReps: prevSet && prevSet.lastReps !== '—' ? prevSet.lastReps : prevSet?.reps || '—',
        }
        return { ...ex, sets: [...ex.sets, newSet] }
      })
    )
  }

  const handleDeleteSet = (setId: string) => {
    if (!activeExercise) return
    haptic(15)
    setExercises((prev) =>
      prev.map((ex, exIdx) => {
        if (exIdx !== currentExerciseIdx) return ex
        if (ex.sets.length <= 1) {
          toast.error('Cannot remove the last set')
          return ex
        }
        const renumbered = ex.sets
          .filter((s) => s.id !== setId)
          .map((s, idx) => ({ ...s, setNum: idx + 1 }))
        return { ...ex, sets: renumbered }
      })
    )
  }

  const handleAddExerciseToWorkout = async (catalogEx: Exercise) => {
    let newSexId = `sex_${Date.now()}`
    if (sessionId) {
      try {
        const res = await fetch(`/api/training/sessions/${encodeURIComponent(sessionId)}/exercises`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            exerciseId: catalogEx.id,
            order: exercises.length + 1,
            source: 'MEMBER_ADDED',
          }),
        })
        if (res.ok) {
          const data = await res.json()
          if (data.sessionExercise?.id) newSexId = data.sessionExercise.id
        }
      } catch {}
    }

    const newPlanned: PlannedExercise = {
      id: newSexId,
      sessionExerciseId: newSexId,
      exerciseId: catalogEx.id,
      name: catalogEx.name,
      primaryMuscle: String(catalogEx.primaryMuscle).replace('_', ' '),
      equipment: String(catalogEx.equipment).replace('_', ' '),
      targetSets: 3,
      targetReps: '8–12',
      suggestedRestSec: 90,
      personalRecord: prMap[catalogEx.id] ? `${prMap[catalogEx.id]} kg` : 'No PR yet',
      notes: catalogEx.instructions || 'Maintain controlled tempo and steady breathing.',
      sets: [1, 2, 3].map((n) => ({
        id: `${newSexId}_set_${n}`,
        clientLogId: `${sessionId || 'sess'}_${newSexId}_set_${n}`,
        setNum: n,
        type: 'NORMAL' as const,
        kg: '20',
        reps: '10',
        isDone: false,
        lastKg: '—',
        lastReps: '—',
      })),
    }

    const nextIdx = exercises.length
    setExercises((prev) => [...prev, newPlanned])
    setCurrentExerciseIdx(nextIdx)
    setAddExerciseModalOpen(false)
    setExerciseSearch('')
    toast.success(`Added ${catalogEx.name}`)
  }

  const swapAlternatives = useMemo(() => {
    if (!activeExercise || catalog.length === 0) return []
    const curCat = catalog.find((e) => e.id === activeExercise.exerciseId)
    return catalog
      .filter((e) => e.id !== activeExercise.exerciseId && (!curCat || e.primaryMuscle === curCat.primaryMuscle))
      .slice(0, 8)
  }, [activeExercise, catalog])

  const filteredCatalog = useMemo(() => {
    const q = exerciseSearch.trim().toLowerCase()
    if (!q) return catalog.slice(0, 20)
    return catalog
      .filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.primaryMuscle.toLowerCase().includes(q) ||
          e.equipment.toLowerCase().includes(q)
      )
      .slice(0, 25)
  }, [catalog, exerciseSearch])

  const handleSwapExercise = async (target: Exercise) => {
    if (!activeExercise) return
    if (sessionId && activeExercise.sessionExerciseId) {
      fetch(`/api/training/sessions/${encodeURIComponent(sessionId)}/exercises`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SWAP',
          sessionExerciseId: activeExercise.sessionExerciseId,
          fromExerciseId: activeExercise.exerciseId,
          targetExerciseId: target.id,
        }),
      }).catch(() => {})
    }

    setExercises((prev) =>
      prev.map((ex, idx) =>
        idx === currentExerciseIdx
          ? {
              ...ex,
              exerciseId: target.id,
              name: target.name,
              primaryMuscle: String(target.primaryMuscle).replace('_', ' '),
              equipment: String(target.equipment).replace('_', ' '),
              notes: target.instructions || ex.notes,
              personalRecord: prMap[target.id] ? `${prMap[target.id]} kg` : 'No PR yet',
            }
          : ex
      )
    )
    setSwapModalOpen(false)
    toast.success(`Swapped to ${target.name}`)
  }

  // Plate Calculator (preserve 0 correctly)
  const parsedPlateTarget = parseFloat(customPlateWeight)
  const plateTargetNum = Number.isFinite(parsedPlateTarget) ? Math.max(0, parsedPlateTarget) : 0
  const platePerSideWeight = Math.max(0, (plateTargetNum - barWeight) / 2)

  const calculatePlateStack = (weightNeeded: number) => {
    const availablePlates = [
      { weight: 25, color: 'bg-[#DC2626]', text: '25kg', ring: 'border-[#EF4444]' },
      { weight: 20, color: 'bg-[#2563EB]', text: '20kg', ring: 'border-[#3B82F6]' },
      { weight: 15, color: 'bg-[#D97706]', text: '15kg', ring: 'border-[#F59E0B]' },
      { weight: 10, color: 'bg-[#059669]', text: '10kg', ring: 'border-[#10B981]' },
      { weight: 5, color: 'bg-white/30', text: '5kg', ring: 'border-white/40' },
      { weight: 2.5, color: 'bg-[#4B5563]', text: '2.5kg', ring: 'border-[#6B7280]' },
      { weight: 1.25, color: 'bg-[#9CA3AF]/40', text: '1.25kg', ring: 'border-[#D1D5DB]' },
    ]
    let rem = weightNeeded
    const result: typeof availablePlates = []
    for (const p of availablePlates) {
      while (rem >= p.weight - 0.001) {
        result.push(p)
        rem -= p.weight
      }
    }
    return { plates: result }
  }
  const { plates: plateStack } = useMemo(
    () => calculatePlateStack(platePerSideWeight),
    [platePerSideWeight]
  )

  const handleDiscardSession = async () => {
    if (!sessionId) {
      router.push('/m/programs')
      return
    }
    try {
      await fetch(`/api/training/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      })
      toast.success('Workout session discarded')
    } catch {
      // navigate away regardless
    } finally {
      router.push('/m/programs')
    }
  }

  const handleFinishWorkoutConfirmed = async () => {
    if (isSavingWorkout) return
    if (completedSetsAcrossWorkout === 0) {
      toast.error('Complete at least 1 set before saving your workout.')
      return
    }
    setIsSavingWorkout(true)
    haptic([30, 60, 90])

    try {
      let saveRes: Response
      if (sessionId) {
        saveRes = await fetch(`/api/training/sessions/${encodeURIComponent(sessionId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: sessionTitle,
            perceivedEffort: 8,
            memberFeedback: `Volume: ${Math.round(totalVolumeAcrossWorkout)} kg · ${completedSetsAcrossWorkout} sets`,
            exercises,
          }),
        })
      } else {
        saveRes = await fetch('/api/member/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'COMPLETE_WORKOUT',
            title: sessionTitle,
            durationSeconds: elapsedSeconds,
            totalVolumeKg: Math.round(totalVolumeAcrossWorkout),
          }),
        })
      }
      if (!saveRes.ok) {
        const errData = await saveRes.json().catch(() => ({}))
        toast.error(errData?.error || `Could not save workout (HTTP ${saveRes.status}).`)
        return
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('dna360_memberportal_updated'))
      }

      toast.success('Workout Logged & Synchronized!', {
        description: `Volume: ${Math.round(totalVolumeAcrossWorkout).toLocaleString()} kg · ${completedSetsAcrossWorkout} sets saved`,
      })
      setFinishModalOpen(false)
      router.push('/m/progress')
    } catch {
      toast.error('Could not save workout. Please try again.')
    } finally {
      setIsSavingWorkout(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#07090E] text-[#F3F6FC] font-sans flex flex-col justify-between selection:bg-[#3B82F6]/30">
      {/* Top Sticky Bar */}
      <header className="sticky top-0 z-40 bg-[#07090E]/95 backdrop-blur-2xl border-b border-white/[0.07] px-3.5 pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-2.5 shadow-[0_4px_24px_rgba(0,0,0,0.6)]">
        <div className="max-w-md mx-auto">
          <div className="flex items-center justify-between gap-2">
            <Link
              href="/m/programs"
              className="w-9 h-9 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] flex items-center justify-center text-white/75 shrink-0"
              aria-label="Back to workouts"
            >
              <X className="w-4 h-4" />
            </Link>

            <div className="flex-1 text-center min-w-0 px-2">
              <div className="flex items-center justify-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#10B981] animate-pulse" />
                <h1 className="text-sm font-bold text-white truncate tracking-tight">
                  {sessionTitle}
                </h1>
              </div>
              <p className="text-[10px] text-white/50 tracking-wider uppercase truncate">
                Powai Studio · {profile?.assignedTrainer || 'Self-Coached'}
              </p>
            </div>

            <button
              type="button"
              onClick={handleDiscardSession}
              className="w-9 h-9 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 flex items-center justify-center text-red-400 shrink-0 cursor-pointer"
              aria-label="Discard workout session"
              title="Discard workout session"
            >
              <Trash2 className="w-4 h-4" />
            </button>

            <button
              onClick={() => setIsSessionPaused(!isSessionPaused)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#3B82F6]/10 border border-[#3B82F6]/30 shrink-0 cursor-pointer"
            >
              {isSessionPaused ? (
                <Play className="w-3 h-3 text-[#38BDF8] fill-[#38BDF8]" />
              ) : (
                <Clock className="w-3 h-3 text-[#38BDF8]" />
              )}
              <span className="text-xs font-semibold text-[#38BDF8] tabular-nums">
                {formatTime(elapsedSeconds)}
              </span>
            </button>
          </div>

          {/* Exercise Tabs + Add Move */}
          <div className="mt-2.5 pt-2 border-t border-white/[0.05] flex items-center justify-between gap-1">
            <button
              onClick={() => setCurrentExerciseIdx((prev) => Math.max(0, prev - 1))}
              disabled={currentExerciseIdx === 0 || exercises.length === 0}
              className="w-7 h-7 rounded-lg bg-white/[0.04] disabled:opacity-30 flex items-center justify-center text-white/70"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="flex-1 flex items-center gap-1 px-1 overflow-x-auto no-scrollbar">
              {exercises.map((ex, idx) => {
                const isAllDone = ex.sets.length > 0 && ex.sets.every((s) => s.isDone)
                const isCurrent = idx === currentExerciseIdx
                return (
                  <button
                    key={ex.id}
                    onClick={() => setCurrentExerciseIdx(idx)}
                    className={cn(
                      'min-w-[50px] py-1 px-2 rounded-lg text-center transition-all border text-[10px] font-semibold truncate cursor-pointer',
                      isCurrent
                        ? 'bg-[#3B82F6] text-white border-[#60A5FA]'
                        : isAllDone
                          ? 'bg-[#10B981]/15 text-[#34D399] border-[#10B981]/30'
                          : 'bg-white/[0.03] text-white/50 border-white/[0.06]'
                    )}
                  >
                    Ex {idx + 1}
                    {isAllDone && <Check className="w-2.5 h-2.5 inline-block ml-0.5" />}
                  </button>
                )
              })}
              <button
                onClick={() => setAddExerciseModalOpen(true)}
                className="py-1 px-2 rounded-lg border border-dashed border-[#3B82F6]/50 text-[#60A5FA] text-[10px] font-semibold shrink-0 flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Move
              </button>
            </div>

            <button
              onClick={() => setCurrentExerciseIdx((prev) => Math.min(exercises.length - 1, prev + 1))}
              disabled={currentExerciseIdx >= exercises.length - 1}
              className="w-7 h-7 rounded-lg bg-white/[0.04] disabled:opacity-30 flex items-center justify-center text-white/70"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-md mx-auto px-3.5 pt-3 pb-36 space-y-3.5">
        {loadingSession ? (
          <div className="p-8 rounded-2xl bg-[#0B0F1A] border border-white/[0.08] text-center text-xs text-white/60 animate-pulse">
            Loading your workout session...
          </div>
        ) : !activeExercise ? (
          <div className="p-8 rounded-2xl bg-[#0B0F1A] border border-white/[0.08] text-center space-y-4">
            <Dumbbell className="w-9 h-9 text-[#60A5FA] mx-auto" />
            <div>
              <h2 className="text-base font-bold text-white">Add Your First Exercise</h2>
              <p className="text-xs text-white/60 mt-1">
                Choose movements from the DNA 360 catalog to begin logging live sets &amp; PRs.
              </p>
            </div>
            <button
              onClick={() => setAddExerciseModalOpen(true)}
              className="px-5 py-2.5 rounded-full bg-[#2563EB] text-white text-xs font-bold cursor-pointer"
            >
              + Pick Exercise
            </button>
          </div>
        ) : (
          <>
            {/* Hero Card */}
            <section className="relative p-4 rounded-2xl bg-gradient-to-b from-[#0F1523] to-[#0A0E18] border border-white/[0.09] space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md bg-[#3B82F6]/15 border border-[#3B82F6]/30 text-[10px] font-bold text-[#60A5FA] uppercase">
                      {activeExercise.primaryMuscle}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-white/[0.05] border border-white/[0.08] text-[10px] text-white/70">
                      {activeExercise.equipment}
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-white tracking-tight leading-snug">
                    {activeExercise.name}
                  </h2>
                  <p className="text-xs text-white/60">
                    Target: <span className="text-white font-medium">{activeExercise.targetSets} sets</span> ×{' '}
                    <span className="text-white font-medium">{activeExercise.targetReps} reps</span> ·{' '}
                    {activeExercise.suggestedRestSec}s rest
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                  <button
                    onClick={() => setNotesModalOpen(true)}
                    title="Technique Cues"
                    className="w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center"
                  >
                    <Info className="w-3.5 h-3.5 text-amber-400" />
                  </button>
                  <button
                    onClick={() => {
                      setCustomPlateWeight(activeExercise.sets[0]?.kg || '40')
                      setPlateModalOpen(true)
                    }}
                    title="Plate Calculator"
                    className="w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center"
                  >
                    <Calculator className="w-3.5 h-3.5 text-[#34D399]" />
                  </button>
                  <button
                    onClick={() => setSwapModalOpen(true)}
                    title="Swap Exercise"
                    className="w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5 text-[#60A5FA]" />
                  </button>
                </div>
              </div>

              <div className="pt-2.5 border-t border-white/[0.06] flex items-center justify-between text-xs">
                <div className="flex items-center gap-1.5 text-amber-400 font-medium">
                  <Trophy className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[11px] truncate">Best: {activeExercise.personalRecord}</span>
                </div>
                <div className="text-[11px] text-white/60">
                  Volume: <b className="text-white font-semibold tabular-nums">{Math.round(totalVolumeAcrossWorkout).toLocaleString()} kg</b>
                </div>
              </div>
            </section>

            {/* Set Logger Table (fits 42px touch target cleanly) */}
            <section className="rounded-2xl bg-[#0B0F1A]/90 border border-white/[0.08] p-2.5 sm:p-3 shadow-xl space-y-2.5">
              <div className="grid grid-cols-[28px_minmax(44px,1fr)_74px_60px_42px] sm:grid-cols-[38px_1fr_94px_74px_44px] gap-1.5 sm:gap-2 items-center text-center text-[10px] font-bold text-white/45 uppercase tracking-wider px-1">
                <span className="text-left pl-0.5">SET</span>
                <span className="text-left pl-1 truncate">PREV</span>
                <span>KG</span>
                <span>REPS</span>
                <span>DONE</span>
              </div>

              <div className="space-y-2">
                {activeExercise.sets.map((set) => {
                  const typeLabel =
                    set.type === 'WARMUP' ? 'W' : set.type === 'DROP' ? 'D' : set.type === 'FAILURE' ? 'F' : String(set.setNum)
                  return (
                    <div
                      key={set.id}
                      className={cn(
                        'grid grid-cols-[28px_minmax(44px,1fr)_74px_60px_42px] sm:grid-cols-[38px_1fr_94px_74px_44px] gap-1.5 sm:gap-2 items-center p-1.5 sm:p-2 rounded-xl border transition-all',
                        set.isDone
                          ? 'bg-[#10B981]/[0.09] border-[#10B981]/35'
                          : 'bg-white/[0.025] border-white/[0.06]'
                      )}
                    >
                      <button
                        onClick={() => handleCycleSetType(set.id)}
                        className={cn(
                          'w-7 h-8 sm:w-8 rounded-lg flex items-center justify-center text-xs font-bold border',
                          set.isDone
                            ? 'bg-[#10B981] text-black border-[#10B981]'
                            : 'bg-white/[0.05] text-white/90 border-white/[0.08]'
                        )}
                      >
                        {set.isDone ? set.setNum : typeLabel}
                      </button>

                      <div className="min-w-0 pl-0.5 text-left">
                        <p className="text-[11px] font-medium text-white/75 truncate tabular-nums">
                          {set.lastKg === '—' ? '—' : `${set.lastKg}kg × ${set.lastReps}`}
                        </p>
                      </div>

                      <div className="flex items-center rounded-xl bg-[#121726] border border-white/[0.12] p-0.5">
                        <button
                          onClick={() => handleNudgeSet(set.id, 'kg', -2.5)}
                          className="w-5 h-8 rounded-lg bg-white/[0.04] flex items-center justify-center text-white/60 shrink-0"
                        >
                          <Minus className="w-2.5 h-2.5" />
                        </button>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.5"
                          value={set.kg}
                          onChange={(e) => handleUpdateSetValue(set.id, 'kg', e.target.value)}
                          className="w-full min-w-0 h-8 text-center bg-transparent text-white font-bold text-xs outline-none tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <button
                          onClick={() => handleNudgeSet(set.id, 'kg', 2.5)}
                          className="w-5 h-8 rounded-lg bg-white/[0.04] flex items-center justify-center text-white/60 shrink-0"
                        >
                          <Plus className="w-2.5 h-2.5" />
                        </button>
                      </div>

                      <div className="flex items-center rounded-xl bg-[#121726] border border-white/[0.12] p-0.5">
                        <button
                          onClick={() => handleNudgeSet(set.id, 'reps', -1)}
                          className="w-4 h-8 rounded-lg bg-white/[0.04] flex items-center justify-center text-white/60 shrink-0"
                        >
                          <Minus className="w-2.5 h-2.5" />
                        </button>
                        <input
                          type="number"
                          inputMode="numeric"
                          step="1"
                          value={set.reps}
                          onChange={(e) => handleUpdateSetValue(set.id, 'reps', e.target.value)}
                          className="w-full min-w-0 h-8 text-center bg-transparent text-white font-bold text-xs outline-none tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <button
                          onClick={() => handleNudgeSet(set.id, 'reps', 1)}
                          className="w-4 h-8 rounded-lg bg-white/[0.04] flex items-center justify-center text-white/60 shrink-0"
                        >
                          <Plus className="w-2.5 h-2.5" />
                        </button>
                      </div>

                      <button
                        onClick={() => handleToggleSet(set.id)}
                        className={cn(
                          'w-[42px] sm:w-11 h-10 rounded-xl flex items-center justify-center transition-all cursor-pointer active:scale-90 shrink-0',
                          set.isDone
                            ? 'bg-gradient-to-tr from-[#059669] to-[#10B981] text-black border border-[#34D399]/40'
                            : 'bg-white/[0.04] border border-white/[0.12] text-white/30'
                        )}
                      >
                        <Check className="w-4 h-4 stroke-[2.8]" />
                      </button>
                    </div>
                  )
                })}
              </div>

              <div className="pt-2 flex items-center gap-2">
                <button
                  onClick={handleAddSet}
                  className="flex-1 h-10 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.09] flex items-center justify-center gap-2 text-xs font-semibold text-white/85"
                >
                  <Plus className="w-3.5 h-3.5 text-[#60A5FA]" />
                  <span>Add Set</span>
                </button>
                {activeExercise.sets.length > 1 && (
                  <button
                    onClick={() => {
                      const last = activeExercise.sets[activeExercise.sets.length - 1]
                      if (last) handleDeleteSet(last.id)
                    }}
                    className="h-10 px-3 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-xs text-rose-400 flex items-center justify-center"
                    title="Remove last set"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </section>

            {/* Rest Timer Card (no interval thrashing or 0s lock) */}
            <section className="p-3.5 rounded-2xl border bg-[#0A0E18] border-white/[0.07]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#3B82F6]/15 text-[#60A5FA] flex items-center justify-center">
                    <Clock className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-white">
                      {isRestActive ? 'Rest Interval' : 'Rest Timer'}
                    </h4>
                    <p className="text-[10px] text-white/50">
                      {isRestActive ? 'Recovery between sets' : 'Standby'}
                    </p>
                  </div>
                </div>
                <span className="text-2xl font-bold text-[#60A5FA] tabular-nums">
                  {formatTime(restRemaining)}
                </span>
              </div>

              <div className="w-full h-1.5 bg-white/[0.08] rounded-full overflow-hidden my-2.5">
                <div
                  className="h-full bg-gradient-to-r from-[#2563EB] to-[#38BDF8] rounded-full transition-all duration-700"
                  style={{
                    width: `${restTotal > 0 ? Math.min(100, (restRemaining / restTotal) * 100) : 0}%`,
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => {
                      const next = Math.max(0, restRemaining - 15)
                      setRestRemaining(next)
                      setIsRestActive(next > 0)
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.06] border border-white/[0.08] text-[11px] font-semibold text-white/70"
                  >
                    -15s
                  </button>
                  <button
                    onClick={() => {
                      const next = restRemaining + 30
                      setRestRemaining(next)
                      setRestTotal((prev) => Math.max(prev, next))
                      setIsRestActive(true)
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.06] border border-white/[0.08] text-[11px] font-semibold text-white/70"
                  >
                    +30s
                  </button>
                </div>

                <button
                  onClick={() => {
                    setIsRestActive(false)
                    setRestRemaining(0)
                  }}
                  className="px-3 py-1 rounded-lg bg-white/[0.06] text-xs font-semibold text-white/80"
                >
                  Skip rest
                </button>
              </div>
            </section>
          </>
        )}
      </main>

      {/* Bottom Deck */}
      <footer className="fixed bottom-0 left-0 right-0 z-40 bg-[#07090E]/95 backdrop-blur-2xl border-t border-white/[0.08] px-3.5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom,0px))]">
        <div className="max-w-md mx-auto flex items-center gap-2.5">
          <button
            onClick={() => setAddExerciseModalOpen(true)}
            className="w-12 h-12 rounded-xl bg-white/[0.05] border border-white/[0.09] flex flex-col items-center justify-center text-white/70 shrink-0"
          >
            <Plus className="w-4 h-4 text-[#60A5FA]" />
            <span className="text-[9px] uppercase">Add</span>
          </button>

          <button
            onClick={() => setFinishModalOpen(true)}
            disabled={exercises.length === 0}
            className="flex-1 h-12 rounded-xl bg-gradient-to-r from-[#1D4ED8] via-[#2563EB] to-[#38BDF8] text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40"
          >
            <CheckCircle2 className="w-4 h-4 text-white shrink-0" />
            <span>Finish workout</span>
            <span className="px-2 py-0.5 rounded-full bg-white/20 text-[10px] font-semibold tabular-nums">
              {completedSetsAcrossWorkout}/{totalSetsAcrossWorkout} sets
            </span>
          </button>
        </div>
      </footer>

      {/* Plate Calculator Modal */}
      {plateModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-md p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#0D1220] border border-white/[0.12] p-5 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Calculator className="w-4 h-4 text-[#34D399]" /> Plate Calculator
              </h3>
              <button onClick={() => setPlateModalOpen(false)} className="w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.07] text-center space-y-2">
              <p className="text-3xl font-bold text-[#60A5FA] tabular-nums">{plateTargetNum} kg</p>
              <div className="flex items-center justify-center gap-2 text-xs">
                <span className="text-white/60">Bar:</span>
                {[20, 15, 10].map((w) => (
                  <button
                    key={w}
                    onClick={() => setBarWeight(w)}
                    className={cn(
                      'px-2 py-0.5 rounded-lg border text-xs font-semibold',
                      barWeight === w ? 'bg-[#3B82F6] text-white border-[#60A5FA]' : 'bg-white/[0.05] text-white/60 border-white/[0.08]'
                    )}
                  >
                    {w}kg
                  </button>
                ))}
              </div>
              <p className="text-xs text-white/70">Load <b className="text-white">{platePerSideWeight} kg</b> per side</p>
            </div>
            <div className="py-3 px-2 rounded-2xl bg-[#080B14] border border-white/[0.06] flex items-center justify-center gap-1 overflow-x-auto">
              {plateStack.length === 0 ? (
                <span className="text-xs text-white/40 italic">Bar only</span>
              ) : (
                plateStack.map((p, i) => (
                  <div key={i} className={cn('h-12 px-2 rounded-md flex items-center justify-center text-[10px] font-bold text-white border', p.color, p.ring)}>
                    {p.text}
                  </div>
                ))
              )}
            </div>
            <button onClick={() => setPlateModalOpen(false)} className="w-full py-3 rounded-xl bg-white/[0.08] text-white text-xs font-bold">
              Done
            </button>
          </div>
        </div>
      )}

      {/* Add Exercise Modal (Real Catalog) */}
      {addExerciseModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-md p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#0D1220] border border-white/[0.12] p-5 space-y-3 max-h-[85dvh] flex flex-col">
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <h3 className="text-sm font-bold text-white">Add Exercise to Session</h3>
              <button onClick={() => setAddExerciseModalOpen(false)} className="w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-white/40 absolute left-3 top-2.5" />
              <input
                type="text"
                value={exerciseSearch}
                onChange={(e) => setExerciseSearch(e.target.value)}
                placeholder="Search squats, bench, reformer, cable..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs text-white outline-none focus:border-[#3B82F6]"
              />
            </div>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {filteredCatalog.map((ex) => (
                <button
                  key={ex.id}
                  onClick={() => handleAddExerciseToWorkout(ex)}
                  className="w-full p-3 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.07] text-left flex items-center justify-between cursor-pointer"
                >
                  <div className="min-w-0 pr-2">
                    <p className="text-xs font-bold text-white truncate">{ex.name}</p>
                    <p className="text-[11px] text-white/50 truncate">
                      {ex.primaryMuscle.replace('_', ' ')} · {ex.equipment.replace('_', ' ')}
                    </p>
                  </div>
                  <Plus className="w-4 h-4 text-[#60A5FA] shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Swap Exercise Modal (Muscle-Matched Alternatives) */}
      {swapModalOpen && activeExercise && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-md p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#0D1220] border border-white/[0.12] p-5 space-y-3 max-h-[80dvh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <div>
                <h3 className="text-sm font-bold text-white">Substitute Movement</h3>
                <p className="text-xs text-white/50">{activeExercise.primaryMuscle} alternatives</p>
              </div>
              <button onClick={() => setSwapModalOpen(false)} className="w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2">
              {swapAlternatives.map((item) => (
                <button
                  key={item.id}
                  onClick={() => handleSwapExercise(item)}
                  className="w-full p-3 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.06] text-left flex items-center justify-between cursor-pointer"
                >
                  <div className="min-w-0 pr-2">
                    <h4 className="text-xs font-bold text-white truncate">{item.name}</h4>
                    <p className="text-[11px] text-white/45 truncate">
                      {item.equipment.replace('_', ' ')} · {item.primaryMuscle.replace('_', ' ')}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-white/30 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Technique Notes Modal (Exercise-Specific) */}
      {notesModalOpen && activeExercise && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-md p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#0D1220] border border-white/[0.12] p-5 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Info className="w-4 h-4 text-amber-400" /> Technique &amp; Form Notes
              </h3>
              <button onClick={() => setNotesModalOpen(false)} className="w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.06] space-y-2">
              <h4 className="text-xs font-bold text-white">{activeExercise.name}</h4>
              <p className="text-xs text-white/80 leading-relaxed">{activeExercise.notes}</p>
            </div>
            <button onClick={() => setNotesModalOpen(false)} className="w-full py-3 rounded-xl bg-white/[0.08] text-white text-xs font-bold">
              Got it
            </button>
          </div>
        </div>
      )}

      {/* Finish Workout Modal */}
      {finishModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-md p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#0D1220] border border-white/[0.12] p-5 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Award className="w-5 h-5 text-amber-400" /> Complete Workout
              </h3>
              <button onClick={() => setFinishModalOpen(false)} className="w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="text-[10px] text-white/50 uppercase block">Duration</span>
                <span className="text-sm font-bold text-white tabular-nums">{formatTime(elapsedSeconds)}</span>
              </div>
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="text-[10px] text-white/50 uppercase block">Sets Done</span>
                <span className="text-sm font-bold text-[#34D399] tabular-nums">
                  {completedSetsAcrossWorkout}/{totalSetsAcrossWorkout}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                <span className="text-[10px] text-white/50 uppercase block">Volume</span>
                <span className="text-sm font-bold text-[#60A5FA] tabular-nums">
                  {Math.round(totalVolumeAcrossWorkout).toLocaleString()} kg
                </span>
              </div>
            </div>

            {completedSetsAcrossWorkout === 0 && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Log at least 1 completed set before finishing.</span>
              </div>
            )}

            <div className="space-y-2">
              <button
                onClick={handleFinishWorkoutConfirmed}
                disabled={isSavingWorkout || completedSetsAcrossWorkout === 0}
                className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#1D4ED8] via-[#2563EB] to-[#38BDF8] text-white font-bold text-xs flex items-center justify-center gap-2 disabled:opacity-40 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isSavingWorkout ? 'Saving to Supabase...' : 'Save Workout & View Progress'}</span>
              </button>
              <button
                onClick={() => setFinishModalOpen(false)}
                className="w-full py-2.5 rounded-xl bg-white/[0.04] text-white/70 text-xs font-semibold"
              >
                Resume Workout
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function ActiveWorkoutSessionPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#07090E] text-white/60 flex items-center justify-center text-xs">
          Loading session...
        </div>
      }
    >
      <ActiveWorkoutSessionContent />
    </Suspense>
  )
}
