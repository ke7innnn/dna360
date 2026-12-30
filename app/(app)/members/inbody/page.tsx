'use client'

import React, { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import {
  HeartPulse, ArrowLeft, Download, Activity,
  Dumbbell, Plus, Printer, Scale,
} from 'lucide-react'
import GlassCard from '@/components/app/ui/glass-card'
import StatCard from '@/components/app/ui/stat-card'
import { Button } from '@/components/app/ui/button'
import { Input } from '@/components/app/ui/input'
import { Modal } from '@/components/app/ui/modal'
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/app/ui/select'
import { getStoredMembers, addFitnessMetric } from '@/lib/members'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { toast } from '@/components/app/ui/toast'

interface InBodyScanRow {
  id?: string
  date: string
  weight: number
  smm: number
  bfm: number
  pbf: number
  bmi: number
  vfl: number | null
  bmr: number | null
  ecwRatio: number | null
  score: number | null
  notes?: string | null
  segmental?: Array<{ segment: string; mass: string; pct?: number; status?: string }>
}

export default function InBodyAnalyticsPage() {
  const [members, setMembers] = useState<any[]>(() => getStoredMembers())
  const [selectedMemberId, setSelectedMemberId] = useState<string>(() => getStoredMembers()[0]?.id || 'mem_001')
  const [scanHistory, setScanHistory] = useState<InBodyScanRow[]>([])
  const [loadingScans, setLoadingScans] = useState(true)

  // Manual InBody Scan Entry Modal
  const [scanModalOpen, setScanModalOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [weightKg, setWeightKg] = useState('')
  const [bodyFatPct, setBodyFatPct] = useState('')
  const [muscleMassKg, setMuscleMassKg] = useState('')
  const [visceralFat, setVisceralFat] = useState('')
  const [bmr, setBmr] = useState('')
  const [ecwRatio, setEcwRatio] = useState('')
  const [scanNotes, setScanNotes] = useState('')

  useEffect(() => {
    fetch('/api/members?limit=2000')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const list = Array.isArray(data?.members) ? data.members : []
        if (list.length > 0) {
          setMembers(list)
          setSelectedMemberId((prev) => (list.some((m: any) => m.id === prev) ? prev : list[0].id))
        }
      })
      .catch(() => null)
  }, [])

  const selectedMember = members.find((m) => m.id === selectedMemberId) || members[0]

  const fetchScans = useCallback(async () => {
    if (!selectedMemberId) return
    setLoadingScans(true)
    try {
      const res = await fetch(`/api/member/profile?memberId=${encodeURIComponent(selectedMemberId)}`)
      const data = res.ok ? await res.json() : null
      const metricsList = data?.profile?.fitnessMetrics || data?.profile?.recentMetrics
      if (Array.isArray(metricsList)) {
        const mapped: InBodyScanRow[] = metricsList.map((m: any) => {
          const w = Number(m.weightKg || 0)
          const pbf = Number(m.bodyFatPct || 0)
          const meas = (m.measurements && typeof m.measurements === 'object' ? m.measurements : {}) as any
          const smm = Number(m.muscleMassKg ?? meas.muscleMassKg ?? 0)
          const bfm = w > 0 && pbf > 0 ? Number(((w * pbf) / 100).toFixed(1)) : Number(meas.bodyFatMassKg || 0)
          const bmi = w > 0 ? Number((w / (1.75 * 1.75)).toFixed(1)) : Number(meas.bmi || 0)
          const vfl = meas.visceralFat != null ? Number(meas.visceralFat) : null
          const scanBmr = meas.bmr != null ? Number(meas.bmr) : null
          const scanEcw = meas.ecwRatio != null ? Number(meas.ecwRatio) : null
          const score =
            meas.inbodyScore != null
              ? Number(meas.inbodyScore)
              : pbf > 0
              ? Math.min(98, Math.max(40, Math.round(100 - pbf)))
              : null
          return {
            id: m.id,
            date: m.recordedAt ? String(m.recordedAt).slice(0, 10) : '',
            weight: w,
            smm,
            bfm,
            pbf,
            bmi,
            vfl,
            bmr: scanBmr,
            ecwRatio: scanEcw,
            score,
            notes: meas.notes || null,
            segmental: Array.isArray(meas.segmentalLean) ? meas.segmentalLean : undefined,
          }
        })
        setScanHistory(mapped)
      } else {
        setScanHistory([])
      }
    } catch {
      setScanHistory([])
    } finally {
      setLoadingScans(false)
    }
  }, [selectedMemberId])

  useEffect(() => {
    fetchScans()
  }, [fetchScans])

  useRealtimeSync({
    tables: ['BodyMetric'],
    onSync: fetchScans,
    localEvents: ['dna360_members_updated'],
    channelKey: `inbody_${selectedMemberId}`,
  })

  const latest = scanHistory[0] || null
  const previous = scanHistory[1] || null

  const smmDelta =
    latest && previous && latest.smm > 0 && previous.smm > 0
      ? Number((latest.smm - previous.smm).toFixed(1))
      : null
  const bfmDelta =
    latest && previous && latest.bfm > 0 && previous.bfm > 0
      ? Number((latest.bfm - previous.bfm).toFixed(1))
      : null

  const handleExportCsv = () => {
    if (scanHistory.length === 0) {
      toast.error('No InBody scans recorded yet to export')
      return
    }
    const headers = ['Scan Date', 'Weight (kg)', 'SMM (kg)', 'BFM (kg)', 'Body Fat %', 'BMI', 'Visceral Fat', 'BMR (kcal)', 'ECW Ratio', 'Score']
    const lines = scanHistory.map((s) =>
      [s.date, s.weight, s.smm, s.bfm, s.pbf, s.bmi, s.vfl ?? '', s.bmr ?? '', s.ecwRatio ?? '', s.score ?? ''].join(',')
    )
    const blob = new Blob([[headers.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `dna360_inbody_${(selectedMember?.name || 'member').replace(/\s+/g, '_')}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    toast.success(`Exported ${scanHistory.length} InBody scan(s) for ${selectedMember?.name || 'Member'}`)
  }

  const handleRecordScan = async (e: React.FormEvent) => {
    e.preventDefault()
    const w = Number(weightKg)
    const pbf = Number(bodyFatPct)
    const smm = muscleMassKg ? Number(muscleMassKg) : Number((w * (1 - pbf / 100) * 0.54).toFixed(1))
    if (!w || w <= 0 || isNaN(pbf) || pbf <= 0 || pbf >= 75) {
      toast.error('Please enter valid Weight (kg) and Body Fat (%) values')
      return
    }

    setSubmitting(true)
    const todayStr = new Date().toISOString().slice(0, 10)
    const calculatedBmi = Number((w / (1.75 * 1.75)).toFixed(1))
    const measurements: Record<string, any> = {
      muscleMassKg: smm,
      bodyFatMassKg: Number(((w * pbf) / 100).toFixed(1)),
      bmi: calculatedBmi,
    }
    if (visceralFat) measurements.visceralFat = Number(visceralFat)
    if (bmr) measurements.bmr = Number(bmr)
    if (ecwRatio) measurements.ecwRatio = Number(ecwRatio)
    if (scanNotes.trim()) measurements.notes = scanNotes.trim()

    try {
      const res = await fetch('/api/member/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'RECORD_METRIC',
          memberId: selectedMemberId,
          weightKg: w,
          bodyFatPct: pbf,
          muscleMassKg: smm,
          measurements,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || 'Failed to save InBody scan to Supabase')
        setSubmitting(false)
        return
      }

      addFitnessMetric(selectedMemberId, {
        date: todayStr,
        weightKg: w,
        bodyFatPct: pbf,
        muscleMassKg: smm,
        bmi: calculatedBmi,
      })

      toast.success('InBody 770 Scan Saved to Supabase')
      setScanModalOpen(false)
      setWeightKg('')
      setBodyFatPct('')
      setMuscleMassKg('')
      setVisceralFat('')
      setBmr('')
      setEcwRatio('')
      setScanNotes('')
      await fetchScans()
    } catch {
      toast.error('Network error saving InBody scan')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-8 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <Link
            href="/members"
            className="inline-flex items-center gap-1.5 text-xs text-[var(--app-text-muted)] hover:text-[var(--app-text-secondary)] transition-colors mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Member Directory
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--app-text-primary)] tracking-tight">
              InBody 770 Body Composition Diagnostics
            </h1>
            <span className="text-xs uppercase font-bold px-2 py-0.5 rounded bg-[var(--app-success)]/10 text-[var(--app-success)] border border-[var(--app-success)]/20">
              Live Supabase BIA
            </span>
          </div>
          <p className="text-xs text-[var(--app-text-muted)] mt-1">
            Clinical body composition assessments, skeletal muscle hypertrophy tracking, and visceral fat logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-56">
            <Select value={selectedMemberId} onValueChange={setSelectedMemberId}>
              <SelectTrigger><SelectValue placeholder="Select member" /></SelectTrigger>
              <SelectContent>
                {members.map((m: any) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name} ({m.member_code || m.memberCode})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={handleExportCsv}
            icon={<Download className="w-3.5 h-3.5" />}
          >
            Export CSV
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => typeof window !== 'undefined' && window.print()}
            icon={<Printer className="w-3.5 h-3.5" />}
          >
            Print Sheet
          </Button>

          <Button
            variant="primary"
            size="sm"
            onClick={() => setScanModalOpen(true)}
            icon={<Plus className="w-3.5 h-3.5" />}
          >
            Record InBody Scan
          </Button>
        </div>
      </div>

      {/* Top 4 KPI Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="InBody Overall Score"
          value={latest?.score ?? '—'}
          suffix={latest?.score != null ? ' / 100' : ''}
          icon={<HeartPulse className="w-5 h-5 text-[var(--aurora-1)]" />}
        />
        <StatCard
          label="Skeletal Muscle Mass (SMM)"
          value={latest && latest.smm > 0 ? latest.smm : '—'}
          suffix={latest && latest.smm > 0 ? ' kg' : ''}
          icon={<Dumbbell className="w-5 h-5 text-[var(--app-success)]" />}
        />
        <StatCard
          label="Percent Body Fat (PBF)"
          value={latest && latest.pbf > 0 ? `${latest.pbf}%` : '—'}
          icon={<Activity className="w-5 h-5 text-[var(--warn)]" />}
        />
        <StatCard
          label="Visceral Fat Level"
          value={latest?.vfl != null ? `Level ${latest.vfl}` : '—'}
          icon={<Scale className="w-5 h-5 text-[var(--app-info)]" />}
        />
      </div>

      {/* Grid: Body Composition Breakdown + Segmental Analysis / Notes */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <GlassCard padding="lg" className="lg:col-span-7 space-y-4">
          <div className="border-b border-[var(--app-glass-border)] pb-3 flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-[var(--app-text-primary)]">
              Core Biomarkers Breakdown ({selectedMember?.name || 'Member'})
            </h3>
            <span className="text-xs font-mono text-[var(--app-text-muted)]">
              {latest ? `Latest Scan: ${latest.date}` : loadingScans ? 'Loading...' : 'No Scans Recorded'}
            </span>
          </div>

          {!latest ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-xs text-[var(--app-text-muted)]">
                No InBody 770 assessments recorded yet for {selectedMember?.name || 'this member'}.
              </p>
              <Button variant="primary" size="sm" onClick={() => setScanModalOpen(true)} icon={<Plus className="w-3.5 h-3.5" />}>
                Record First Scan
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono">
                  <span className="text-[var(--app-text-secondary)]">Total Weight</span>
                  <span className="font-bold text-[var(--app-text-primary)]">{latest.weight} kg</span>
                </div>
                <div className="w-full h-2 rounded-full bg-[var(--app-glass-bg)] overflow-hidden border border-[var(--app-glass-border)]">
                  <div
                    className="h-full rounded-full bg-[var(--aurora-1)]"
                    style={{ width: `${Math.min(100, Math.round((latest.weight / 120) * 100))}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono">
                  <span className="text-[var(--app-text-secondary)]">Skeletal Muscle Mass (SMM)</span>
                  <span className="font-bold text-[var(--app-success)]">
                    {latest.smm > 0 ? `${latest.smm} kg` : '—'}
                    {smmDelta !== null ? ` (${smmDelta >= 0 ? '+' : ''}${smmDelta} kg vs prev)` : ''}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-[var(--app-glass-bg)] overflow-hidden border border-[var(--app-glass-border)]">
                  <div
                    className="h-full rounded-full bg-[var(--app-success)]"
                    style={{ width: `${latest.weight > 0 ? Math.min(100, Math.round((latest.smm / latest.weight) * 100)) : 0}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-mono">
                  <span className="text-[var(--app-text-secondary)]">Body Fat Mass (BFM)</span>
                  <span className="font-bold text-[var(--app-warning)]">
                    {latest.bfm > 0 ? `${latest.bfm} kg` : '—'}
                    {bfmDelta !== null ? ` (${bfmDelta >= 0 ? '+' : ''}${bfmDelta} kg vs prev)` : ''}
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-[var(--app-glass-bg)] overflow-hidden border border-[var(--app-glass-border)]">
                  <div
                    className="h-full rounded-full bg-[var(--app-warning)]"
                    style={{ width: `${Math.min(100, Math.round(latest.pbf))}%` }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 pt-3 border-t border-[var(--app-glass-border)] text-center text-xs font-mono">
                <div className="p-2.5 rounded-xl glass-input">
                  <span className="text-[0.625rem] text-[var(--app-text-muted)] block">BMI</span>
                  <span className="font-bold text-sm text-[var(--app-text-primary)]">{latest.bmi || '—'}</span>
                </div>
                <div className="p-2.5 rounded-xl glass-input">
                  <span className="text-[0.625rem] text-[var(--app-text-muted)] block">BMR</span>
                  <span className="font-bold text-sm text-[var(--aurora-1)]">
                    {latest.bmr ? `${latest.bmr} kcal` : '—'}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl glass-input">
                  <span className="text-[0.625rem] text-[var(--app-text-muted)] block">ECW Ratio</span>
                  <span className="font-bold text-sm text-[var(--app-success)]">
                    {latest.ecwRatio ?? '—'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </GlassCard>

        <GlassCard padding="lg" className="lg:col-span-5 space-y-4">
          <div className="border-b border-[var(--app-glass-border)] pb-3">
            <h3 className="font-display text-base font-semibold text-[var(--app-text-primary)]">
              Segmental & Scan Notes
            </h3>
            <p className="text-xs text-[var(--app-text-muted)] mt-0.5">
              Recorded directly from InBody 770 readout sheets.
            </p>
          </div>

          {latest?.segmental && latest.segmental.length > 0 ? (
            <div className="space-y-3">
              {latest.segmental.map((seg) => (
                <div key={seg.segment} className="p-3 rounded-xl glass-input space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--app-text-primary)]">{seg.segment}</span>
                    <span className="font-mono font-bold text-[var(--aurora-1)]">{seg.mass}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-5 rounded-xl glass-input text-xs text-[var(--app-text-muted)] space-y-2">
              <p>
                {latest?.notes
                  ? `Coach Note: "${latest.notes}"`
                  : 'Use "Record InBody Scan" to log verified Weight, Body Fat %, Skeletal Muscle Mass, BMR, Visceral Fat, and ECW ratio from the machine readout.'}
              </p>
            </div>
          )}
        </GlassCard>
      </div>

      {/* Historical Scans Table */}
      <GlassCard padding="lg" className="space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--app-glass-border)] pb-3">
          <h3 className="font-display text-base font-semibold text-[var(--app-text-primary)]">
            Historical Scan Timeline
          </h3>
          <span className="text-xs font-mono text-[var(--app-text-muted)]">
            {scanHistory.length} Recorded Scans
          </span>
        </div>

        {scanHistory.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--app-text-muted)]">
            No recorded InBody scans for {selectedMember?.name || 'this member'}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead>
                <tr className="border-b border-[var(--app-glass-border)] text-[0.625rem] uppercase tracking-wider text-[var(--app-text-muted)]">
                  <th className="py-2.5 px-3">Scan Date</th>
                  <th className="py-2.5 px-3">Weight (kg)</th>
                  <th className="py-2.5 px-3">SMM (kg)</th>
                  <th className="py-2.5 px-3">BFM (kg)</th>
                  <th className="py-2.5 px-3">Body Fat %</th>
                  <th className="py-2.5 px-3">BMI</th>
                  <th className="py-2.5 px-3">Visceral Fat</th>
                  <th className="py-2.5 px-3 text-right">InBody Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--app-glass-border)]">
                {scanHistory.map((scan, idx) => (
                  <tr key={scan.id || `${scan.date}_${idx}`}>
                    <td className="py-2.5 px-3 font-sans font-semibold text-[var(--app-text-primary)]">{scan.date || '—'}</td>
                    <td className="py-2.5 px-3 font-bold">{scan.weight} kg</td>
                    <td className="py-2.5 px-3 text-[var(--app-success)] font-bold">{scan.smm > 0 ? `${scan.smm} kg` : '—'}</td>
                    <td className="py-2.5 px-3 text-[var(--app-warning)]">{scan.bfm > 0 ? `${scan.bfm} kg` : '—'}</td>
                    <td className="py-2.5 px-3 text-[var(--aurora-1)] font-bold">{scan.pbf}%</td>
                    <td className="py-2.5 px-3">{scan.bmi || '—'}</td>
                    <td className="py-2.5 px-3">{scan.vfl != null ? `Level ${scan.vfl}` : '—'}</td>
                    <td className="py-2.5 px-3 text-right">
                      <span className="px-2 py-0.5 rounded-full bg-[var(--aurora-1)]/10 text-[var(--aurora-1)] font-bold border border-[var(--aurora-1)]/20">
                        {scan.score != null ? `${scan.score} / 100` : '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>

      {/* Manual InBody Entry Modal */}
      <Modal
        open={scanModalOpen}
        onOpenChange={setScanModalOpen}
        title="Record InBody 770 Assessment"
        description={`Save real diagnostic values from the InBody sheet for ${selectedMember?.name || 'Member'}.`}
        size="md"
      >
        <form onSubmit={handleRecordScan} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Total Weight (kg) *"
              type="number"
              step="0.1"
              placeholder="e.g. 76.4"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              required
            />
            <Input
              label="Percent Body Fat (PBF %) *"
              type="number"
              step="0.1"
              placeholder="e.g. 15.2"
              value={bodyFatPct}
              onChange={(e) => setBodyFatPct(e.target.value)}
              required
            />
            <Input
              label="Skeletal Muscle Mass (SMM kg)"
              type="number"
              step="0.1"
              placeholder="e.g. 37.1"
              value={muscleMassKg}
              onChange={(e) => setMuscleMassKg(e.target.value)}
            />
            <Input
              label="Visceral Fat Level (1–20)"
              type="number"
              step="1"
              placeholder="e.g. 4"
              value={visceralFat}
              onChange={(e) => setVisceralFat(e.target.value)}
            />
            <Input
              label="Basal Metabolic Rate (kcal)"
              type="number"
              step="1"
              placeholder="e.g. 1780"
              value={bmr}
              onChange={(e) => setBmr(e.target.value)}
            />
            <Input
              label="ECW/TBW Ratio"
              type="number"
              step="0.001"
              placeholder="e.g. 0.378"
              value={ecwRatio}
              onChange={(e) => setEcwRatio(e.target.value)}
            />
          </div>
          <Input
            label="Assessment Notes (Optional)"
            placeholder="Fasted morning scan, hydration normal..."
            value={scanNotes}
            onChange={(e) => setScanNotes(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-3 border-t border-[var(--app-glass-border)]">
            <Button type="button" variant="secondary" onClick={() => setScanModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Saving Scan...' : 'Save Scan to Supabase'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
