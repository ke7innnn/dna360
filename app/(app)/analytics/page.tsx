'use client'

import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { Download, Lock } from 'lucide-react'
import Button from '@/components/app/ui/button'
import Badge from '@/components/app/ui/badge'
import Card from '@/components/app/ui/glass-card'
import StrandMeter from '@/components/app/ui/StrandMeter'
import PageHeader from '@/components/app/ui/PageHeader'
import RenewalForecast from '@/components/app/overview/RenewalForecast'
import MembershipStatusReportGraph from '@/components/app/overview/MembershipStatusReportGraph'
import Breadcrumbs from '@/components/app/ui/Breadcrumbs'
import TargetAchievementChart from '@/components/app/analytics/TargetAchievementChart'
import ReportsCenter from '@/components/app/reports/ReportsCenter'
import { useAuth } from '@/context/AuthContext'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { getCohortData } from '@/lib/analytics'
import { getSystemMetrics } from '@/lib/metrics'
import { formatINR } from '@/lib/gst'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { toast } from '@/components/app/ui/toast'

export default function AnalyticsPage() {
  const { user, can, canRevenue } = useAuth()
  const todayStr = toLocalDateStr()
  const currentMonth = todayStr.slice(0, 7)
  const prevMonthDate = useMemo(() => {
    const [y, m] = currentMonth.split('-').map(Number)
    const d = new Date(y, m - 2, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }, [currentMonth])

  const [selectedPeriod, setSelectedPeriod] = useState<string>(currentMonth)
  const [liveRevenue, setLiveRevenue] = useState<any | null>(null)
  const [remoteMembers, setRemoteMembers] = useState<any[]>([])
  const [remoteInvoices, setRemoteInvoices] = useState<any[]>([])
  const baseMetrics = useMemo(() => getSystemMetrics(), [liveRevenue])

  const syncAnalytics = useCallback(async () => {
    if (!canRevenue) return
    try {
      const [revRes, memRes, invRes] = await Promise.all([
        fetch(`/api/revenue?period=${encodeURIComponent(selectedPeriod)}`, { cache: 'no-store' }),
        fetch('/api/members?limit=2000', { cache: 'no-store' }),
        fetch('/api/members?includeInvoices=true', { cache: 'no-store' }),
      ])
      if (revRes.ok) {
        const d = await revRes.json()
        if (typeof d?.collectionsMinor === 'number') setLiveRevenue(d)
      }
      if (memRes.ok) {
        const d = await memRes.json()
        if (Array.isArray(d?.members)) setRemoteMembers(d.members)
      }
      if (invRes.ok) {
        const d = await invRes.json()
        if (Array.isArray(d?.invoices)) setRemoteInvoices(d.invoices)
      }
    } catch {
      // keep previous live state when offline
    }
  }, [canRevenue, selectedPeriod])

  useEffect(() => {
    syncAnalytics()
  }, [syncAnalytics])

  useRealtimeSync({
    tables: ['Invoice', 'Payment', 'Member', 'Membership'],
    onSync: syncAnalytics,
    localEvents: ['dna360_invoices_updated', 'dna360_members_updated'],
    channelKey: 'analytics_revenue',
    enabled: canRevenue,
  })

  const portfolio = liveRevenue?.portfolio
  const collectionsMinor = liveRevenue?.collectionsMinor ?? baseMetrics.collectionsMtdMinor
  const recognisedMinor = liveRevenue?.recognisedRevenueMinor ?? baseMetrics.recognisedRevenueMtdMinor
  const deferredMinor = liveRevenue?.deferredRevenueMinor ?? baseMetrics.deferredRevenueBalanceMinor
  const gst = liveRevenue?.gst ?? {
    totalGstMinor: baseMetrics.gstLiabilityMinor,
    cgstMinor: baseMetrics.cgstMinor,
    sgstMinor: baseMetrics.sgstMinor,
    taxableMinor: baseMetrics.taxableRevenueMinor,
    sacCode: '999723',
  }
  const invoiceCount = liveRevenue?.invoiceCount ?? 0
  const outstandingDuesMinor = liveRevenue?.outstandingDuesMinor ?? 0
  const activeMix = portfolio?.revenueMix

  const cohorts = useMemo(() => getCohortData(remoteMembers.length > 0 ? remoteMembers : undefined, 12), [remoteMembers])

  const cohortRetentions = cohorts
    .map((c) => c.month1 ?? c.month3 ?? c.month6)
    .filter((v): v is number => v !== null && !isNaN(v))
  const avgCohortRetentionPct =
    cohortRetentions.length > 0
      ? (cohortRetentions.reduce((a, b) => a + b, 0) / cohortRetentions.length).toFixed(1)
      : '0.0'

  const periodOptions = [
    { id: currentMonth, label: `This Month (${parseLocalDate(`${currentMonth}-01`).toLocaleDateString('en-US', { month: 'short' })})` },
    { id: prevMonthDate, label: `Last Month (${parseLocalDate(`${prevMonthDate}-01`).toLocaleDateString('en-US', { month: 'short' })})` },
    { id: 'fy_ytd', label: `FY ${liveRevenue?.fyLabel || '2026-27'} YTD` },
    { id: 'all', label: 'All Time' },
  ]

  const currentMonthShort = parseLocalDate(`${currentMonth}-01`).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
  })
  const dayOfMonth = Number(todayStr.slice(8, 10))
  const [curY, curM] = currentMonth.split('-').map(Number)
  const daysInMonth = new Date(curY, curM, 0).getDate()

  const handleExportGstr1 = async () => {
    if (
      !can('billing.export') &&
      user?.role.slug.toUpperCase() !== 'OWNER' &&
      user?.role.slug.toUpperCase() !== 'OWNER_ADMIN'
    ) {
      toast.error('Exporting financial tax data is restricted to Club Owner.')
      return
    }
    try {
      const monthParam = selectedPeriod.length === 7 ? `?month=${selectedPeriod}` : ''
      const res = await fetch(`/api/billing/export-gstr1${monthParam}`)
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(err.error || `Export failed (${res.status})`)
        return
      }
      const csvBlob = await res.blob()
      const url = URL.createObjectURL(csvBlob)
      const link = document.createElement('a')
      const periodSlug = selectedPeriod.length === 7 ? selectedPeriod : currentMonth
      link.setAttribute('href', url)
      link.setAttribute('download', `dna360_gstr1_returns_${periodSlug}.csv`)
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      toast.success('GSTR-1 Official Tax Return CSV exported successfully')
    } catch {
      toast.error('Network error exporting GSTR-1 CSV')
    }
  }

  if (!canRevenue) {
    return (
      <div className="max-w-4xl mx-auto py-12 select-none">
        <Card className="p-8 text-center space-y-4 border-dashed border-[var(--line)]">
          <div className="w-12 h-12 rounded-2xl bg-[rgba(245,158,11,0.12)] border border-[rgba(245,158,11,0.25)] flex items-center justify-center text-[var(--amber)] mx-auto shadow-sm">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="font-display font-semibold text-lg text-[var(--ink)]">
            Revenue Analytics &amp; GST Wall Protected
          </h2>
          <p className="font-ui text-xs text-[var(--muted)] max-w-md mx-auto leading-relaxed">
            Financial revenue ledgers, deferred revenue accounting, and GSTR-1 tax filings are strictly restricted to Club Owner / Executive Admin (`revenue.view`).
          </p>
          <Badge status="warn" size="md">
            Role: {user?.role.name || 'Restricted Staff'} · No revenue.view
          </Badge>
        </Card>
      </div>
    )
  }

  const streamRows = activeMix
    ? [
        { stream: 'Gym Memberships (Annual / Term)', percentage: activeMix.membershipPct, revenueMinor: activeMix.membershipMinor },
        { stream: 'Personal Training (PT)', percentage: activeMix.ptPct, revenueMinor: activeMix.ptMinor },
        { stream: 'Pilates, Fitzone & Group', percentage: activeMix.pilatesFitzonePct, revenueMinor: activeMix.pilatesFitzoneMinor },
        { stream: 'Retail, Recovery & Other', percentage: activeMix.retailOtherPct, revenueMinor: activeMix.retailOtherMinor },
      ]
    : []

  return (
    <div className="space-y-7 max-w-7xl mx-auto select-none">
      <Breadcrumbs items={[{ label: 'Financial Analytics & GST' }]} />

      <PageHeader
        eyebrow="EXECUTIVE FINANCIAL LEDGER · POWAI FLAGSHIP"
        title="Revenue Analytics,"
        italicWord="Tax Accounting"
        description="Live PostgreSQL cash collections, active membership portfolio MRR/ARR, GST compliance, and 12-month cohort retention."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.04] border border-white/[0.08]">
              {periodOptions.map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => setSelectedPeriod(opt.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold font-ui transition-all cursor-pointer ${
                    selectedPeriod === opt.id
                      ? 'bg-[#38BDF8] text-[#05070E]'
                      : 'text-[var(--muted)] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <Button
              variant="secondary"
              size="md"
              onClick={handleExportGstr1}
              icon={<Download className="w-3.5 h-3.5" />}
            >
              Export GSTR-1
            </Button>
          </div>
        }
      />

      {/* ─── 0. Active Membership Portfolio Value & Run-Rate Strip (678+ Real Members) ─── */}
      {portfolio && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <Card className="p-4 space-y-1 border-emerald-500/20 bg-emerald-500/[0.04]">
            <span className="font-ui text-[10px] text-emerald-400 uppercase tracking-wider font-bold">
              Active Portfolio Value
            </span>
            <span className="font-display font-bold text-xl text-white block tabular-nums">
              {formatINR(portfolio.activePortfolioValueMinor)}
            </span>
            <span className="text-[10.5px] font-ui text-[var(--muted)]">
              {portfolio.statusCounts.valid} valid memberships
              {portfolio.estimatedCatalogValueMinor > 0 ? ' · catalog tariff' : ''}
            </span>
          </Card>

          <Card className="p-4 space-y-1">
            <span className="font-ui text-[10px] text-[#38BDF8] uppercase tracking-wider font-bold">
              Monthly Run-Rate (MRR)
            </span>
            <span className="font-display font-bold text-xl text-white block tabular-nums">
              {formatINR(portfolio.mrrMinor)}
            </span>
            <span className="text-[10.5px] font-ui text-[var(--muted)]">
              Amortized active base / mo
            </span>
          </Card>

          <Card className="p-4 space-y-1">
            <span className="font-ui text-[10px] text-indigo-300 uppercase tracking-wider font-bold">
              Annualized Run-Rate (ARR)
            </span>
            <span className="font-display font-bold text-xl text-white block tabular-nums">
              {formatINR(portfolio.arrMinor)}
            </span>
            <span className="text-[10.5px] font-ui text-[var(--muted)]">
              MRR &times; 12
            </span>
          </Card>

          <Card className="p-4 space-y-1">
            <span className="font-ui text-[10px] text-amber-300 uppercase tracking-wider font-bold">
              30D Renewal Pipeline
            </span>
            <span className="font-display font-bold text-xl text-amber-200 block tabular-nums">
              {formatINR(portfolio.renewalPipeline30dMinor)}
            </span>
            <span className="text-[10.5px] font-ui text-[var(--muted)]">
              {portfolio.renewalPipeline30dCount} expiring + grace
            </span>
          </Card>

          <Card className="p-4 space-y-1">
            <span className="font-ui text-[10px] text-[var(--muted)] uppercase tracking-wider font-bold">
              Avg Value / Member
            </span>
            <span className="font-display font-bold text-xl text-white block tabular-nums">
              {formatINR(portfolio.arpuMinor)}
            </span>
            <span className="text-[10.5px] font-ui text-[var(--muted)]">
              {portfolio.statusCounts.active} active · {portfolio.statusCounts.expiring} expiring
            </span>
          </Card>
        </div>
      )}

      {/* ─── 1. Post-Cutover Cash Collections & Accounting Cards ─── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4 space-y-1">
          <span className="font-ui text-xs text-[var(--muted)] uppercase tracking-wider font-semibold">
            Cash Collected ({selectedPeriod === 'all' ? 'All Time' : selectedPeriod === 'fy_ytd' ? 'FY YTD' : selectedPeriod})
          </span>
          <span className="font-display font-bold text-2xl text-[var(--ink)] block tracking-tight tabular-nums">
            {formatINR(collectionsMinor)}
          </span>
          <span className="text-[11px] font-ui text-[var(--green)]">
            {selectedPeriod === currentMonth
              ? `Day ${dayOfMonth} of ${daysInMonth} · Prev: ${formatINR(liveRevenue?.prevMonthCollectionsMinor || 0)}`
              : `FY YTD: ${formatINR(liveRevenue?.fyYtdCollectionsMinor || 0)}`}
          </span>
        </Card>

        <Card className="p-4 space-y-1">
          <span className="font-ui text-xs text-[var(--muted)] uppercase tracking-wider font-semibold">
            Recognised Revenue
          </span>
          <span className="font-display font-bold text-2xl text-[#60A5FA] block tracking-tight tabular-nums">
            {formatINR(recognisedMinor)}
          </span>
          <span className="text-[11px] font-ui text-[var(--muted)]">
            Tenure-amortized invoiced revenue
          </span>
        </Card>

        <Card className="p-4 space-y-1">
          <span className="font-ui text-xs text-[var(--muted)] uppercase tracking-wider font-semibold">
            Deferred / Outstanding
          </span>
          <span className="font-display font-bold text-2xl text-[var(--amber)] block tracking-tight tabular-nums">
            {formatINR(deferredMinor)}
          </span>
          <span className="text-[11px] font-ui text-[var(--muted)]">
            Outstanding Dues: {formatINR(outstandingDuesMinor)}
          </span>
        </Card>

        <Card className="p-4 space-y-1">
          <span className="font-ui text-xs text-[var(--muted)] uppercase tracking-wider font-semibold">
            GST Liability (Billed)
          </span>
          <span className="font-display font-bold text-2xl text-[#34D399] block tracking-tight tabular-nums">
            {formatINR(gst.totalGstMinor)}
          </span>
          <span className="text-[11px] font-ui text-[var(--muted)]">
            CGST {formatINR(gst.cgstMinor)} + SGST {formatINR(gst.sgstMinor)}
          </span>
        </Card>
      </div>

      {/* ─── 2. Statutory GST Ledger Card ─── */}
      <Card className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[var(--line)] pb-4 mb-4 gap-2">
          <div>
            <h3 className="font-display font-semibold text-base text-[var(--ink)]">
              Statutory GST Compliance Report (SAC {gst.sacCode || '999723'})
            </h3>
            <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
              Fitness services (5% SAC 999723) &amp; marketing/rentals (18% SAC 998361) · B2B corporate GSTINs exported automatically
            </p>
          </div>
          <Badge status="ok" size="sm">
            {invoiceCount} Invoices in Period
          </Badge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 font-ui">
          <div className="p-4 rounded-xl bg-[rgba(255,255,255,0.02)] border border-[rgba(255,255,255,0.06)] space-y-1">
            <span className="text-xs text-[var(--muted)]">Taxable Value (Ex-Tax)</span>
            <span className="font-display font-bold text-xl text-[var(--ink)] block tabular-nums">
              {formatINR(gst.taxableMinor)}
            </span>
            <span className="text-[11px] text-[var(--muted)]">Billed on issued GST invoices</span>
          </div>

          <div className="p-4 rounded-xl bg-[rgba(255,255,255,0.02)] border border-[rgba(255,255,255,0.06)] space-y-1">
            <span className="text-xs text-[var(--muted)]">Central GST (CGST)</span>
            <span className="font-display font-bold text-xl text-[#60A5FA] block tabular-nums">
              {formatINR(gst.cgstMinor)}
            </span>
            <span className="text-[11px] text-[var(--muted)]">State: Maharashtra (27)</span>
          </div>

          <div className="p-4 rounded-xl bg-[rgba(255,255,255,0.02)] border border-[rgba(255,255,255,0.06)] space-y-1">
            <span className="text-xs text-[var(--muted)]">State GST (SGST)</span>
            <span className="font-display font-bold text-xl text-[#60A5FA] block tabular-nums">
              {formatINR(gst.sgstMinor)}
            </span>
            <span className="text-[11px] text-[var(--muted)]">State: Maharashtra (27)</span>
          </div>
        </div>
      </Card>

      {/* ─── 3. Revenue Stream Mix & 12-Month Cohort Retention Grid ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5">
          <Card className="p-6 h-full flex flex-col justify-between space-y-5">
            <div>
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-3 mb-4 gap-2">
                <div>
                  <h3 className="font-display font-semibold text-base text-[var(--ink)]">
                    {activeMix?.source === 'invoices' ? 'Revenue Stream Mix (Invoices)' : 'Active Membership Book Mix'}
                  </h3>
                  <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                    {activeMix?.source === 'invoices'
                      ? 'Cash collected in selected period'
                      : 'Contracted value across active Powai members'}
                  </p>
                </div>
                <span className="font-ui text-xs font-semibold text-[var(--green)] bg-[rgba(52,211,153,0.1)] px-2.5 py-0.5 rounded-full border border-[rgba(52,211,153,0.25)] whitespace-nowrap">
                  {formatINR(activeMix?.totalMinor || 0)}
                </span>
              </div>

              <div className="space-y-4">
                {streamRows.map((stream) => (
                  <div key={stream.stream} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-ui">
                      <span className="text-[var(--ink-2)] font-medium">{stream.stream}</span>
                      <div className="flex items-center gap-2 font-ui tabular-nums">
                        <span className="text-[var(--ink)] font-semibold text-xs tracking-tight">
                          {formatINR(stream.revenueMinor)}
                        </span>
                        <span className="text-[var(--muted)] text-[11px]">({stream.percentage}%)</span>
                      </div>
                    </div>
                    <StrandMeter value={stream.percentage} max={100} capsules={5} color="accent" />
                  </div>
                ))}
              </div>
            </div>

            {Array.isArray(liveRevenue?.paymentModeSplit) && liveRevenue.paymentModeSplit.length > 0 && (
              <div className="pt-3 border-t border-[var(--line)]">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--muted)] mb-2">
                  Payment Modes (Period)
                </p>
                <div className="flex flex-wrap gap-2">
                  {liveRevenue.paymentModeSplit.map((pm: any) => (
                    <span
                      key={pm.mode}
                      className="px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[11px] font-data text-[var(--ink)]"
                    >
                      {pm.mode}: {formatINR(pm.amountMinor)} ({pm.count})
                    </span>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>

        <div className="lg:col-span-7">
          <Card className="p-6">
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-3 mb-4 gap-2">
              <div>
                <h3 className="font-display font-semibold text-base text-[var(--ink)]">
                  12-Month Cohort Retention Decay
                </h3>
                <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                  Elapsed horizons ({currentMonthShort}) · Real membership expiry survival
                </p>
              </div>
              <Badge status="ok" size="sm">{avgCohortRetentionPct}% Avg Retention</Badge>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs font-ui tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--line)] text-[var(--muted)] text-left">
                    <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">Cohort</th>
                    <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">Enrolled</th>
                    <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">M+1</th>
                    <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">M+3</th>
                    <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">M+6</th>
                    <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">M+12</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)] text-[var(--ink-2)]">
                  {cohorts.map((c) => (
                    <tr key={c.cohort} className="hover:bg-[var(--surface-2)] transition-colors">
                      <td className="py-2 font-semibold text-[var(--ink)]">{c.cohort}</td>
                      <td className="py-2 text-[var(--muted)]">{c.size}</td>
                      <td className="py-2 font-medium text-[var(--green)]">
                        {c.month1 !== null ? `${c.month1}%` : <span className="text-[var(--muted)]">—</span>}
                      </td>
                      <td className="py-2 font-medium text-[var(--green)]">
                        {c.month3 !== null ? `${c.month3}%` : <span className="text-[var(--muted)]">—</span>}
                      </td>
                      <td className="py-2 text-[var(--ink-2)]">
                        {c.month6 !== null ? `${c.month6}%` : <span className="text-[var(--muted)]">—</span>}
                      </td>
                      <td className="py-2 text-[var(--amber)]">
                        {c.month12 !== null ? `${c.month12}%` : <span className="text-[var(--muted)]">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      </div>

      {/* ─── 3b. Top Packages by Active Members & Book Value ─── */}
      {Array.isArray(portfolio?.packageBreakdown) && portfolio.packageBreakdown.length > 0 && (
        <Card className="p-6">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-3 mb-4">
            <div>
              <h3 className="font-display font-semibold text-base text-[var(--ink)]">
                Revenue &amp; Subscribers by Membership Package
              </h3>
              <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                Live breakdown across all {portfolio.statusCounts.total} Powai members (using actual paid amounts or catalog tariffs)
              </p>
            </div>
            <Badge status="ok" size="sm">{portfolio.packageBreakdown.length} Active Plans</Badge>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-ui tabular-nums">
              <thead>
                <tr className="border-b border-[var(--line)] text-[var(--muted)] text-left">
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px]">Package</th>
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px] text-right">Tariff</th>
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px] text-right">Active</th>
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px] text-right">Expiring</th>
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px] text-right">Grace</th>
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px] text-right">Est. MRR</th>
                  <th className="pb-2.5 font-semibold uppercase tracking-wider text-[10.5px] text-right">Active Book Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)] text-[var(--ink-2)]">
                {portfolio.packageBreakdown.slice(0, 15).map((pkg: any) => (
                  <tr key={pkg.canonicalName} className="hover:bg-[var(--surface-2)] transition-colors">
                    <td className="py-2.5 font-semibold text-[var(--ink)]">{pkg.canonicalName}</td>
                    <td className="py-2.5 text-right text-[var(--muted)]">{formatINR(pkg.listPriceMinor)}</td>
                    <td className="py-2.5 text-right font-semibold text-emerald-400">{pkg.activeMembers}</td>
                    <td className="py-2.5 text-right text-amber-300">{pkg.expiringMembers}</td>
                    <td className="py-2.5 text-right text-rose-300">{pkg.graceMembers}</td>
                    <td className="py-2.5 text-right text-[#60A5FA]">{formatINR(pkg.mrrMinor)}</td>
                    <td className="py-2.5 text-right font-bold text-white">{formatINR(pkg.bookValueMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <MembershipStatusReportGraph members={remoteMembers.length > 0 ? remoteMembers : undefined} />
      <RenewalForecast members={remoteMembers.length > 0 ? remoteMembers : undefined} />
      <TargetAchievementChart
        monthlyTrend={liveRevenue?.monthlyTrend}
        mrrMinor={portfolio?.mrrMinor}
        revenueTargets={liveRevenue?.revenueTargets}
      />
      <ReportsCenter
        members={remoteMembers.length > 0 ? remoteMembers : undefined}
        invoices={remoteInvoices.length > 0 ? remoteInvoices : undefined}
      />
    </div>
  )
}
