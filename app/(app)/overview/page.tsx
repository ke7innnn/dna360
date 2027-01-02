'use client'

import React, { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  TrendingUp, Download, Receipt, Users, AlertTriangle,
  Clock, ShieldAlert, FileSignature, ArrowUpRight,
  ChevronRight, Calendar, Sparkles, Lock, ShieldCheck,
  CreditCard, Dumbbell, ShoppingBag, Zap, Check, ArrowRight,
  ChevronDown, Cake,
} from 'lucide-react'
import Button from '@/components/app/ui/button'
import MemberOnboardingModal from '@/components/app/members/MemberOnboardingModal'
import MembershipStatusReportGraph from '@/components/app/overview/MembershipStatusReportGraph'
import BirthdayReminderModal, { getTodaysBirthdays } from '@/components/app/overview/BirthdayReminderModal'
import ExpiryExplorerModal, { type ExpiryFilterPeriod } from '@/components/app/overview/ExpiryExplorerModal'
import TodayPendingFollowups from '@/components/app/overview/TodayPendingFollowups'
import TargetAchievementChart from '@/components/app/analytics/TargetAchievementChart'
import CreateInvoiceModal from '@/components/app/billing/CreateInvoiceModal'
import { useAuth } from '@/context/AuthContext'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { getSystemMetrics } from '@/lib/metrics'
import { getStoredMembers } from '@/lib/members'
import { getAccessLogs, syncAccessLogsFromRemote } from '@/lib/attendance'
import { getStoredInvoices } from '@/lib/billing'
import { getStoredPosSales } from '@/lib/frontdesk'
import { getRevenueMix } from '@/lib/analytics'
import { formatINR } from '@/lib/gst'
import { toLocalDateStr, localDateOffset, parseLocalDate } from '@/lib/dates'
import {
  resolveEffectiveMembershipValueMinor,
  isPersonalTrainingMembership,
} from '@/lib/plan-pricing'
import { PRODUCTION_STAFF_COUNT } from '@/lib/auth-client'
import { logAuditEvent } from '@/lib/audit'
import { toast } from '@/components/app/ui/toast'

