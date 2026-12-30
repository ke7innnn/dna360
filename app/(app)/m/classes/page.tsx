'use client'

import React, { useState, useEffect, useMemo, useCallback } from 'react'
import Link from 'next/link'
import { Calendar, AlertCircle, ChevronLeft } from 'lucide-react'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'
import { useAuth } from '@/context/AuthContext'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import {
  isBookingWindowOpen,
  evaluateClassPackageEntitlement,
} from '@/lib/classes'
import type { ClassSession } from '@/types/class'
import type { Member } from '@/types/member'
import {
  toLocalDateStr,
  localDateOffset,
  parseLocalDate,
  formatTime12h,
  sessionStartDate,
} from '@/lib/dates'

interface DayOption {
  dateStr: string
  name: string
  num: string
  isToday: boolean
}

export default function MemberClassesPage() {
  const { user } = useAuth()
  const { profile, refresh: refreshProfile } = useMemberPortalSync()

  // Construct authoritative Member-shaped entitlement object directly from live Supabase profile
  const liveMember: Member | null = useMemo(() => {
    if (!profile && !user?.id) return null
    return {
      id: profile?.memberId || user?.id || '',
      member_code: profile?.memberCode || (user as any)?.member_code || '',
      name: profile?.memberName || user?.name || 'Member',
      first_name: (profile?.memberName || user?.name || '').split(' ')[0] || 'Member',
      last_name: '',
      phone: profile?.phone || user?.phone || '',
      email: profile?.email || user?.email || null,
      gender: 'other',
      joined_date: profile?.joinedDate || '',
      status: (profile?.blacklisted ? 'blacklisted' : profile?.status || 'active') as any,
      blacklisted: Boolean(profile?.blacklisted),
      attendance_streak: profile?.attendanceStreak ?? 0,
      total_check_ins: profile?.totalVisits ?? 0,
      special_inclusions: profile?.specialInclusions ? [profile.specialInclusions] : undefined,
      adjustment_credits_remaining: profile?.adjustmentCreditsRemaining ?? 0,
      active_memberships: (profile?.activePlans || []).map((p) => ({
        id: p.id,
        product_id: p.productId,
        product_name: p.productName,
        product_category: p.category as any,
        category: p.category as any,
        enrolment_date: p.activationDate || '',
        activation_date: p.activationDate || '',
        expiry_date: p.expiryDate || undefined,
        amount_paid: p.amountPaid || 0,
        discount_amount: 0,
        discount_reason: null,
        discount_approved_by: null,
        tax_rate: 0.05,
        status: 'active',
        invoice_id: '',
        invoice_number: '',
        sales_rep_id: '',
        sales_rep_name: '',
        sessions_total: p.sessionsTotal ?? null,
        sessions_consumed: null,
        sessions_remaining: p.sessionsRemaining ?? null,
        access_window: (p as any).accessWindow || null,
        void_reason: null,
        voided_by: null,
        voided_at: null,
        transferred_from: null,
        transferred_to: null,
        transfer_fee_invoice_id: null,
      })),
      past_memberships: [],
      fitness_metrics: [],
      staff_notes: [],
      tags: [],
    } as unknown as Member
  }, [profile, user?.id, user?.name, user?.phone, user?.email])

  const member = liveMember

  // Rolling 7 days starting from today (in device local timezone)
  const days: DayOption[] = useMemo(() => {
    const list: DayOption[] = []
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    for (let i = 0; i < 7; i++) {
      const dateStr = localDateOffset(i)
      const d = parseLocalDate(dateStr)
      list.push({
        dateStr,
        name: i === 0 ? 'Today' : dayNames[d.getDay()],
        num: String(d.getDate()),
        isToday: i === 0,
      })
    }
    return list
  }, [])

  const [selectedDayIndex, setSelectedDayIndex] = useState(0)
  const selectedDateStr = days[selectedDayIndex]?.dateStr || toLocalDateStr()

  const [sessions, setSessions] = useState<ClassSession[]>([])
  const [weekBookedDates, setWeekBookedDates] = useState<string[]>([])
  const [loading, setLoading] = useState(false)

  const reloadSessions = useCallback(async () => {
    if (typeof window === 'undefined') return
    try {
      const startStr = days[0]?.dateStr || selectedDateStr
      const endStr = days[days.length - 1]?.dateStr || selectedDateStr
      const memberIdParam = member?.id || user?.id || ''
      const res = await fetch(
        `/api/classes?startDate=${startStr}&endDate=${endStr}&memberId=${encodeURIComponent(memberIdParam)}`,
        { cache: 'no-store' }
      )
      if (res.ok) {
        const data = await res.json()
        if (data.sessions && Array.isArray(data.sessions)) {
          const allWeek: ClassSession[] = data.sessions
          setSessions(allWeek.filter((s) => s.date === selectedDateStr))

          if (memberIdParam) {
            const bDates = new Set<string>()
            for (const s of allWeek) {
              if (
                s.bookings?.some(
                  (b) =>
                    b.memberId === memberIdParam &&
                    (b.status === 'confirmed' || b.status === 'waitlisted')
                )
              ) {
                bDates.add(s.date)
              }
            }
            setWeekBookedDates(Array.from(bDates))
          }
        }
      }
    } catch {
      // keep existing UI if offline
    }
  }, [selectedDateStr, member?.id, user?.id, days])

  useEffect(() => {
    reloadSessions()
  }, [reloadSessions])

  useRealtimeSync({
    tables: ['ClassSession', 'ClassBooking', 'Membership', 'Member'],
    localEvents: ['dna360_sessions_updated', 'dna360_memberportal_updated'],
    onSync: reloadSessions,
    enabled: Boolean(user?.id),
    channelKey: 'member_classes',
  })

  // Days with at least one active confirmed/waitlisted booking from Supabase
  const daysWithBookings = useMemo(() => new Set<string>(weekBookedDates), [weekBookedDates])

  const handleBook = async (session: ClassSession) => {
    const memberId = member?.id || user?.id
    if (!memberId) {
      toast.error('Please log in as a member to book a class.')
      return
    }

    setLoading(true)
    try {
      const ent = evaluateClassPackageEntitlement(member, session)
      const apiRes = await fetch('/api/classes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          memberId,
          ...(ent.badge === 'Uses Adjustment Credit' ? { useAdjustmentCredit: true } : {}),
        }),
      })
      const dbResData = await apiRes.json().catch(() => ({}))
      if (!apiRes.ok) {
        toast.error('Booking failed', {
          description: dbResData?.error || 'Unable to book session.',
        })
        return
      }

      const isWaitlisted = dbResData?.status === 'waitlisted' || dbResData?.isWaitlisted
      const waitPos = dbResData?.booking?.waitlistPosition ?? 1

      if (isWaitlisted) {
        toast.info(`Added to waitlist for ${session.title}`, {
          description: `Position #${waitPos}. You'll be auto-promoted if a spot opens up.`,
        })
      } else {
        toast.success(`Booked ${session.title}!`, {
          description: `${formatTime12h(session.startTime)} · ${session.studioName}`,
        })
      }
      await Promise.all([reloadSessions(), refreshProfile()])
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('dna360_sessions_updated'))
      }
    } catch {
      toast.error('Booking failed', { description: 'Network error while booking class.' })
    } finally {
      setLoading(false)
    }
  }

  const handleCancel = async (session: ClassSession, bookingId: string) => {
    const memberId = member?.id || user?.id
    if (!memberId) return
    setLoading(true)
    try {
      const apiRes = await fetch('/api/classes', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          memberId,
          bookingId,
        }),
      })
      const errData = await apiRes.json().catch(() => ({}))
      if (!apiRes.ok) {
        toast.error('Cancellation failed', {
          description: errData?.error || 'Cannot cancel booking.',
        })
        return
      }

      toast.info(`Cancelled booking for ${session.title}`)
      await Promise.all([reloadSessions(), refreshProfile()])
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('dna360_sessions_updated'))
      }
    } catch {
      toast.error('Cancellation failed', { description: 'Network error while cancelling.' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="w-full max-w-5xl mx-auto pt-1 pb-28 px-4 select-none">
      {/* Header */}
      <div className="member-hdr flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/m"
            className="w-9 h-9 rounded-full bg-[#111726]/90 border border-white/[0.10] flex items-center justify-center text-white hover:border-[#38BDF8] transition-colors shrink-0"
            aria-label="Back to Member Home"
          >
            <ChevronLeft className="w-4 h-4" />
          </Link>
          <div className="min-w-0">
            <p className="hi">Book a</p>
            <h1 className="nm text-2xl sm:text-3xl text-white">Class</h1>
          </div>
        </div>
        <div className="member-icbtn shrink-0" title="Live Schedule">
          <Calendar className="w-[18px] h-[18px] stroke-current" />
        </div>
      </div>

      {/* Active Package Entitlement Banner */}
      {member && (
        <div className="mb-3 px-3.5 py-2.5 rounded-2xl bg-[#0E131F]/90 border border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <span className="text-[10.5px] uppercase tracking-wider text-[#94A3B8] font-bold block">
              Your Package Entitlement
            </span>
            <span className="font-bold text-white truncate block">
              {member.active_memberships?.[0]?.product_name || 'No Active Package'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {member.active_memberships?.[0]?.expiry_date && (
              <span className="text-[11px] font-mono text-[#94A3B8]">
                Valid till {member.active_memberships[0].expiry_date}
              </span>
            )}
            <span
              className={cn(
                'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border',
                member.status === 'inactive' || member.status === 'blacklisted'
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                  : String(member.status) === 'frozen'
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                    : member.status === 'grace_period'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
              )}
            >
              {member.status === 'inactive' ? 'Expired' : member.status.replace('_', ' ')}
            </span>
          </div>
        </div>
      )}

      {/* Week Day Pill Selector (Live, Dynamic Dates) */}
      <div className="member-week max-w-md mx-auto sm:max-w-none">
        {days.map((d, idx) => (
          <div
            key={d.dateStr}
            onClick={() => setSelectedDayIndex(idx)}
            className={cn(
              'member-day',
              daysWithBookings.has(d.dateStr) && 'dot',
              selectedDayIndex === idx && 'sel'
            )}
          >
            <p className="dn">{d.name}</p>
            <p className="dd">{d.num}</p>
          </div>
        ))}
      </div>

      {/* Class Schedule Grid */}
      {sessions.length === 0 ? (
        <div className="p-8 my-6 text-center rounded-2xl bg-[#0E131F]/70 border border-white/[0.08] backdrop-blur-md max-w-md mx-auto">
          <p className="text-sm font-semibold text-white/90">No classes scheduled</p>
          <p className="text-xs text-[var(--ink-3)] mt-1">
            There are no studio classes scheduled for this date.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 mt-2">
          {sessions.map((session) => {
            const capacity = session.capacity ?? 20
            const spotsLeft = Math.max(0, capacity - session.bookedCount)
            const isFull = session.bookedCount >= capacity
            const myBooking = member
              ? session.bookings.find(
                  (b) =>
                    b.memberId === member.id &&
                    (b.status === 'confirmed' || b.status === 'waitlisted')
                )
              : undefined

            const isBooked = myBooking?.status === 'confirmed'
            const isWaitlisted = myBooking?.status === 'waitlisted'

            const isPast =
              sessionStartDate(session.date, session.startTime).getTime() <= Date.now()
            const windowOpen = isBookingWindowOpen(session.date)
            const entitlement = evaluateClassPackageEntitlement(member, session)

            return (
              <div
                key={session.id}
                className={cn(
                  'member-cls flex flex-col justify-between transition-all duration-200 min-w-0',
                  isBooked &&
                    'border-[rgba(77,141,255,0.45)] bg-[rgba(77,141,255,0.04)] shadow-[0_8px_24px_rgba(30,64,175,0.15)]',
                  isWaitlisted &&
                    'border-[rgba(251,191,36,0.45)] bg-[rgba(251,191,36,0.04)] shadow-[0_8px_24px_rgba(251,191,36,0.12)]'
                )}
              >
                <div className="member-cls-top flex items-start justify-between gap-3 min-w-0">
                  <div className="min-w-0 flex-1">
                    <p className="member-cls-t truncate">{session.title}</p>
                    <p className="member-cls-s truncate">
                      {session.instructorName} · {session.studioName} · {session.durationMinutes} min
                    </p>
                    {entitlement.badge && (
                      <span
                        className={cn(
                          'inline-block mt-1 px-2 py-0.5 rounded text-[10px] font-bold tracking-wide',
                          entitlement.allowed
                            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25'
                            : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                        )}
                      >
                        {entitlement.badge}
                      </span>
                    )}
                  </div>
                  <span className="member-cls-time shrink-0">
                    {formatTime12h(session.startTime)}
                  </span>
                </div>

                <div className="member-cls-bot flex items-center justify-between gap-3 min-w-0">
                  <div className="min-w-0 flex-1">
                    {isBooked ? (
                      <span className="member-pill member-p-blue shrink-0">BOOKED</span>
                    ) : isWaitlisted ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-400 border border-amber-500/30">
                        WAITLIST #{myBooking.waitlistPosition ?? 1}
                      </span>
                    ) : !entitlement.allowed ? (
                      <span className="member-spots text-rose-300/90 truncate block">
                        {entitlement.reason}
                      </span>
                    ) : isPast ? (
                      <span className="member-spots text-[var(--ink-3)] truncate block">
                        Class ended
                      </span>
                    ) : !windowOpen ? (
                      <span className="member-spots text-cyan-400/80 truncate block">
                        Booking opens 1 day prior
                      </span>
                    ) : !isFull ? (
                      <span className="member-spots truncate block">
                        {spotsLeft} of {capacity} spots left
                      </span>
                    ) : (
                      <span className="member-spots text-[#FBBF24] truncate block">
                        Full · {session.waitlistCount} on waitlist
                      </span>
                    )}
                  </div>

                  <div className="shrink-0">
                    {myBooking ? (
                      <button
                        onClick={() => handleCancel(session, myBooking.id)}
                        disabled={loading}
                        className="member-bk ghost"
                      >
                        Cancel
                      </button>
                    ) : !entitlement.allowed ? (
                      <button
                        onClick={() => {
                          if (typeof window !== 'undefined') {
                            window.dispatchEvent(new CustomEvent('dna:open-upgrade'))
                          } else {
                            toast.error('Package Upgrade Required', { description: entitlement.reason })
                          }
                        }}
                        className="member-bk opacity-85 hover:opacity-100"
                      >
                        Upgrade
                      </button>
                    ) : isPast ? (
                      <button disabled className="member-bk opacity-40 cursor-not-allowed">
                        Closed
                      </button>
                    ) : !windowOpen ? (
                      <button disabled className="member-bk opacity-40 cursor-not-allowed">
                        Locked
                      </button>
                    ) : !isFull ? (
                      <button
                        onClick={() => handleBook(session)}
                        disabled={loading}
                        className="member-bk"
                      >
                        Book
                      </button>
                    ) : session.waitlistCount < (session.maxWaitlist ?? 5) ? (
                      <button
                        onClick={() => handleBook(session)}
                        disabled={loading}
                        className="member-bk full"
                      >
                        Join waitlist
                      </button>
                    ) : (
                      <button disabled className="member-bk full opacity-50 cursor-not-allowed">
                        Full
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
