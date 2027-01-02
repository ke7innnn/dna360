'use client'

import React, { useState, useEffect } from 'react'
import Link from 'next/link'
import {
  IndianRupee, ArrowLeft, Download, Trophy,
  CheckCircle, Clock, Calendar, Users,
} from 'lucide-react'
import GlassCard from '@/components/app/ui/glass-card'
import StatCard from '@/components/app/ui/stat-card'
import { DataTable, type DataTableColumn } from '@/components/app/ui/data-table'
import { Button } from '@/components/app/ui/button'
import { StatusPill } from '@/components/app/ui/badge'
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/app/ui/select'
import { useAuth } from '@/context/AuthContext'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { getPendingConfig } from '@/lib/settings'
import { SEEDED_TRAINERS, getCommissionLedger } from '@/lib/trainers'
import { formatINR } from '@/lib/utils'
import type { TrainerCommission } from '@/types/trainer'
import { toast } from '@/components/app/ui/toast'

export default function TrainerCommissionPage() {
  const { user } = useAuth()
  const roleSlug = (user?.role?.slug || '').toLowerCase()
  const isManager = ['owner_admin', 'owner', 'head_trainer'].includes(roleSlug)
  const [selectedTrainerId, setSelectedTrainerId] = useState(user?.id || 'usr_staff_03')
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7))
  const [commissions, setCommissions] = useState<TrainerCommission[]>([])
  const [serverSummary, setServerSummary] = useState<{
    sessionsMtd: number
    grossPtRevenueMinor: number
    accruedCommissionMinor: number
    commissionPct: number
    commissionBasis: string | null
    commissionTrigger: string | null
  } | null>(null)

  useEffect(() => {
    if (!isManager && user?.id && selectedTrainerId !== user.id) {
      setSelectedTrainerId(user.id)
    }
  }, [isManager, user?.id, selectedTrainerId])

  const effectiveTrainerId = isManager ? selectedTrainerId : (user?.id || selectedTrainerId)
  const localCfg = getPendingConfig()
  const [commissionBasis, setCommissionBasis] = useState<string | null>(localCfg.pt_commission_basis || null)
  const [commissionPct, setCommissionPct] = useState<number>(localCfg.pt_commission_pct ?? 40)

  useEffect(() => {
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const remoteCfg = data?.configs?.pending_config
        if (remoteCfg) {
          setCommissionBasis(remoteCfg.pt_commission_basis || null)
          if (typeof remoteCfg.pt_commission_pct === 'number') {
            setCommissionPct(remoteCfg.pt_commission_pct)
          }
        }
      })
      .catch(() => {})
  }, [])

  const perSessionMinor = commissionBasis
    ? Math.round((169900 * commissionPct) / 100)
    : 0

  const refreshCommissions = React.useCallback(async () => {
    const localRows = getCommissionLedger(effectiveTrainerId)
    try {
      const res = await fetch(
        `/api/pt-ledger?trainerId=${encodeURIComponent(effectiveTrainerId)}&month=${encodeURIComponent(selectedMonth)}`,
        { cache: 'no-store' }
      )
      const data = res.ok ? await res.json() : null
      if (data?.summary) {
        setServerSummary(data.summary)
        setCommissionBasis(data.summary.commissionBasis || null)
        if (typeof data.summary.commissionPct === 'number') setCommissionPct(data.summary.commissionPct)
      }
      if (Array.isArray(data?.logs)) {
        const mapped: TrainerCommission[] = data.logs.map((l: any) => ({
          id: `comm_${l.id}`,
          trainerId: l.trainerId,
          trainerName: l.trainerName,
          sessionId: l.id,
          clientName: l.memberName,
          date: l.date,
          sessionValueMinor: l.sessionValueMinor ?? 169900,
          amountMinor: l.commissionEarnedMinor ?? (commissionBasis ? Math.round(((l.sessionValueMinor ?? 169900) * commissionPct) / 100) : 0),
          basisUsed: l.basisUsed || commissionBasis || 'not_configured',
          payoutStatus: (l.basisUsed || commissionBasis) ? 'accrued' : 'blocked_pending_config',
        }))
        setCommissions(mapped)
        return
      }
    } catch {
      // ignore fallback
    }
    setCommissions(localRows)
  }, [effectiveTrainerId, selectedMonth, perSessionMinor, commissionBasis, commissionPct])

  useEffect(() => {
    refreshCommissions()
  }, [refreshCommissions])

  useRealtimeSync({
    tables: ['PTSessionLog'],
    onSync: refreshCommissions,
    localEvents: ['dna360_pt_sessions_updated'],
    channelKey: `commissions_${effectiveTrainerId}`,
  })

  const selectedTrainer =
    SEEDED_TRAINERS.find((t) => t.id === effectiveTrainerId) ||
    (user ? { id: user.id, name: user.name } : SEEDED_TRAINERS[0])
  const totalAccruedMinor = commissions.reduce((acc, c) => acc + (c.payoutStatus === 'accrued' ? c.amountMinor : 0), 0)
  const totalPaidMinor = commissions.reduce((acc, c) => acc + (c.payoutStatus === 'paid' ? c.amountMinor : 0), 0)

  const columns: DataTableColumn<TrainerCommission>[] = [
    {
      id: 'date',
      header: 'Session Date',
      accessorKey: 'date',
      sortable: true,
      cell: (val) => <span className="font-mono text-xs text-[var(--app-text-primary)]">{val as string}</span>,
    },
    {
      id: 'client',
      header: 'PT Client',
      accessorKey: 'clientName',
      sortable: true,
      cell: (val) => <span className="font-semibold text-xs text-[var(--app-text-primary)]">{val as string}</span>,
    },
    {
      id: 'ref',
      header: 'Session Ref ID',
      accessorKey: 'sessionId',
      cell: (val) => <span className="font-mono text-[0.6875rem] text-[var(--app-text-muted)]">{val as string}</span>,
    },
    {
      id: 'amount',
      header: 'Commission Payout',
      accessorKey: 'amountMinor',
      align: 'right',
      sortable: true,
      cell: (val) => (
        <span className="font-mono text-xs font-bold text-[var(--app-success)]">
          {formatINR(val as number)}
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Payout Status',
      accessorKey: 'payoutStatus',
      sortable: true,
      width: '120px',
      cell: (val) => (
        <StatusPill status={val === 'paid' ? 'success' : 'warning'}>
          {val === 'paid' ? 'Paid Out' : val === 'blocked_pending_config' ? 'Pending Config' : 'Accrued MTD'}
        </StatusPill>
      ),
    },
  ]

  const handleExportCsv = () => {
    const csvContent =
      'data:text/csv;charset=utf-8,' +
      ['Trainer,Session Date,Client Name,Session Ref,Commission Amount (INR),Payout Status']
        .concat(
          commissions.map(
            (c) =>
              `"${c.trainerName}","${c.date}","${c.clientName}","${c.sessionId}","${c.amountMinor / 100}","${c.payoutStatus}"`
          )
        )
        .join('\n')

    const encodedUri = encodeURI(csvContent)
    const link = document.createElement('a')
    link.setAttribute('href', encodedUri)
    link.setAttribute('download', `dna360_trainer_commission_${selectedTrainer.name.replace(/\s+/g, '_')}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    toast.success('Commission ledger exported as CSV')
  }

  return (
    <div className="space-y-8 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <Link
            href="/schedule"
            className="inline-flex items-center gap-1.5 text-xs text-[var(--app-text-muted)] hover:text-[var(--app-text-secondary)] transition-colors mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Trainer Workspace
          </Link>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--app-text-primary)] tracking-tight">
            Trainer Commission Ledger
          </h1>
          <p className="text-sm text-[var(--app-text-secondary)] mt-1">
            Track per-session 1-on-1 PT commission accruals, payroll breakdowns, and settlement history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isManager && (
            <div className="w-full sm:w-56">
              <Select value={effectiveTrainerId} onValueChange={setSelectedTrainerId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {SEEDED_TRAINERS.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <Button variant="secondary" size="sm" onClick={handleExportCsv} icon={<Download className="w-3.5 h-3.5" />}>
            Export Payroll CSV
          </Button>
        </div>
      </div>

      {!commissionBasis && (
        <div className="p-4 rounded-xl border border-[rgba(245,158,11,0.35)] bg-[rgba(245,158,11,0.08)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="text-[#FDE68A]">
            <p className="font-semibold">PT Commission Basis Not Configured</p>
            <p className="text-[var(--app-text-secondary)] mt-0.5">
              Commission accruals are paused at ₹0 until the club owner sets the PT commission basis and trigger in Club Settings.
            </p>
          </div>
          {isManager && (
            <Link
              href="/settings"
              className="px-3 py-1.5 rounded-lg bg-[var(--app-warning)]/20 border border-[var(--app-warning)]/40 text-[#FDE68A] font-semibold whitespace-nowrap hover:bg-[var(--app-warning)]/30 transition-colors"
            >
              Configure in Settings →
            </Link>
          )}
        </div>
      )}

      {/* KPI Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Accrued Commission (MTD)"
          value={totalAccruedMinor}
          prefix="₹"
          formatValue={(v) => formatINR(v).replace('₹', '')}
          icon={<IndianRupee className="w-4 h-4 text-[var(--teal)]" />}
        />
        <StatCard
          label="Total Settled / Paid Out"
          value={totalPaidMinor}
          prefix="₹"
          formatValue={(v) => formatINR(v).replace('₹', '')}
          icon={<CheckCircle className="w-5 h-5 text-[var(--app-success)]" />}
        />
        <StatCard
          label="Delivered Sessions"
          value={commissions.length}
          suffix=" sessions"
          icon={<Trophy className="w-5 h-5 text-[var(--app-warning)]" />}
        />
        <StatCard
          label="Configured Rate / Session"
          value={perSessionMinor}
          prefix="₹"
          formatValue={(v) => (v > 0 ? formatINR(v).replace('₹', '') : 'Not Set')}
          icon={<Users className="w-5 h-5 text-[var(--app-info)]" />}
        />
      </div>

      {/* Commission DataTable */}
      <DataTable<TrainerCommission>
        columns={columns}
        data={commissions}
        status="success"
        page={1}
        pageSize={Math.max(10, commissions.length)}
        total={commissions.length}
        getRowId={(row) => row.id}
        emptyTitle="No commission entries recorded for this coach"
        emptyDescription="Logged 1-on-1 PT sessions will credit commissions here automatically."
      />
    </div>
  )
}