export default function FloorOverviewPage() {
  const router = useRouter()
  const { user, can, canRevenue } = useAuth()
  const [metrics, setMetrics] = useState(getSystemMetrics())
  const [livePtDoneToday, setLivePtDoneToday] = useState(0)
  const [liveClassFillRate, setLiveClassFillRate] = useState(0)
  const [remoteMembers, setRemoteMembers] = useState<any[]>([])
  const [remoteInvoices, setRemoteInvoices] = useState<any[]>([])
  const [liveRevenue, setLiveRevenue] = useState<any | null>(null)
  const [ptDatesSet, setPtDatesSet] = useState<Set<string>>(() => new Set())
  const [refreshTick, setRefreshTick] = useState(0)

  const syncOverviewRemote = React.useCallback(() => {
    setMetrics(getSystemMetrics())
    setRefreshTick((t) => t + 1)
    syncAccessLogsFromRemote()
      .then(() => setRefreshTick((t) => t + 1))
      .catch(() => {})

    fetch('/api/members?limit=2000')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data?.members)) setRemoteMembers(data.members)
      })
      .catch(() => {})

    if (can('billing.view') || canRevenue) {
      fetch('/api/members?includeInvoices=true')
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (Array.isArray(data?.invoices)) setRemoteInvoices(data.invoices)
        })
        .catch(() => {})
    }

    if (canRevenue) {
      fetch('/api/revenue', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && typeof data.collectionsMinor === 'number') setLiveRevenue(data)
        })
        .catch(() => {})
    }

    const todayIst = toLocalDateStr()
    fetch(`/api/classes?startDate=${todayIst}&endDate=${todayIst}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.sessions && Array.isArray(data.sessions) && data.sessions.length > 0) {
          const totalCap = data.sessions.reduce((acc: number, s: any) => acc + (s.capacity || 20), 0)
          const totalBooked = data.sessions.reduce((acc: number, s: any) => acc + (s.bookedCount || 0), 0)
          if (totalCap > 0) {
            setLiveClassFillRate(Math.min(100, Math.round((totalBooked / totalCap) * 100)))
          }
        } else {
          setLiveClassFillRate(0)
        }
      })
      .catch(() => {})

    fetch(`/api/pt-ledger?month=${todayIst.slice(0, 7)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.logs && Array.isArray(data.logs)) {
          const dates = new Set<string>()
          let todayDone = 0
          for (const l of data.logs) {
            const raw = String(l.date || l.sessionDate || l.trialDate || l.createdAt || '')
            const dStr = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : raw ? toLocalDateStr(new Date(raw)) : ''
            if (dStr) dates.add(dStr)
            if (dStr === todayIst) todayDone++
          }
          setPtDatesSet(dates)
          setLivePtDoneToday(todayDone)
        }
      })
      .catch(() => {})
  }, [can, canRevenue])

  useEffect(() => {
    syncOverviewRemote()
  }, [syncOverviewRemote])

  useRealtimeSync({
    tables: ['Member', 'Membership', 'Invoice', 'Payment', 'PTSessionLog', 'ClassBooking', 'CoachNote'],
    onSync: syncOverviewRemote,
    localEvents: [
      'dna360_members_updated',
      'dna360_access_logs_updated',
      'dna360_attendance_updated',
      'dna360_frontdesk_updated',
      'dna360_invoices_updated',
    ],
    channelKey: 'admin_overview',
  })

  const [selectedPeriod, setSelectedPeriod] = useState('This month')

  // Live computed operational & financial figures (100% IST, zero dummy fallbacks)
  const liveOverviewStats = React.useMemo(() => {
    const todayStr = toLocalDateStr()
    const monthPrefix = todayStr.slice(0, 7)
    const weekStartStr = localDateOffset(-6)
    const members = remoteMembers.length > 0 ? remoteMembers : getStoredMembers()
    const logs = getAccessLogs()
    const invoices = remoteInvoices.length > 0 ? remoteInvoices : getStoredInvoices()
    const posSales = getStoredPosSales()
    const localRevMix = getRevenueMix()

    // Authoritative Member Counts (computed directly from live remoteMembers when available!)
    const totalMembersCount = members.length
    const activeOnlyCount = members.filter((m) => m.status === 'active').length
    const expiringOnlyCount = members.filter((m) => m.status === 'expiring_soon').length
    const validMembersCount = activeOnlyCount + expiringOnlyCount

    // 1. Birthdays today (exact DOB month & day match)
    const todayBirthdays = getTodaysBirthdays(members)

    // 2. Period Collection (Invoice paid + un-invoiced POS sales, respects selectedPeriod!)
    const inPeriod = (dateStr: string) => {
      if (selectedPeriod === 'Today') return dateStr === todayStr
      if (selectedPeriod === 'This week') return dateStr >= weekStartStr && dateStr <= todayStr
      return dateStr.startsWith(monthPrefix)
    }
    const invoiceNumbers = new Set(invoices.map((inv) => inv.invoiceNumber).filter(Boolean))
    const periodInvoices = invoices.filter((inv) => inv.status !== 'void' && inPeriod(String(inv.issueDate || '')))
    const periodInvoicePaidMinor = periodInvoices.reduce((acc, inv) => acc + Number(inv.paidAmountMinor || 0), 0)
    const periodPosMinor = posSales
      .filter((s) => inPeriod(toLocalDateStr(new Date(s.timestamp))) && (!s.receiptNumber || !invoiceNumbers.has(s.receiptNumber)))
      .reduce((acc, s) => acc + (s.totalMinor || 0), 0)
    const todayCollectionMinor = periodInvoicePaidMinor + periodPosMinor
    const todaysInvoicePaidMinor = periodInvoicePaidMinor
    const todaysPosMinor = periodPosMinor

    // 3. Upcoming Renewals (Expiring Soon + Grace Period members — canonical tariff when amount_paid is 0!)
    const upcomingRenewalMembers = members.filter(
      (m) => m.status === 'expiring_soon' || m.status === 'grace_period'
    )
    const upcomingRenewalsMinor = upcomingRenewalMembers.reduce((acc, m) => {
      const ms = m.active_memberships?.[0]
      return acc + (ms ? resolveEffectiveMembershipValueMinor(ms).amountMinor : 0)
    }, 0)

    // 4. Expiring Today (exact expiry_date === todayStr)
    const expiringTodayMembers = members.filter(
      (m) => m.active_memberships?.[0]?.expiry_date === todayStr
    )
    const expiringTodayMinor = expiringTodayMembers.reduce((acc, m) => {
      const ms = m.active_memberships?.[0]
      return acc + (ms ? resolveEffectiveMembershipValueMinor(ms).amountMinor : 0)
    }, 0)

    // 5. Door Access / Check-ins Today (IST, excluding exit check-outs)
    const todaysLogs = logs.filter((l) => toLocalDateStr(new Date(l.timestamp)) === todayStr)
    const grantedTodayCount = todaysLogs.filter(
      (l) =>
        !String(l.reason || '').toLowerCase().includes('exit check-out') &&
        (l.decision === 'GRANTED' || l.decision === 'GRANTED_GRACE_PERIOD' || l.decision === 'MANUAL_OVERRIDE')
    ).length
    const deniedTodayCount = todaysLogs.filter((l) => l.decision.startsWith('DENIED')).length

    // 6. Needs Attention counts
    const sevenDaysFromNowStr = localDateOffset(7)
    const expiringThisWeekCount = members.filter((m) => {
      const exp = m.active_memberships?.[0]?.expiry_date
      return exp && exp >= todayStr && exp <= sevenDaysFromNowStr
    }).length

    const graceMembers = members.filter((m) => m.status === 'grace_period')
    const unpaidInvoices = invoices.filter((inv) => Number(inv.dueAmountMinor || 0) > 0 && inv.status !== 'void')
    const unpaidCount = unpaidInvoices.length + graceMembers.length
    const unpaidAmountMinor =
      unpaidInvoices.reduce((acc, inv) => acc + Number(inv.dueAmountMinor || 0), 0) +
      graceMembers.reduce((acc, m) => {
        const ms = m.active_memberships?.[0]
        return acc + (ms ? resolveEffectiveMembershipValueMinor(ms).amountMinor : 0)
      }, 0)

    const todayMs = parseLocalDate(todayStr).getTime()
    const fourteenDaysAgoMs = todayMs - 14 * 86400000
    const doorLaunchMs = parseLocalDate('2026-12-30').getTime()
    const noCheckin14DaysCount = members.filter((m) => {
      if (m.status !== 'active') return false
      if (!m.last_visit_at) {
        // Do not flood Needs Attention with 581 newly imported members before first 14 days post-cutover
        return todayMs - doorLaunchMs >= 14 * 86400000
      }
      return new Date(m.last_visit_at).getTime() < fourteenDaysAgoMs
    }).length

    // Revenue Mix: prefer authoritative /api/revenue mix (MTD invoices or Active Membership Book)
    const apiMix = liveRevenue?.portfolio?.revenueMix
    const revenueMixSource: 'invoices' | 'portfolio' = apiMix?.source || 'invoices'
    const membershipRevMinor = apiMix ? apiMix.membershipMinor : Math.round((metrics.collectionsMtdMinor * localRevMix.membershipPct) / 100)
    const ptRevMinor = apiMix ? apiMix.ptMinor : Math.round((metrics.collectionsMtdMinor * localRevMix.ptPct) / 100)
    const membershipPct = apiMix ? apiMix.membershipPct : localRevMix.membershipPct
    const ptPct = apiMix ? apiMix.ptPct : localRevMix.ptPct
    const activePortfolioValueMinor = liveRevenue?.portfolio?.activePortfolioValueMinor || 0
    const mrrMinor = liveRevenue?.portfolio?.mrrMinor || 0

    // Real PT clients only (exclude Fitzone, Pilates, Spinning, Massage!)
    const activePtClientsCount = members.filter((m) =>
      m.active_memberships?.some((ms: any) => isPersonalTrainingMembership(ms))
    ).length

    // 7. Real activity analytics from door logs (IST month calendar, weekly bars, peak hour)
    const granted = logs.filter(
      (l) =>
        !String(l.reason || '').toLowerCase().includes('exit check-out') &&
        (l.decision === 'GRANTED' || l.decision === 'GRANTED_GRACE_PERIOD' || l.decision === 'MANUAL_OVERRIDE')
    )
    const checkinDates = new Set(
      granted.map((l) => toLocalDateStr(new Date(l.timestamp))).filter((d) => d.startsWith(monthPrefix))
    )
    const hourBuckets: Record<number, number> = {}
    const dowBuckets: Record<number, number> = {}
    const perDay: Record<string, number> = {}
    for (const l of granted) {
      const dt = new Date(l.timestamp)
      const istHour = new Date(dt.getTime() + 330 * 60 * 1000).getUTCHours()
      const istDow = new Date(dt.getTime() + 330 * 60 * 1000).getUTCDay()
      hourBuckets[istHour] = (hourBuckets[istHour] || 0) + 1
      dowBuckets[istDow] = (dowBuckets[istDow] || 0) + 1
      const k = toLocalDateStr(dt)
      perDay[k] = (perDay[k] || 0) + 1
    }
    const topHourEntry = Object.entries(hourBuckets).sort((a, b) => b[1] - a[1])[0]
    const topDowEntry = Object.entries(dowBuckets).sort((a, b) => b[1] - a[1])[0]
    const fmtHour = (h: number) => {
      const next = (h + 1) % 24
      const fmt = (hr: number) => `${hr % 12 === 0 ? 12 : hr % 12}${hr >= 12 ? 'pm' : 'am'}`
      return `${fmt(h)}–${fmt(next)}`
    }
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const activeDays = Object.keys(perDay).length
    const avgDaily = activeDays > 0 ? Math.round(granted.length / activeDays) : 0
    const jsToday = parseLocalDate(todayStr)
    const istDay = new Date(jsToday.getTime() + 330 * 60 * 1000).getUTCDay()
    const mondayOffset = (istDay + 6) % 7
    const weekCounts = (weeksBack: number) =>
      [0, 1, 2, 3, 4, 5, 6].map((i) => {
        const key = localDateOffset(-mondayOffset - weeksBack * 7 + i)
        return perDay[key] || 0
      })
    const thisWeek = weekCounts(0)
    const lastWeek = weekCounts(1)

    return {
      totalMembersCount,
      activeOnlyCount,
      expiringOnlyCount,
      validMembersCount,
      checkinDates,
      peakHourLabel: topHourEntry ? fmtHour(Number(topHourEntry[0])) : '—',
      busiestDayLabel: topDowEntry ? dayNames[Number(topDowEntry[0])] : '—',
      avgDaily,
      thisWeek,
      lastWeek,
      todayBirthdaysCount: todayBirthdays.length,
      todayCollectionMinor,
      todaysInvoicePaidMinor,
      todaysPosMinor,
      upcomingRenewalsCount: upcomingRenewalMembers.length,
      upcomingRenewalsMinor,
      expiringTodayCount: expiringTodayMembers.length,
      expiringTodayMinor,
      grantedTodayCount,
      deniedTodayCount,
      expiringThisWeekCount,
      unpaidCount,
      unpaidAmountMinor,
      noCheckin14DaysCount,
      membershipRevMinor,
      membershipPct,
      ptRevMinor,
      ptPct,
      revenueMixSource,
      activePortfolioValueMinor,
      mrrMinor,
      activePtClientsCount,
      staffCount: PRODUCTION_STAFF_COUNT,
    }
  }, [metrics, refreshTick, remoteMembers, remoteInvoices, liveRevenue, selectedPeriod])

  const attentionTotal =
    liveOverviewStats.expiringThisWeekCount +
    liveOverviewStats.unpaidCount +
    liveOverviewStats.noCheckin14DaysCount

  const isMember = user?.type === 'MEMBER' || String(user?.role?.slug).toLowerCase() === 'member'

  // Guard: Members belong exclusively to the mobile member app (/m)
  useEffect(() => {
    if (isMember) {
      router.replace('/m')
    }
  }, [isMember, router])

  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [currentTime, setCurrentTime] = useState('')
  
  // Modals for new requirements
  const [birthdayModalOpen, setBirthdayModalOpen] = useState(false)
  const [expiryModalOpen, setExpiryModalOpen] = useState(false)
  const [expiryModalMode, setExpiryModalMode] = useState<ExpiryFilterPeriod>('today')
  const [createInvoiceOpen, setCreateInvoiceOpen] = useState(false)
  const [selectedMemberIdForInvoice, setSelectedMemberIdForInvoice] = useState<string | undefined>(undefined)

  // Live timestamp formatting (1s real-time tick) — MUST run unconditionally before early return
  useEffect(() => {
    const updateTime = () => {
      const now = new Date()
      const dayName = now.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase()
      const dayNum = now.getDate()
      const monthName = now.toLocaleDateString('en-US', { month: 'long' }).toUpperCase()
      const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })
      setCurrentTime(`POWAI · ${dayName} ${dayNum} ${monthName} · ${timeStr}`)
    }
    updateTime()
    const timer = setInterval(updateTime, 1000)
    return () => clearInterval(timer)
  }, [])

  // Days in current calendar month for the Month Activity calendar
  const calendarDays = React.useMemo(() => {
    const now = new Date()
    const year = now.getFullYear()
    const month = now.getMonth()
    const todayNum = now.getDate()

    // Monday-indexed day of week: 0=Mon, ..., 6=Sun
    const firstDay = new Date(year, month, 1).getDay()
    const startOffset = (firstDay + 6) % 7

    const daysInPrevMonth = new Date(year, month, 0).getDate()
    const daysInCurrMonth = new Date(year, month + 1, 0).getDate()

    const days: { day: number; isMute?: boolean; isToday?: boolean; hasCheckin?: boolean; hasPT?: boolean }[] = []

    // Previous month trailing days
    for (let i = startOffset - 1; i >= 0; i--) {
      days.push({
        day: daysInPrevMonth - i,
        isMute: true,
        hasCheckin: false,
        hasPT: false,
      })
    }

    // Current month days
    for (let d = 1; d <= daysInCurrMonth; d++) {
      const dateKey = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
      const isToday = d === todayNum
      days.push({
        day: d,
        isToday,
        hasCheckin: liveOverviewStats.checkinDates.has(dateKey),
        hasPT: ptDatesSet.has(dateKey),
      })
    }

    // Trailing days of next month
    const remaining = (7 - (days.length % 7)) % 7
    for (let d = 1; d <= remaining; d++) {
      days.push({
        day: d,
        isMute: true,
        hasCheckin: false,
        hasPT: false,
      })
    }

    return days
  }, [liveOverviewStats, ptDatesSet])

  // Weekly bar comparison: This week vs Last week
  const weekMax = Math.max(1, ...liveOverviewStats.thisWeek, ...liveOverviewStats.lastWeek)
  const weeklyData = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, i) => ({
    day,
    ghostHeight: Math.round((liveOverviewStats.lastWeek[i] / weekMax) * 90),
    fillHeight: Math.round((liveOverviewStats.thisWeek[i] / weekMax) * 90),
  }))

  if (isMember) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#05070E]">
        <div className="w-7 h-7 border-2 border-[#38BDF8] border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  return (
    <div className="space-y-4 max-w-[1340px] mx-auto pb-14">
      {/* ─── Topbar ─── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl sm:text-4xl font-normal text-white font-serif tracking-tight">
            Floor overview
          </h1>
          <p className="font-data text-[10.5px] text-[var(--ink-3)] tracking-[0.14em] uppercase mt-1">
            {currentTime}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Birthday Reminder Quick Chip */}
          <button
            onClick={() => setBirthdayModalOpen(true)}
            className="console-chip flex items-center gap-1.5 text-rose-300 border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 transition-all cursor-pointer"
            title="Today's Birthday Reminders"
          >
            <Cake className="w-3.5 h-3.5 text-rose-400" />
            <span className="font-semibold">Birthdays ({liveOverviewStats.todayBirthdaysCount})</span>
          </button>

          {/* Expiry Explorer Quick Chip */}
          <button
            onClick={() => {
              setExpiryModalMode('month')
              setExpiryModalOpen(true)
            }}
            className="console-chip flex items-center gap-1.5 text-[#38BDF8] border-[#38BDF8]/30 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 transition-all cursor-pointer"
            title="Expiry & Renewal Explorer"
          >
            <Calendar className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span className="font-semibold">Expiry Explorer</span>
          </button>

          <div className="relative group">
            <button
              type="button"
              onClick={() => {
                const modes = ['This month', 'This week', 'Today']
                const next = modes[(modes.indexOf(selectedPeriod) + 1) % modes.length]
                setSelectedPeriod(next)
              }}
              className="console-chip flex items-center gap-1.5 cursor-pointer"
            >
              <span>{selectedPeriod}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--ink-3)]" />
            </button>
          </div>

          <button
            onClick={() => setOnboardingOpen(true)}
            className="console-chip solid flex items-center gap-1.5 hover:brightness-110 active:scale-95 transition-all cursor-pointer"
          >
            Add member
          </button>
        </div>
      </div>

      {/* ─── 6 Stat Executive Financial & Operational Strip ─── */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {/* Stat 1: Period Collection */}
        <div className="p-3.5 rounded-xl bg-[var(--surface)] border border-[var(--line)] space-y-1">
          <p className="eyebrow text-[9px] text-emerald-400 tracking-wider font-data uppercase font-bold">
            {selectedPeriod.toUpperCase()} COLLECTION
          </p>
          <p className="v text-2xl font-bold text-white font-data tabular-nums">
            {canRevenue ? formatINR(liveOverviewStats.todayCollectionMinor) : '••••••'}
          </p>
          <p className="d text-[11px] text-[var(--ink-3)] font-data">
            {canRevenue ? formatINR(liveOverviewStats.todaysInvoicePaidMinor) + ' invoices · ' + formatINR(liveOverviewStats.todaysPosMinor) + ' POS' : 'Restricted to Finance / Owner'}
          </p>
        </div>

        {/* Stat 2: Upcoming Renewal Collection (30d + Grace) */}
        <div className="p-3.5 rounded-xl bg-[var(--surface)] border border-[var(--line)] space-y-1">
          <p className="eyebrow text-[9px] text-[#38BDF8] tracking-wider font-data uppercase font-bold">
            RENEWALS (30D + GRACE)
          </p>
          <p className="v text-2xl font-bold text-white font-data tabular-nums">
            {canRevenue ? formatINR(liveOverviewStats.upcomingRenewalsMinor) : liveOverviewStats.upcomingRenewalsCount + ' Due'}
          </p>
          <p className="d text-[11px] text-[#38BDF8] font-data">{liveOverviewStats.upcomingRenewalsCount} renewals in pipeline</p>
        </div>

        {/* Stat 3: Same-Day Expiries */}
        <div
          onClick={() => {
            setExpiryModalMode('today')
            setExpiryModalOpen(true)
          }}
          className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-1 cursor-pointer hover:border-amber-400 transition-all group"
        >
          <div className="flex items-center justify-between">
            <p className="eyebrow text-[9px] text-amber-300 tracking-wider font-data uppercase font-bold">
              EXPIRING TODAY
            </p>
            <Clock className="w-3.5 h-3.5 text-amber-400 group-hover:scale-110 transition-transform" />
          </div>
          <p className="v text-2xl font-bold text-amber-200 font-data tabular-nums">{liveOverviewStats.expiringTodayCount} Members</p>
          <p className="d text-[11px] text-amber-300/80 font-data underline decoration-dotted">
            {canRevenue ? formatINR(liveOverviewStats.expiringTodayMinor) + ' at risk · ' : ''}View list &rarr;
          </p>
        </div>

        {/* Stat 4: Today's Birthdays */}
        <div
          onClick={() => setBirthdayModalOpen(true)}
          className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 space-y-1 cursor-pointer hover:border-rose-400 transition-all group"
        >
          <div className="flex items-center justify-between">
            <p className="eyebrow text-[9px] text-rose-300 tracking-wider font-data uppercase font-bold">
              BIRTHDAYS TODAY
            </p>
            <Cake className="w-3.5 h-3.5 text-rose-400 group-hover:scale-110 transition-transform" />
          </div>
          <p className="v text-2xl font-bold text-rose-200 font-data tabular-nums">{liveOverviewStats.todayBirthdaysCount} Celebrants</p>
          <p className="d text-[11px] text-rose-300/80 font-data underline decoration-dotted">
            Send WhatsApp wishes &rarr;
          </p>
        </div>

        {/* Stat 5: Checked In Today */}
        <div className="p-3.5 rounded-xl bg-[var(--surface)] border border-[var(--line)] space-y-1">
          <p className="eyebrow text-[9px] text-[var(--ink-3)] tracking-wider font-data uppercase">
            CHECKED IN TODAY
          </p>
          <p className="v text-2xl font-bold text-white font-data tabular-nums">{liveOverviewStats.grantedTodayCount}</p>
          <p className="d text-[var(--ink-3)] font-data text-[11px]">{liveOverviewStats.deniedTodayCount} denied today</p>
        </div>

        {/* Stat 6: Active Members (Strictly from live Postgres members!) */}
        <div className="p-3.5 rounded-xl bg-[var(--surface)] border border-[var(--line)] space-y-1">
          <p className="eyebrow text-[9px] text-[var(--ink-3)] tracking-wider font-data uppercase">
            ACTIVE MEMBERS
          </p>
          <p className="v text-2xl font-bold text-white font-data tabular-nums">{liveOverviewStats.validMembersCount}</p>
          <p className="d text-[var(--ink-3)] font-data text-[11px]">
            {liveOverviewStats.activeOnlyCount} active · {liveOverviewStats.expiringOnlyCount} expiring · of {liveOverviewStats.totalMembersCount}
          </p>
        </div>
      </div>

      {/* ─── Bento Layout: 400px | 1fr | 250px ─── */}
      <div className="console-bento">
        {/* ─── LEFT COLUMN: Month Activity (400px) ─── */}
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-card)] p-5 space-y-4">
          <div className="flex items-start justify-between">
            <h3 className="text-xl sm:text-2xl font-normal text-white font-display tracking-tight">
              Month activity
            </h3>
            <Link href="/attendance">
              <ArrowUpRight className="w-4 h-4 text-[var(--ink-3)] hover:text-white transition-colors cursor-pointer" />
            </Link>
          </div>

          {/* Month Calendar */}
          <div>
            <div className="console-cal">
              <span className="wd">Mo</span>
              <span className="wd">Tu</span>
              <span className="wd">We</span>
              <span className="wd">Th</span>
              <span className="wd">Fr</span>
              <span className="wd">Sa</span>
              <span className="wd">Su</span>

              {calendarDays.map((c, idx) => (
                <div
                  key={idx}
                  className={`d ${c.isMute ? 'mute' : ''} ${c.isToday ? 'today' : ''}`}
                >
                  <span>{c.day}</span>
                  <div className="console-dots">
                    {c.hasCheckin && (
                      <i className="dr" style={c.isToday ? { background: '#FFFFFF' } : undefined} />
                    )}
                    {c.hasPT && (
                      <i className="dv" style={c.isToday ? { background: '#FFFFFF' } : undefined} />
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-4 mt-3 text-[10.5px] text-[var(--ink-3)]">
              <span className="flex items-center gap-1.5">
                <i className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] inline-block" /> Check-ins
              </span>
              <span className="flex items-center gap-1.5">
                <i className="w-1.5 h-1.5 rounded-full bg-[var(--blue)] inline-block" /> PT sessions
              </span>
            </div>
          </div>

          {/* Tri Stats */}
          <div className="console-tri">
            <div>
              <p className="l">Peak hour</p>
              <p className="v text-white font-display">{liveOverviewStats.peakHourLabel}</p>
            </div>
            <div>
              <p className="l">Avg. daily</p>
              <p className="v text-white font-display">{liveOverviewStats.avgDaily}</p>
            </div>
            <div>
              <p className="l">Busiest day</p>
              <p className="v text-white font-display">{liveOverviewStats.busiestDayLabel}</p>
            </div>
          </div>

          {/* Revenue Mix Progress Rows */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <p className="eyebrow text-[9px] text-[var(--ink-3)] tracking-wider font-data uppercase">
                {liveOverviewStats.revenueMixSource === 'invoices'
                  ? `REVENUE MIX · ${new Date().toLocaleDateString('en-US', { month: 'long' }).toUpperCase()}`
                  : 'ACTIVE MEMBERSHIP BOOK MIX'}
              </p>
              {canRevenue && liveOverviewStats.mrrMinor > 0 && (
                <span className="text-[10px] font-data text-emerald-400">
                  MRR {formatINR(liveOverviewStats.mrrMinor)}
                </span>
              )}
            </div>

            <div className="space-y-2">
              <div className="console-grow g1">
                <div className="console-grow-ic">
                  <CreditCard className="w-3.5 h-3.5 stroke-white" />
                </div>
                <div className="console-grow-t">
                  <b>Memberships</b>
                  <span className="text-white">{canRevenue ? formatINR(liveOverviewStats.membershipRevMinor) : '••••'}</span>
                </div>
                <span className="console-grow-p font-data text-white">{liveOverviewStats.membershipPct}%</span>
              </div>

              <div className="console-grow g2">
                <div className="console-grow-ic">
                  <Users className="w-3.5 h-3.5 stroke-white" />
                </div>
                <div className="console-grow-t">
                  <b>Personal training</b>
                  <span className="text-white">{canRevenue ? formatINR(liveOverviewStats.ptRevMinor) : '••••'}</span>
                </div>
                <span className="console-grow-p font-data text-white">{liveOverviewStats.ptPct}%</span>
              </div>
            </div>
          </div>
        </div>

        {/* ─── MIDDLE COLUMN: Needs Attention + This Week ─── */}
        <div className="space-y-4">
          {/* Needs Attention Card */}
          <div className="console-att">
            <div className="console-att-head">
              <div>
                <h3 className="text-white">Needs attention</h3>
                <p>
                  {attentionTotal} items are waiting on someone today. Cleared items drop off this list automatically.
                </p>
              </div>
              <span className="console-att-count">{attentionTotal}</span>
            </div>

            {/* Row 1: Memberships Expiring */}
            <div className="console-arow">
              <div className="console-arow-ic">
                <Clock className="w-3.5 h-3.5 stroke-[#38BDF8]" />
              </div>
              <div className="console-arow-t">
                <b className="text-white">Memberships expiring this week</b>
                <span>Review and contact before they lapse</span>
              </div>
              <span className="console-arow-n">{liveOverviewStats.expiringThisWeekCount}</span>
              <button
                onClick={() => router.push('/members?filter=expiring_soon')}
                className="console-arow-go"
              >
                Open
              </button>
            </div>

            {/* Row 2: Unpaid Dues */}
            <div className="console-arow">
              <div className="console-arow-ic">
                <AlertTriangle className="w-3.5 h-3.5 stroke-[var(--warn)]" />
              </div>
              <div className="console-arow-t">
                <b className="text-white">Unpaid dues &amp; grace-period members</b>
                <span>{canRevenue ? formatINR(liveOverviewStats.unpaidAmountMinor) + ' outstanding' : 'Restricted to Finance / Owner'}</span>
              </div>
              <span className="console-arow-n">{liveOverviewStats.unpaidCount}</span>
              <button
                onClick={() => router.push('/billing')}
                className="console-arow-go"
              >
                Open
              </button>
            </div>

            {/* Row 3: Churn Risk */}
            <div className="console-arow">
              <div className="console-arow-ic">
                <ActivityIcon className="w-3.5 h-3.5 stroke-[var(--violet)]" />
              </div>
              <div className="console-arow-t">
                <b className="text-white">No check-in in 14 days</b>
                <span>Churn risk · assign a call</span>
              </div>
              <span className="console-arow-n">{liveOverviewStats.noCheckin14DaysCount}</span>
              <button
                onClick={() => router.push('/attendance')}
                className="console-arow-go"
              >
                Open
              </button>
            </div>

            {/* Row 4: PT Sessions Awaiting Sign-off */}
            <div className="console-arow">
              <div className="console-arow-ic">
                <Check className="w-3.5 h-3.5 stroke-[var(--blue)]" />
              </div>
              <div className="console-arow-t">
                <b className="text-white">PT sessions logged today</b>
                <span>Logged by trainers in PT ledger</span>
              </div>
              <span className="console-arow-n">{livePtDoneToday}</span>
              <button
                onClick={() => router.push('/my-clients')}
                className="console-arow-go"
              >
                Open
              </button>
            </div>
          </div>

          {/* This Week Bar Chart Card */}
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-card)] p-5">
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="text-lg font-normal text-white font-display">
                This week
              </h3>
              <div className="console-chart-legend">
                <i /> Last week
              </div>
            </div>

            <div className="console-bars">
              {weeklyData.map((item) => (
                <div key={item.day} className="console-bcol">
                  <div
                    className="console-bghost"
                    style={{ height: `${item.ghostHeight}px` }}
                  />
                  <div
                    className="console-bfill"
                    style={{ height: `${item.fillHeight}px` }}
                  />
                  <span className="console-blab">{item.day}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ─── RIGHT COLUMN: 3 Mini Tiles (250px) ─── */}
        <div className="space-y-4">
          {/* Mini 1: PT Sessions Today */}
          <div className="console-mini">
            <div className="console-mini-ic">
              <Zap className="w-4 h-4 stroke-[var(--warn)]" />
            </div>
            <div>
              <p className="v text-white font-display">{livePtDoneToday}</p>
              <p className="l font-medium">PT sessions today</p>
              <p className="s">{liveOverviewStats.activePtClientsCount} active PT clients</p>
            </div>
          </div>

          {/* Mini 2: Class Fill Rate with Wave */}
          <div className="console-mini">
            <div className="console-mini-ic">
              <Calendar className="w-4 h-4 stroke-[var(--blue)]" />
            </div>
            <div>
              <p className="v text-white font-display">{liveClassFillRate}%</p>
              <p className="l font-medium">Class fill rate</p>
              <p className="s">Booked seats vs capacity</p>
            </div>
            <div className="console-wave" />
          </div>

          {/* Mini 3: Staff on Roster */}
          <div className="console-mini">
            <div className="console-mini-ic">
              <ActivityIcon className="w-4 h-4 stroke-[var(--ok)]" />
            </div>
            <div>
              <p className="v text-white font-display">{liveOverviewStats.staffCount}</p>
              <p className="l font-medium">Staff on roster</p>
              <p className="s">Active staff accounts</p>
            </div>
          </div>
        </div>
      </div>

      {/* ─── Today's Pending Follow-ups (Renewals, Fresh Enquiries, Trials Booked) ─── */}
      <TodayPendingFollowups
        className="mt-5"
        members={remoteMembers.length > 0 ? remoteMembers : undefined}
        onOpenRenewInvoice={(id) => {
          setSelectedMemberIdForInvoice(id)
          setCreateInvoiceOpen(true)
        }}
      />

      {/* ─── Target & Achievement: 12-Month Bar Graph & Current Month Pacing ─── */}
      {canRevenue && (
        <TargetAchievementChart
          className="mt-5"
          monthlyTrend={liveRevenue?.monthlyTrend}
          mrrMinor={liveRevenue?.portfolio?.mrrMinor}
          revenueTargets={liveRevenue?.revenueTargets}
        />
      )}

      {/* ─── Membership Status Report Graph ─── */}
      <MembershipStatusReportGraph
        className="mt-5"
        members={remoteMembers.length > 0 ? remoteMembers : undefined}
      />

      {/* ─── Modals ─── */}
      {/* Birthday Reminder Pop-up */}
      <BirthdayReminderModal
        open={birthdayModalOpen}
        onOpenChange={setBirthdayModalOpen}
        members={remoteMembers.length > 0 ? remoteMembers : undefined}
      />

      {/* Same-Day & Period Expiry Explorer Modal */}
      <ExpiryExplorerModal
        open={expiryModalOpen}
        onOpenChange={setExpiryModalOpen}
        initialMode={expiryModalMode}
        members={remoteMembers.length > 0 ? remoteMembers : undefined}
        onRenewMember={(id) => {
          setSelectedMemberIdForInvoice(id)
          setExpiryModalOpen(false)
          setCreateInvoiceOpen(true)
        }}
      />

      {/* Create / Renewal Invoice Modal */}
      <CreateInvoiceModal
        open={createInvoiceOpen}
        onOpenChange={setCreateInvoiceOpen}
        initialMemberId={selectedMemberIdForInvoice}
      />

      {/* Member Onboarding Modal */}
      <MemberOnboardingModal
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        onMemberCreated={() => {
          setOnboardingOpen(false)
          toast.success('Member onboarded successfully')
        }}
      />
    </div>
  )
}

function ActivityIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" strokeWidth={1.8} {...props}>
      <path d="M3 12h4l3 8 4-16 3 8h4" />
    </svg>
  )
}
