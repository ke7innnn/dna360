'use client'

import React, { useState, useEffect, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import {
  Sparkles,
  Zap,
  CloudRain,
  Waves,
  SunMedium,
  Flame,
  Activity,
  QrCode,
  Bell,
  ChevronRight,
  ShieldCheck,
  MessageCircle,
} from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { toast } from '@/components/app/ui/toast'
import { getInitials, cn } from '@/lib/utils'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { getTrainerContactForMember } from '@/lib/trainers'
import { openExternalUrl } from '@/lib/mobile-links'

type MoodType = 'heavy' | 'calm' | 'fresh' | 'wired'

interface MoodOption {
  id: MoodType
  label: string
  desc: string
  icon: React.ReactNode
  coachingCue: string
}

export default function MemberAppHomePage() {
  const router = useRouter()
  const { user } = useAuth()
  const { profile } = useMemberPortalSync()

  const userName = (profile?.memberName || user?.name)?.split(' ')[0] || 'Member'
  const userFullName = profile?.memberName || user?.name || 'Member'
  const initials = getInitials(userFullName) || 'M'

  const [selectedMood, setSelectedMood] = useState<MoodType>('calm')
  const [isOrbPressed, setIsOrbPressed] = useState(false)

  useEffect(() => {
    const moodKey = `dna360_mood_${profile?.memberId || user?.id || 'default'}`
    try {
      const saved = localStorage.getItem(moodKey) as MoodType | null
      if (saved && ['heavy', 'calm', 'fresh', 'wired'].includes(saved)) {
        setSelectedMood(saved)
      }
    } catch {}
  }, [profile?.memberId, user?.id])

  const handleSelectMood = (moodId: MoodType) => {
    setSelectedMood(moodId)
    const moodKey = `dna360_mood_${profile?.memberId || user?.id || 'default'}`
    try {
      localStorage.setItem(moodKey, moodId)
    } catch {}
    if (user?.id) {
      fetch('/api/member/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'UPDATE_PROFILE', mood: moodId }),
      }).catch(() => {})
    }
  }

  const planName = profile?.planName || 'No Active Plan'
  const memberCode = profile?.memberCode || (user as any)?.member_code || ''
  const ptRemaining = profile?.ptSessionsRemaining ?? 0
  const ptTotal = profile?.ptSessionsTotal ?? 0
  const streak = profile?.attendanceStreak ?? 0
  const memberStatus = profile?.status || 'active'
  const isExpiredOrBlocked = Boolean(
    profile &&
      (profile.blacklisted ||
        memberStatus === 'inactive' ||
        memberStatus === 'blacklisted' ||
        memberStatus === 'frozen' ||
        (profile.activePlans.length === 0 && !profile.expiryDate))
  )
  const primaryPlan = profile?.activePlans?.[0]
  const activationDateStr = primaryPlan?.activationDate || profile?.joinedDate || ''
  const expiryDateStr = profile?.expiryDate || primaryPlan?.expiryDate || ''
  const trainerContact = useMemo(
    () =>
      getTrainerContactForMember(
        profile?.assignedTrainer,
        profile?.memberId
      ),
    [profile?.assignedTrainer, profile?.memberId]
  )
  const nextBooking = profile?.recentBookings?.[0] || null
  const activeProgramName = profile?.activeProgram?.snapshot?.name || null
  const hasRealAlert = Boolean(
    isExpiredOrBlocked ||
      (profile?.daysRemaining && profile.daysRemaining > 0 && profile.daysRemaining <= 14) ||
      nextBooking ||
      (ptTotal > 0 && ptRemaining <= 2)
  )

  // Dynamic time-based greeting prefix (e.g. Gm, Alex)
  const greetingPrefix = useMemo(() => {
    const hour = new Date().getHours()
    if (hour < 12) return 'Gm'
    if (hour < 17) return 'Good afternoon'
    return 'Good evening'
  }, [])

  // Live real-time member clock (ticking every second)
  const [liveDateTime, setLiveDateTime] = useState('')

  useEffect(() => {
    const update = () => {
      const now = new Date()
      const d = now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
      const t = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })
      setLiveDateTime(`${d} · ${t}`)
    }
    update()
    const timer = setInterval(update, 1000)
    return () => clearInterval(timer)
  }, [])

  const moodOptions: MoodOption[] = [
    {
      id: 'heavy',
      label: 'Heavy',
      desc: 'Sluggish, foggy',
      icon: <CloudRain className="w-5 h-5 text-[#94A3B8]" />,
      coachingCue: 'Lower-energy day? Take extra warm-up sets and prioritize clean technique over heavy load.',
    },
    {
      id: 'calm',
      label: 'Calm',
      desc: 'Settled, easy',
      icon: <Waves className="w-5 h-5 text-[#38BDF8]" />,
      coachingCue: 'Settled and locked in. Optimal for mind-muscle connection and controlled tempo sets.',
    },
    {
      id: 'fresh',
      label: 'Fresh',
      desc: 'Bright, ready',
      icon: <SunMedium className="w-5 h-5 text-[#FBBF24]" />,
      coachingCue: 'CNS fully primed! Push for progressive overload and personal records on heavy sets today.',
    },
    {
      id: 'wired',
      label: 'Wired',
      desc: 'Buzzy, restless',
      icon: <Zap className="w-5 h-5 text-[#EC4899]" />,
      coachingCue: 'High adrenaline surge. Channel that raw drive into explosive compound lifts and high-energy sets.',
    },
  ]

  const activeMood = moodOptions.find((m) => m.id === selectedMood) || moodOptions[1]

  // Radial tick marks scaled to real attendance progress toward a 30-day goal
  const tickCount = 72
  const ticks = useMemo(() => {
    const activeTicks = Math.min(60, Math.max(4, Math.round((Math.min(streak, 30) / 30) * 60)))
    const arr = []
    const cx = 140
    const cy = 140
    const r1 = 112
    const r2 = 126
    for (let i = 0; i < tickCount; i++) {
      const isGap = i > 48 && i < 54
      const angle = (i * 360) / tickCount - 90
      const rad = (angle * Math.PI) / 180
      const x1 = cx + r1 * Math.cos(rad)
      const y1 = cy + r1 * Math.sin(rad)
      const x2 = cx + r2 * Math.cos(rad)
      const y2 = cy + r2 * Math.sin(rad)
      const isActive = i <= activeTicks
      arr.push({ id: i, x1, y1, x2, y2, isActive, isGap })
    }
    return arr
  }, [streak])

  const handleLaunchWorkout = () => {
    setIsOrbPressed(true)
    setTimeout(() => {
      router.push('/m/session')
    }, 180)
  }

  const handleOpenQrModal = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dna:open-qr'))
    }
  }

  const handleOpenProfile = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dna:open-profile'))
    }
  }

  const handleOpenUpgrade = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dna:open-upgrade'))
    }
  }

  return (
    <div className="w-full max-w-md mx-auto pt-3 pb-28 px-4 flex flex-col items-center select-none">
      {/* ─── Top Utility Navigation Bar ─── */}
      <div className="w-full flex items-center justify-between py-2 mb-2">
        {/* Profile Avatar Trigger */}
        <button
          type="button"
          onClick={handleOpenProfile}
          className="flex items-center gap-2.5 p-1 rounded-full hover:bg-white/5 active:scale-95 transition-all text-left group"
          aria-label="View member profile"
        >
          <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#FF6B6B] via-[#EC4899] to-[#8B5CF6] flex items-center justify-center text-white text-xs font-bold tracking-tight shadow-[0_0_12px_rgba(236,72,153,0.3)]">
            {initials}
          </div>
          <div className="hidden sm:block">
            <span className="text-[10px] text-[#A78BFA] block font-medium uppercase tracking-wider leading-none">
              DNA 360
            </span>
            <span className="text-xs text-white font-medium block leading-tight mt-0.5 group-hover:text-[#EC4899] transition-colors">
              {userName}
            </span>
          </div>
        </button>

        {/* Quick QR & Notification Icons */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleOpenQrModal}
            className="w-9 h-9 rounded-full bg-white/[0.05] hover:bg-white/[0.1] active:scale-90 border border-white/10 flex items-center justify-center text-white transition-all shadow-[0_2px_8px_rgba(0,0,0,0.4)]"
            aria-label="Turnstile QR Pass"
            title="Digital Check-in Pass"
          >
            <QrCode className="w-4 h-4 text-[#C084FC]" />
          </button>

          <button
            type="button"
            onClick={() => {
              if (nextBooking) {
                toast.info(`Next Class: ${nextBooking.title}`, {
                  description: `${nextBooking.date} · ${nextBooking.time} (${nextBooking.studio})`,
                })
              } else if (isExpiredOrBlocked) {
                toast.warning('Membership Attention Needed', {
                  description: 'Your membership is inactive or expired. Tap Upgrade to renew.',
                })
              } else if (profile?.daysRemaining && profile.daysRemaining <= 14) {
                toast.info(`Membership expires in ${profile.daysRemaining} days`, {
                  description: `Plan valid until ${expiryDateStr}.`,
                })
              } else {
                toast.info('Account Summary', {
                  description: profile?.assignedTrainer
                    ? `Coach: ${profile.assignedTrainer} · ${planName}`
                    : `${planName} · ${memberCode || 'Ready'}`,
                })
              }
            }}
            className="w-9 h-9 rounded-full bg-white/[0.05] hover:bg-white/[0.1] active:scale-90 border border-white/10 flex items-center justify-center text-white transition-all relative shadow-[0_2px_8px_rgba(0,0,0,0.4)]"
            aria-label="Notifications"
          >
            <Bell className="w-4 h-4 text-[#94A3B8]" />
            {hasRealAlert && (
              <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-[#EC4899] ring-2 ring-[#070415]" />
            )}
          </button>
        </div>
      </div>

      {/* ─── Hero Heading ─── */}
      <div className="text-center my-3 flex flex-col items-center">
        {liveDateTime && (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-[11px] font-mono text-[#38BDF8] tracking-wider mb-2 shadow-sm">
            <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
            <span>{liveDateTime}</span>
          </div>
        )}
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white font-sans">
          {greetingPrefix}, {userName}
        </h1>
        <p className="text-sm text-[#94A3B8] font-normal mt-1 tracking-tight">
          {nextBooking
            ? `Next class: ${nextBooking.title} · ${nextBooking.time}`
            : activeProgramName
              ? `Active plan: ${activeProgramName}`
              : 'Ready when you are at DNA 360 Powai.'}
        </p>
      </div>

      {/* ─── Central Luminous Neon Orb (Matching Screenshot 1 & Level 4) ─── */}
      <div className="relative my-4 flex items-center justify-center">
        {/* Deep Violet / Magenta Ambient Halo Blur */}
        <div
          className="absolute w-[290px] h-[290px] rounded-full pointer-events-none -z-10 animate-pulse duration-1000"
          style={{
            background:
              'radial-gradient(circle, rgba(236,72,153,0.48) 0%, rgba(139,92,246,0.36) 45%, rgba(15,9,36,0) 72%)',
            filter: 'blur(42px)',
          }}
        />

        {/* Concentric Radial Tick Marks Ring SVG */}
        <div className="absolute w-[280px] h-[280px] pointer-events-none select-none flex items-center justify-center">
          <svg
            viewBox="0 0 280 280"
            className="w-full h-full transform transition-transform duration-700"
          >
            {ticks.map((t) => {
              if (t.isGap) return null
              return (
                <line
                  key={t.id}
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  stroke={t.isActive ? '#FFFFFF' : 'rgba(255,255,255,0.25)'}
                  strokeWidth={t.isActive ? '1.8' : '1.2'}
                  strokeLinecap="round"
                  opacity={t.isActive ? 0.95 : 0.4}
                />
              )
            })}
          </svg>
        </div>

        {/* 3D Luminous Spherical Core Orb */}
        <button
          type="button"
          onClick={handleLaunchWorkout}
          className={cn(
            'w-[204px] h-[204px] rounded-full relative flex flex-col items-center justify-center transition-all duration-300 cursor-pointer group active:scale-95 focus:outline-none',
            isOrbPressed ? 'scale-95' : 'hover:scale-[1.03]'
          )}
          style={{
            background:
              'radial-gradient(circle at 36% 30%, #FFA07A 0%, #FF5376 32%, #EC4899 62%, #7C3AED 95%)',
            boxShadow:
              'inset 0 -12px 28px rgba(0,0,0,0.38), inset 0 8px 18px rgba(255,255,255,0.45), 0 0 45px rgba(236,72,153,0.55)',
          }}
          aria-label="Tap to start today's workout"
        >
          {/* Subtle inner gloss highlight */}
          <div className="absolute inset-0 rounded-full bg-gradient-to-t from-black/20 via-transparent to-white/20 pointer-events-none" />

          {/* Time & Title Inside Orb (Matching Screenshot "14s shake to turn off") */}
          <div className="relative z-10 flex flex-col items-center text-center text-white px-2">
            <span className="font-sans font-black text-[46px] sm:text-[50px] tracking-tight leading-none tabular-nums drop-shadow-md">
              START
            </span>
            <div className="flex items-center gap-1.5 mt-2">
              <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
              <span className="text-[12px] font-medium tracking-wide text-white/95 lowercase drop-shadow-sm">
                tap to start workout
              </span>
            </div>
          </div>
        </button>
      </div>

      {/* ─── Bottom 3 Micro-Metrics Strip (Matching Screenshot 1 & Level 4) ─── */}
      <div className="w-full max-w-[340px] grid grid-cols-3 text-center py-3 my-2 border-t border-b border-white/[0.08] backdrop-blur-sm">
        {/* Column 1: Stage / Routine (Links to /m/programs) */}
        <button
          type="button"
          onClick={() => router.push('/m/programs')}
          className="flex flex-col items-center px-1 hover:opacity-85 active:scale-95 transition-all cursor-pointer group"
          aria-label="View Training Programs"
        >
          <span className="text-[11px] font-medium text-[#94A3B8] tracking-tight block group-hover:text-[#38BDF8] transition-colors">
            Routine
          </span>
          <div className="flex items-center gap-1 text-white font-bold text-xs sm:text-[13px] mt-1">
            <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span className="truncate">
              {activeProgramName ? activeProgramName : profile?.assignedTrainer ? 'Coach Plan' : 'Programs'}
            </span>
          </div>
        </button>

        {/* Column 2: Streak */}
        <div className="flex flex-col items-center px-1 border-x border-white/[0.08]">
          <span className="text-[11px] font-medium text-[#94A3B8] tracking-tight block">
            Streak
          </span>
          <div className="flex items-center gap-1 text-white font-bold text-xs sm:text-[13px] mt-1 tabular-nums">
            <Flame className="w-3.5 h-3.5 text-[#FF6B6B]" />
            <span>{streak} Days</span>
          </div>
        </div>

        {/* Column 3: PT Sessions (Links to /m/ledger) */}
        <button
          type="button"
          onClick={() => router.push('/m/ledger')}
          className="flex flex-col items-center px-1 hover:opacity-85 active:scale-95 transition-all cursor-pointer group"
          aria-label="View PT Balance Ledger"
        >
          <span className="text-[11px] font-medium text-[#94A3B8] tracking-tight block group-hover:text-[#34D399] transition-colors">
            PT Ledger
          </span>
          <span className="text-white font-bold text-xs sm:text-[13px] mt-1 tabular-nums group-hover:text-emerald-400 transition-colors">
            {ptTotal > 0 ? `${ptRemaining} of ${ptTotal}` : '0 Sessions'}
          </span>
        </button>
      </div>

      {/* ─── Plan Status & Quick Buy / Upgrade Banner ─── */}
      <div className="w-full max-w-md mt-2 px-0.5 space-y-2">
        <button
          type="button"
          onClick={handleOpenUpgrade}
          className="w-full p-3 rounded-2xl bg-gradient-to-r from-[#17122B]/90 via-[#271038]/90 to-[#17122B]/90 hover:from-[#261D47] hover:to-[#261D47] border border-[rgba(168,85,247,0.35)] hover:border-[rgba(168,85,247,0.6)] shadow-[0_4px_20px_rgba(147,51,234,0.15)] active:scale-[0.99] transition-all flex items-center justify-between gap-2 overflow-hidden group cursor-pointer text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-[#8B5CF6] to-[#EC4899] flex items-center justify-center text-white shadow-[0_0_12px_rgba(236,72,153,0.4)] shrink-0">
              <Sparkles className="w-4 h-4 text-[#FDE047]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-bold text-white tracking-tight truncate group-hover:text-[#C084FC] transition-colors">
                  {planName}
                </span>
                {memberStatus === 'frozen' ? (
                  <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-500/40 text-[9px] font-bold text-sky-300 uppercase tracking-wider shrink-0">
                    Frozen
                  </span>
                ) : memberStatus === 'blacklisted' || profile?.blacklisted ? (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[9px] font-bold text-rose-300 uppercase tracking-wider shrink-0">
                    Restricted
                  </span>
                ) : isExpiredOrBlocked ? (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[9px] font-bold text-rose-300 uppercase tracking-wider shrink-0">
                    Expired
                  </span>
                ) : memberStatus === 'grace_period' ? (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-[9px] font-bold text-amber-300 uppercase tracking-wider shrink-0">
                    Grace
                  </span>
                ) : (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[9px] font-bold text-emerald-400 uppercase tracking-wider shrink-0">
                    Active
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#A78BFA] mt-0.5 truncate">
                {memberStatus === 'frozen'
                  ? 'Membership paused · Tap to view details'
                  : memberStatus === 'blacklisted' || profile?.blacklisted
                    ? 'Account restricted · Contact front desk'
                    : expiryDateStr
                      ? `${isExpiredOrBlocked ? 'Expired' : 'Valid'}: ${activationDateStr ? `${activationDateStr} → ` : ''}${expiryDateStr}`
                      : 'Tap to upgrade membership or purchase PT sessions'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/10 group-hover:bg-white/20 text-[11px] font-bold text-white shrink-0">
            <span>{memberStatus === 'frozen' ? 'Details' : memberStatus === 'blacklisted' || profile?.blacklisted ? 'Help' : isExpiredOrBlocked ? 'Renew' : 'Upgrade'}</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </div>
        </button>

        {/* Direct Personal Trainer WhatsApp Quick Connect */}
        {trainerContact && (
          <button
            type="button"
            onClick={() => {
              const digits = trainerContact.phone.replace(/\D/g, '')
              const msg = encodeURIComponent(
                `Hi Coach ${trainerContact.name}, this is ${userFullName} (${memberCode}) from DNA 360.`
              )
              openExternalUrl(`https://wa.me/${digits}?text=${msg}`)
            }}
            className="w-full px-3 py-2.5 rounded-2xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-between gap-2 transition-all cursor-pointer text-left"
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
                <MessageCircle className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-white truncate">
                  Coach {trainerContact.name}
                </p>
                <p className="text-[10.5px] text-emerald-300/80 font-mono truncate">
                  {trainerContact.phone} · Tap to open WhatsApp
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-xl bg-emerald-500/20 text-emerald-300 text-[11px] font-bold shrink-0">
              WhatsApp PT
            </span>
          </button>
        )}
      </div>

      {/* ─── Mood & Energy Check-In (Screenshot 2 Levels 2 & 3) ─── */}
      <div className="w-full mt-4">
        <div className="mb-2.5 text-center">
          <h2 className="text-base font-bold text-white tracking-tight">
            What&apos;s your mood right now?
          </h2>
          <p className="text-xs text-[#94A3B8] tracking-tight mt-0.5">
            Pick the one that fits closest.
          </p>
        </div>

        {/* 2x2 Glass Tile Selector */}
        <div className="grid grid-cols-2 gap-2.5">
          {moodOptions.map((mood) => {
            const isSelected = selectedMood === mood.id
            return (
              <button
                key={mood.id}
                type="button"
                onClick={() => handleSelectMood(mood.id)}
                className={cn(
                  'p-3.5 rounded-2xl flex flex-col items-center text-center transition-all duration-200 cursor-pointer active:scale-95 min-h-[96px] justify-center relative overflow-hidden',
                  isSelected
                    ? 'bg-[#1D143D]/90 border-2 border-[#8B5CF6] shadow-[0_0_20px_rgba(139,92,246,0.35)]'
                    : 'bg-[#110B26]/70 hover:bg-[#181136]/70 border border-white/10'
                )}
              >
                <div
                  className={cn(
                    'w-9 h-9 rounded-xl flex items-center justify-center mb-1.5 transition-transform',
                    isSelected
                      ? 'bg-[#8B5CF6]/25 scale-110 shadow-[0_0_10px_rgba(139,92,246,0.4)]'
                      : 'bg-white/5'
                  )}
                >
                  {mood.icon}
                </div>
                <span
                  className={cn(
                    'text-xs font-bold leading-tight block',
                    isSelected ? 'text-white' : 'text-[#E2E8F0]'
                  )}
                >
                  {mood.label}
                </span>
                <span className="text-[10.5px] text-[#94A3B8] tracking-tight block mt-0.5">
                  {mood.desc}
                </span>
              </button>
            )
          })}
        </div>

        {/* Dynamic Coaching Recommendation Pill */}
        <div className="mt-3 p-3 rounded-2xl bg-[#160E33]/85 border border-[#8B5CF6]/30 flex items-start gap-2.5 shadow-[0_4px_16px_rgba(0,0,0,0.4)] animate-in fade-in duration-200">
          <div className="p-1 rounded-lg bg-[#8B5CF6]/20 text-[#C084FC] shrink-0 mt-0.5">
            <Sparkles className="w-3.5 h-3.5 text-[#EC4899]" />
          </div>
          <div className="flex-1 text-left min-w-0">
            <span className="text-[10px] uppercase tracking-wider font-semibold text-[#A78BFA] block">
              Daily Readiness Guidance
            </span>
            <p className="text-xs text-white/90 leading-relaxed mt-0.5">
              {activeMood.coachingCue}
            </p>
          </div>
        </div>
      </div>

      {/* ─── Minimal Access Pass Trigger (Screenshot Level 1/2 clean trigger) ─── */}
      <div className="w-full mt-4">
        <button
          type="button"
          onClick={handleOpenQrModal}
          className="w-full py-2.5 px-4 rounded-full bg-white/[0.04] hover:bg-white/[0.08] active:scale-98 border border-white/[0.08] flex items-center justify-between text-left transition-all"
        >
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <span className="text-xs font-medium text-white truncate">
              {planName} ·{' '}
              {isExpiredOrBlocked
                ? memberStatus === 'blacklisted'
                  ? 'Restricted'
                  : memberStatus === 'frozen'
                    ? 'Frozen'
                    : 'Renew Required'
                : 'Active Pass'}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0 text-[#94A3B8]">
            <span className="text-[10px] font-sans tabular-nums text-[#38BDF8]">
              {memberCode}
            </span>
            <ChevronRight className="w-3.5 h-3.5" />
          </div>
        </button>
      </div>
    </div>
  )
}
