'use client'

import React, { useState, useEffect, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import {
  ShieldCheck,
  Calendar,
  CheckCircle2,
  Lock,
  User,
  Sparkles,
  ChevronLeft,
  Clock,
  Dumbbell,
  MessageCircle,
} from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { getTrainerContactForMember } from '@/lib/trainers'
import { openExternalUrl } from '@/lib/mobile-links'
import { isPersonalTrainingMembership } from '@/lib/plan-pricing'
import { formatINR } from '@/lib/gst'
import type { PTSessionLog } from '@/types/trainer'

export default function MemberPTLedgerPage() {
  const router = useRouter()
  const { user } = useAuth()
  const { profile } = useMemberPortalSync()

  const [sessionLogs, setSessionLogs] = useState<PTSessionLog[]>([])
  const [ptBalance, setPtBalance] = useState<{
    total: number
    consumed: number
    remaining: number
    productName: string | null
    expiryDate: string | null
  }>({
    total: 0,
    consumed: 0,
    remaining: 0,
    productName: null,
    expiryDate: null,
  })

  useEffect(() => {
    const targetId = profile?.memberId || user?.id
    if (!targetId || typeof window === 'undefined') return

    fetch(`/api/pt-ledger?memberId=${encodeURIComponent(targetId)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return
        if (Array.isArray(data.logs)) {
          setSessionLogs(
            data.logs.map((l: any) => ({
              id: l.id,
              clientId: l.memberId,
              clientName: l.memberName,
              trainerId: l.trainerId,
              trainerName: l.trainerName,
              date: l.date,
              durationMinutes: l.durationMinutes,
              workoutFocus: l.workoutFocus,
              rating: l.rating,
              clientFeedback: l.clientFeedback,
              commissionEarnedMinor: 0,
              status: l.status,
              ptTier: l.ptTier || 'pt',
            }))
          )
        }
        if (data.ptBalance) {
          setPtBalance(data.ptBalance)
        }
      })
      .catch(() => {})
  }, [profile?.memberId, profile?.ptSessionsRemaining, profile?.recentPtLogs?.length, user?.id])

  const ptRemaining = ptBalance.total > 0 ? ptBalance.remaining : (profile?.ptSessionsRemaining ?? 0)
  const ptTotal = ptBalance.total > 0 ? ptBalance.total : (profile?.ptSessionsTotal ?? 0)
  const rawTrainerName =
    sessionLogs[0]?.trainerName ||
    profile?.assignedTrainer ||
    'Not Assigned'
  const trainerContact = useMemo(
    () => getTrainerContactForMember(rawTrainerName, profile?.memberId),
    [rawTrainerName, profile?.memberId]
  )
  const trainerName = trainerContact?.name || rawTrainerName
  const trainerPhone = trainerContact?.phone || null

  const openTrainerWhatsApp = (customTrainerName?: string) => {
    const contact = customTrainerName
      ? getTrainerContactForMember(customTrainerName, profile?.memberId) || trainerContact
      : trainerContact
    const rawPhone = contact?.phone || '+918422824228'
    const digits = rawPhone.replace(/\D/g, '')
    const msg = encodeURIComponent(
      `Hi Coach ${contact?.name || trainerName}, this is ${profile?.memberName || user?.name || 'Member'} (${profile?.memberCode || ''}) from DNA 360.`
    )
    openExternalUrl(`https://wa.me/${digits}?text=${msg}`)
  }

  const ptPlan = profile?.activePlans?.find((ms) => isPersonalTrainingMembership(ms))
  const sessionPack = (profile as any)?.sessionPack || null
  const memberInvoices: any[] = Array.isArray((profile as any)?.invoices) ? (profile as any).invoices : []

  const ptTierTitle =
    ptBalance.productName ||
    ptPlan?.productName ||
    (ptTotal > 0 ? 'Personal Training' : 'No Active PT Package')
  const completedSessions = Math.max(0, ptTotal - ptRemaining)
  const progressPercent = ptTotal > 0 ? Math.min(100, Math.round((ptRemaining / ptTotal) * 100)) : 0

  return (
    <div className="w-full max-w-lg md:max-w-3xl mx-auto py-2 sm:py-6 px-3 sm:px-6 space-y-6 select-none pb-28 md:pb-12 relative overflow-x-hidden">
      {/* ─── Ambient Glows ─── */}
      <div
        className="pointer-events-none absolute top-12 right-2 w-72 h-72 rounded-full opacity-30 -z-10 blur-3xl"
        style={{
          background: 'radial-gradient(circle, rgba(52,211,153,0.3) 0%, rgba(59,130,246,0.18) 50%, transparent 70%)',
        }}
      />
      <div
        className="pointer-events-none absolute top-96 -left-12 w-64 h-64 rounded-full opacity-25 -z-10 blur-3xl"
        style={{
          background: 'radial-gradient(circle, rgba(168,85,247,0.25) 0%, rgba(59,130,246,0.12) 50%, transparent 70%)',
        }}
      />

      {/* ─── Top Header with Actions ─── */}
      <div className="flex items-center justify-between pb-1">
        <button
          onClick={() => router.push('/m')}
          className="w-10 h-10 rounded-full bg-[#111726]/90 backdrop-blur-md border border-white/[0.10] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] flex items-center justify-center text-white hover:border-[#34D399] transition-colors cursor-pointer"
          aria-label="Back to Member Home"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 text-[11px] font-sans font-semibold tracking-wide backdrop-blur-md">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          Verified Ledger
        </span>
      </div>

      {/* ─── Title & Subtitle ─── */}
      <div className="space-y-1.5">
        <h1 className="font-serif text-3xl sm:text-4xl text-white font-normal tracking-tight">
          PT Balance &amp; Ledger
        </h1>
        <p className="font-ui text-xs sm:text-[13px] text-[var(--ink-2)] leading-relaxed">
          Personal training session ledger synchronized between you, your trainer, and the front desk.
        </p>
      </div>

      {/* ─── Hero Sessions Balance Card ─── */}
      <div className="p-5 sm:p-6 rounded-[24px] bg-[#0E131F]/90 border border-emerald-500/25 shadow-[0_16px_36px_rgba(0,0,0,0.35),0_0_24px_rgba(16,185,129,0.08),inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-xl space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-sans font-semibold tracking-wider text-emerald-400 uppercase">
            Sessions Balance
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-[10.5px] font-sans font-semibold tracking-wide backdrop-blur-md">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            {ptTotal > 0 ? 'Active Package' : 'No Package'}
          </span>
        </div>

        {/* Number & Progress */}
        <div className="flex items-baseline justify-between pt-1">
          <div className="flex items-baseline gap-2 font-sans">
            <span className="text-4xl sm:text-5xl font-extrabold text-white tracking-tight tabular-nums">
              {ptRemaining}
            </span>
            <span className="text-base sm:text-lg font-medium text-[var(--ink-3)] tabular-nums">
              {ptTotal > 0 ? `/ ${ptTotal} left` : 'sessions left'}
            </span>
          </div>

          {ptTotal > 0 && (
            <div className="text-right">
              <span className="text-xs font-sans font-medium text-[var(--ink-2)] block">
                {completedSessions} completed
              </span>
              <span className="text-[11px] font-sans text-emerald-400 font-semibold tabular-nums mt-0.5 block">
                {progressPercent}% remaining
              </span>
            </div>
          )}
        </div>

        {/* Progress Track */}
        <div className="w-full h-2 rounded-full bg-white/[0.06] overflow-hidden p-0.5">
          <div
            className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_10px_rgba(52,211,153,0.5)] transition-all duration-500"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* Micro Details */}
        <p className="text-[11.5px] text-[var(--ink-3)] font-ui leading-relaxed pt-0.5">
          {ptTotal > 0
            ? `${completedSessions} sessions delivered & verified by your personal trainer.`
            : 'Upgrade or purchase a Personal Training package to begin 1-on-1 coaching.'}
        </p>
      </div>

      {/* ─── Compact Trainer & Tier Grid ─── */}
      <div className="grid grid-cols-2 gap-3">
        {/* Trainer Tile */}
        <div className="p-4 rounded-[22px] bg-[#0E131F]/90 border border-white/[0.08] backdrop-blur-xl shadow-[0_8px_20px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.04)] space-y-2 flex flex-col justify-between">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10.5px] font-sans font-semibold tracking-wider text-[var(--ink-3)] uppercase">
              <User className="w-3.5 h-3.5 text-[#60A5FA]" />
              Trainer
            </div>
            <div>
              <h4 className="font-ui text-sm font-bold text-white truncate">
                {trainerName}
              </h4>
              <p className="font-ui text-[11px] text-[var(--ink-3)] truncate mt-0.5">
                {trainerPhone
                  ? trainerPhone
                  : trainerName !== 'Not Assigned'
                    ? 'Personal Coach'
                    : 'Front desk can assign'}
              </p>
            </div>
          </div>
          {trainerName !== 'Not Assigned' && (
            <button
              type="button"
              onClick={() => openTrainerWhatsApp()}
              className="mt-1.5 w-full py-1.5 px-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-400 text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <MessageCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">WhatsApp PT</span>
            </button>
          )}
        </div>

        {/* Tier Tile */}
        <div className="p-4 rounded-[22px] bg-[#0E131F]/90 border border-white/[0.08] backdrop-blur-xl shadow-[0_8px_20px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.04)] space-y-2">
          <div className="flex items-center gap-1.5 text-[10.5px] font-sans font-semibold tracking-wider text-[var(--ink-3)] uppercase">
            <Sparkles className="w-3.5 h-3.5 text-[#C084FC]" />
            Entitlement
          </div>
          <div>
            <h4 className="font-ui text-sm font-bold text-white truncate">
              {ptTierTitle}
            </h4>
            <p className="font-sans tabular-nums text-[11px] text-[#60A5FA] font-medium truncate mt-0.5">
              {ptTotal > 0 ? (
                `${ptTotal} Total Sessions`
              ) : (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('dna:open-upgrade'))}
                  className="underline hover:text-white cursor-pointer"
                >
                  Available on Upgrade
                </button>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* ─── Deduction History ─── */}
      <div className="space-y-3.5 pt-1">
        <div className="flex items-center justify-between gap-2 pb-0.5">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="font-ui text-sm font-bold text-white tracking-tight flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#60A5FA]" />
                Deduction History
              </h3>
              <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[11px] font-bold font-sans tabular-nums bg-white/[0.07] text-white/90 border border-white/10 backdrop-blur-md">
                {sessionLogs.length}
              </span>
            </div>
            <p className="font-ui text-[11.5px] text-[var(--ink-3)] leading-relaxed">
              Trainer-verified sign-offs generated upon each completed session.
            </p>
          </div>

          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[rgba(59,130,246,0.12)] text-[#93C5FD] border border-[rgba(59,130,246,0.25)] text-[10.5px] font-sans font-semibold tracking-wide backdrop-blur-md shrink-0">
            <ShieldCheck className="w-3 h-3 text-[#60A5FA]" />
            Verified
          </span>
        </div>

        {/* List of Deduction Items or Empty State */}
        {sessionLogs.length === 0 ? (
          <div className="p-8 rounded-[22px] bg-[#0E131F]/90 backdrop-blur-xl border border-white/[0.08] text-center space-y-2">
            <div className="w-10 h-10 rounded-full bg-white/[0.05] border border-white/10 mx-auto flex items-center justify-center text-[var(--ink-3)]">
              <Dumbbell className="w-5 h-5 text-emerald-400" />
            </div>
            <h4 className="text-sm font-semibold text-white/90">No sessions signed off yet</h4>
            <p className="text-xs text-[var(--ink-3)] max-w-xs mx-auto leading-relaxed">
              When your personal trainer conducts and completes a session with you, the sign-off record and updated balance will appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {sessionLogs.map((item) => (
              <div
                key={item.id}
                className="p-4 rounded-[22px] bg-[#0E131F]/90 backdrop-blur-xl border border-white/[0.08] hover:border-white/[0.16] hover:bg-[#121828] transition-all duration-200 shadow-[0_8px_24px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.04)] space-y-3 group"
              >
                {/* Card Header: Date & Signed Pill */}
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-sans tabular-nums text-[var(--ink-2)] font-medium">
                    <Calendar className="w-3.5 h-3.5 text-[#60A5FA]" />
                    {item.date}
                  </span>

                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 shadow-[0_0_8px_rgba(52,211,153,0.15)] text-[10.5px] font-sans font-semibold tracking-wide uppercase backdrop-blur-md shrink-0">
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    {item.status === 'completed' ? 'Signed' : item.status.replace('_', ' ')}
                  </span>
                </div>

                {/* Workout Focus Title */}
                <div>
                  <h4 className="font-ui text-sm font-semibold text-white group-hover:text-[#60A5FA] transition-colors leading-snug">
                    {item.workoutFocus}
                  </h4>
                  <p className="font-ui text-xs text-[var(--ink-3)] mt-1 flex items-center gap-1.5">
                    <User className="w-3 h-3 text-[var(--ink-3)]" />
                    Coach {item.trainerName}
                  </p>
                </div>

                {/* Bottom Metrics */}
                <div className="pt-2 border-t border-white/[0.05] flex items-center justify-between">
                  <span className="text-[10px] font-sans uppercase tracking-wider text-[var(--ink-3)] font-medium">
                    Log #{item.id.replace(/^pt_(?:sess_|log_)?/, '').slice(0, 12)}
                  </span>

                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-sans tabular-nums font-semibold bg-rose-500/10 border border-rose-500/25 text-rose-400 shadow-[0_0_8px_rgba(244,63,94,0.15)] backdrop-blur-md">
                      -1 session
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ─── Active Membership Plan & Payment Receipts ─── */}
      {profile && (
        <div className="space-y-3 pt-2">
          <h3 className="font-ui text-sm font-bold text-white tracking-tight flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[#38BDF8]" />
            Active Membership &amp; Receipts
          </h3>

          <div className="p-4 rounded-[22px] bg-[#0E131F]/90 backdrop-blur-xl border border-white/[0.08] space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">Current Plan</p>
                <h4 className="font-ui text-sm font-bold text-white mt-0.5">{profile.planName}</h4>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {String(profile.status || 'active').replace('_', ' ')}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-2)] pt-2 border-t border-white/[0.06]">
              <span>Valid till: <b className="text-white">{profile.expiryDate || '—'}</b></span>
              {typeof profile.daysRemaining === 'number' && (
                <span className="text-[#38BDF8] font-semibold">
                  {profile.daysRemaining >= 0 ? `${profile.daysRemaining} days left` : `Expired ${Math.abs(profile.daysRemaining)}d ago`}
                </span>
              )}
            </div>
            {sessionPack && (
              <div className="flex items-center justify-between gap-2 text-xs pt-2 border-t border-white/[0.06]">
                <span className="text-white/70">{sessionPack.productName}</span>
                <span className="font-semibold text-purple-300">
                  {sessionPack.sessionsRemaining} / {sessionPack.sessionsTotal} sessions left
                </span>
              </div>
            )}
          </div>

          {memberInvoices.length > 0 && (
            <div className="space-y-2">
              {memberInvoices.map((inv) => (
                <div
                  key={inv.id}
                  className="p-3.5 rounded-[18px] bg-[#0E131F]/80 border border-white/[0.08] flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-white truncate">{inv.invoiceNumber}</p>
                    <p className="text-[11px] text-[var(--ink-3)] truncate">
                      {inv.issueDate} · {inv.payments?.[0]?.mode || 'Recorded'}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-bold text-emerald-300 tabular-nums">{formatINR(inv.grandTotalMinor)}</p>
                    <p className="text-[10px] uppercase text-white/50">{String(inv.status || 'paid').replace('_', ' ')}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
