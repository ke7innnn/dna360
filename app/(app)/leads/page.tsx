'use client'

import React, { useState, useEffect } from 'react'
import {
  UserPlus, Kanban, List, Filter,
  Phone, Mail, MessageSquare, IndianRupee,
  TrendingUp, Sparkles, CheckCircle, Clock,
  Users, ArrowRight, CheckSquare, Search, Plus,
} from 'lucide-react'
import Card from '@/components/app/ui/glass-card'
import StatTile from '@/components/app/ui/StatTile'
import DataTable, { type DataTableColumn } from '@/components/app/ui/data-table'
import Button from '@/components/app/ui/button'
import Badge, { StatusPill } from '@/components/app/ui/badge'
import PageHeader from '@/components/app/ui/PageHeader'
import LeadModal from '@/components/app/leads/LeadModal'
import LeadDetailDrawer from '@/components/app/leads/LeadDetailDrawer'
import MemberOnboardingModal from '@/components/app/members/MemberOnboardingModal'
import {
  getLeads,
  getCrmKpis,
  updateLeadStage,
} from '@/lib/leads'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { formatINR, formatDateTime, getInitials } from '@/lib/utils'
import type { CrmLead, LeadStage } from '@/types/leads'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

export default function LeadsPage() {
  const [viewMode, setViewMode] = useState<'kanban' | 'list'>('kanban')
  const [leads, setLeads] = useState<CrmLead[]>([])
  const [search, setSearch] = useState('')

  const [leadModalOpen, setLeadModalOpen] = useState(false)
  const [selectedLead, setSelectedLead] = useState<CrmLead | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)

  const refreshData = React.useCallback(() => {
    setLeads(getLeads({ search }))
    fetch('/api/inquiries')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.inquiries && Array.isArray(data.inquiries)) {
          const currentLeads = getLeads({})
          const map = new Map<string, CrmLead>()
          for (const l of currentLeads) {
            map.set(l.id, l)
          }
          for (const remote of data.inquiries) {
            if (remote?.id && remote?.name) {
              const stageMap: Record<string, LeadStage> = {
                new: 'inquiry',
                inquiry: 'inquiry',
                trial_booked: 'trial_scheduled',
                trial_scheduled: 'trial_scheduled',
                trial_attended: 'trial_attended',
                negotiating: 'negotiating',
                converted: 'converted',
                lost: 'lost',
              }
              const mappedStage: LeadStage = stageMap[remote.stage] || 'inquiry'
              map.set(remote.id, {
                id: remote.id,
                name: remote.name,
                phone: remote.phone || '+919820000000',
                email: remote.email || undefined,
                type: remote.type || 'Website',
                source: remote.source || 'Website',
                stage: mappedStage,
                goal: remote.goal || remote.interestType || 'General Fitness',
                expectedDealValueMinor: Number(remote.expectedDealValueMinor || 4350000),
                assignedRepId: remote.assignedRepId || remote.assignedTo || 'usr_fc_01',
                assignedRepName: remote.assignedRepName || remote.assignedToName || 'Front Desk',
                notes: remote.notes || '',
                activityLog: Array.isArray(remote.activityLog)
                  ? remote.activityLog
                  : [
                      {
                        id: `act_${remote.id}`,
                        timestamp: remote.createdAt || new Date().toISOString(),
                        type: 'note',
                        text: remote.notes || 'Inbound inquiry synced from Supabase',
                        actor: remote.assignedRepName || 'System',
                      },
                    ],
                createdAt: remote.createdAt || new Date().toISOString(),
              })
            }
          }
          const merged = Array.from(map.values())
          if (typeof window !== 'undefined') {
            localStorage.setItem('dna360_crm_leads_v2', JSON.stringify(merged))
          }
          setLeads(getLeads({ search }))
        }
      })
      .catch(() => null)
  }, [search])

  useEffect(() => {
    refreshData()
  }, [refreshData])

  useRealtimeSync({
    tables: ['CoachNote'],
    onSync: refreshData,
    localEvents: ['dna360_leads_updated'],
    channelKey: 'crm_leads',
  })

  const kpis = getCrmKpis()
  const activeTrialsCount = leads.filter(
    (l) => l.stage === 'trial_scheduled' || l.stage === 'trial_attended'
  ).length

  const pipelineColumns: { stage: LeadStage; label: string; borderAccent: string }[] = [
    { stage: 'inquiry', label: 'New Inquiries', borderAccent: 'border-t-2 border-t-[var(--indigo)]' },
    { stage: 'trial_scheduled', label: 'Trial Scheduled', borderAccent: 'border-t-2 border-t-[var(--accent)]' },
    { stage: 'trial_attended', label: 'Trial Attended', borderAccent: 'border-t-2 border-t-[var(--accent-deep)]' },
    { stage: 'negotiating', label: 'Negotiating', borderAccent: 'border-t-2 border-t-[var(--amber)]' },
    { stage: 'converted', label: 'Won (Converted)', borderAccent: 'border-t-2 border-t-[var(--green)]' },
    { stage: 'lost', label: 'Lost / Closed', borderAccent: 'border-t-2 border-t-[var(--muted-2)]' },
  ]

  const handleAdvanceStage = (leadId: string, currentStage: LeadStage) => {
    const stageFlow: Record<LeadStage, LeadStage> = {
      inquiry: 'trial_scheduled',
      trial_scheduled: 'trial_attended',
      trial_attended: 'negotiating',
      negotiating: 'converted',
      converted: 'converted',
      lost: 'inquiry',
    }
    const next = stageFlow[currentStage]
    updateLeadStage(leadId, next)
    toast.success(`Advanced to ${next.toUpperCase()}`)
    refreshData()
  }

  const listColumns: DataTableColumn<CrmLead>[] = [
    {
      id: 'name',
      header: 'Prospect',
      sortable: true,
      cell: (_, row) => (
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-[rgba(59,130,246,0.35)] to-[rgba(99,102,241,0.20)] border border-[rgba(59,130,246,0.4)] flex items-center justify-center text-white font-ui text-xs font-bold shrink-0 shadow-sm">
            {getInitials(row.name)}
          </div>
          <div>
            <p className="font-ui font-semibold text-[13.5px] text-[var(--ink)]">{row.name}</p>
            <p className="font-ui text-[10.5px] text-[var(--muted)] tabular-nums">{row.phone}</p>
          </div>
        </div>
      ),
    },
    {
      id: 'goal',
      header: 'Goal & Source',
      cell: (_, row) => (
        <div>
          <span className="font-ui text-xs font-semibold text-[var(--ink)] block">{row.goal}</span>
          <span className="font-ui text-[10px] uppercase text-[var(--muted)] font-medium">{row.source}</span>
        </div>
      ),
    },
    {
      id: 'stage',
      header: 'Pipeline Stage',
      cell: (v) => {
        const stage = String(v)
        const statusMap: Record<string, 'ok' | 'warn' | 'danger' | 'info' | 'neutral'> = {
          converted: 'ok',
          negotiating: 'warn',
          lost: 'danger',
          trial_scheduled: 'info',
          trial_attended: 'info',
          inquiry: 'neutral',
        }
        return <Badge status={statusMap[stage] || 'neutral'} size="sm">{stage.replace('_', ' ')}</Badge>
      },
    },
    {
      id: 'value',
      header: 'Target Value',
      align: 'right',
      cell: (_, row) => (
        <span className="font-ui font-semibold text-xs text-[var(--ink)] tabular-nums">
          {formatINR(row.expectedDealValueMinor || row.potentialValueMinor || 0)}
        </span>
      ),
    },
    {
      id: 'rep',
      header: 'Assigned Consultant',
      cell: (_, row) => (
        <span className="font-ui text-xs text-[var(--muted)]">{row.assignedRepName || row.assignedStaffName || 'Unassigned'}</span>
      ),
    },
  ]

  return (
    <div className="space-y-6 max-w-7xl mx-auto select-none">
      {/* 1. Header */}
      <PageHeader
        eyebrow="GROWTH · CRM & PIPELINE"
        title="Leads & CRM"
        description="Walk-in lead capture, trial booking funnel, conversion pipeline, and automated WhatsApp follow-up workflows."
        actions={
          <div className="flex items-center gap-2.5">
            <div className="flex items-center rounded-[var(--r-sm)] bg-[var(--surface)] border border-[var(--line)] p-0.5">
              <button
                onClick={() => setViewMode('kanban')}
                className={cn(
                  'px-3 py-1.5 rounded-[var(--r-sm)] font-ui text-xs font-semibold transition-colors cursor-pointer',
                  viewMode === 'kanban'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[rgba(59,130,246,0.30)]'
                    : 'text-[var(--muted)] hover:text-white'
                )}
              >
                <Kanban className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={cn(
                  'px-3 py-1.5 rounded-[var(--r-sm)] font-ui text-xs font-semibold transition-colors cursor-pointer',
                  viewMode === 'list'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[rgba(59,130,246,0.30)]'
                    : 'text-[var(--muted)] hover:text-white'
                )}
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>

            <Button
              variant="primary"
              size="md"
              onClick={() => setLeadModalOpen(true)}
              icon={<Plus className="w-3.5 h-3.5" />}
            >
              Add walk-in lead
            </Button>
          </div>
        }
      />

      {/* 2. Stat Tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatTile
          label="ACTIVE PIPELINE"
          value={kpis.totalLeadsMtd ?? kpis.totalLeads ?? leads.length}
          unit="LEADS"
          icon={<Users className="w-4 h-4 text-[var(--accent)]" />}
        />
        <StatTile
          label="PIPELINE VALUE"
          value={formatINR(kpis.pipelineValueMinor || 0)}
          icon={<IndianRupee className="w-4 h-4 text-[var(--accent)]" />}
        />
        <StatTile
          label="CONVERSION RATE"
          value={`${kpis.conversionRatePct}%`}
          icon={<TrendingUp className="w-4 h-4 text-[var(--green)]" />}
          delta={{ text: 'Target: 28%', type: kpis.conversionRatePct >= 28 ? 'ok' : 'neutral' }}
        />
        <StatTile
          label="TRIALS SCHEDULED"
          value={kpis.trialsThisWeek ?? activeTrialsCount}
          unit="ACTIVE"
          icon={<Clock className="w-4 h-4 text-[var(--indigo)]" />}
        />
      </div>

      {/* 3. Search Bar */}
      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--muted)]" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter leads by name, phone or source..."
          className="w-full h-9 pl-9 pr-4 rounded-[var(--r-sm)] bg-[var(--surface-2)] border border-[var(--line)] font-ui text-xs text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none transition-colors"
        />
      </div>

      {/* 4. Kanban Pipeline View */}
      {viewMode === 'kanban' ? (
        <div className="flex items-start gap-4 overflow-x-auto pb-6 pt-1 scrollbar-thin">
          {pipelineColumns.map(({ stage, label, borderAccent }) => {
            const stageLeads = leads.filter((l) => l.stage === stage)
            const stageTotalMinor = stageLeads.reduce((acc, l) => acc + (l.expectedDealValueMinor || l.potentialValueMinor || 0), 0)

            return (
              <div
                key={stage}
                className={cn(
                  "w-[270px] shrink-0 flex flex-col rounded-[var(--r-lg)] bg-[var(--surface)] border border-[var(--line)] p-3.5 space-y-3 shadow-sm",
                  borderAccent
                )}
              >
                <div className="flex items-center justify-between border-b border-[var(--line)] pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-ui text-xs font-semibold text-[var(--ink)] capitalize">
                      {label}
                    </span>
                    <span className="px-2 py-0.5 rounded-full font-sans tabular-nums text-[10.5px] font-semibold bg-[var(--surface-2)] text-[var(--muted)] border border-[var(--line-soft)]">
                      {stageLeads.length}
                    </span>
                  </div>
                  <span className="font-sans tabular-nums text-[11px] text-[var(--ink-2)] font-bold">
                    {formatINR(stageTotalMinor)}
                  </span>
                </div>

                <div className="space-y-2.5 flex-1 min-h-[140px]">
                  {stageLeads.length === 0 ? (
                    <div className="h-full min-h-[120px] flex items-center justify-center p-4 rounded-[var(--r-md)] border border-dashed border-[var(--line-soft)] text-center text-[11px] text-[var(--muted-2)] font-ui">
                      No prospects in stage
                    </div>
                  ) : (
                    stageLeads.map((lead) => (
                      <div
                        key={lead.id}
                        onClick={() => {
                          setSelectedLead(lead)
                          setDrawerOpen(true)
                        }}
                        className="p-3 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--line)] cursor-pointer hover:border-[rgba(59,130,246,0.35)] hover:shadow-glow-sm transition-all duration-140 space-y-2 group"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-ui text-xs font-semibold text-[var(--ink)] group-hover:text-[var(--accent)] transition-colors line-clamp-1">
                            {lead.name}
                          </span>
                          <span className="font-sans tabular-nums text-xs font-bold text-[var(--ink)] shrink-0">
                            {formatINR(lead.expectedDealValueMinor || lead.potentialValueMinor || 0)}
                          </span>
                        </div>

                        <p className="font-ui text-[11px] text-[var(--muted)] line-clamp-1">
                          {lead.goal}
                        </p>

                        <div className="pt-2 border-t border-[var(--line-soft)] flex items-center justify-between text-[10.5px] font-ui text-[var(--muted-2)]">
                          <span className="uppercase text-[10px] tracking-wider">{lead.source}</span>
                          {stage !== 'converted' && stage !== 'lost' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleAdvanceStage(lead.id, lead.stage)
                              }}
                              className="font-ui text-[11px] text-[var(--accent)] hover:underline font-semibold cursor-pointer transition-colors"
                            >
                              Advance →
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <DataTable
          columns={listColumns}
          data={leads}
          status="success"
          pageSize={12}
          total={leads.length}
          onRowClick={(row) => {
            setSelectedLead(row)
            setDrawerOpen(true)
          }}
        />
      )}

      {/* Modals & Drawers */}
      <LeadModal
        open={leadModalOpen}
        onOpenChange={setLeadModalOpen}
        onLeadCreated={refreshData}
      />

      <LeadDetailDrawer
        lead={selectedLead}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        onLeadUpdated={refreshData}
        onConvert={() => {
          setDrawerOpen(false)
          setOnboardingOpen(true)
        }}
      />

      <MemberOnboardingModal
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        initialLead={selectedLead}
        onMemberCreated={() => {
          if (selectedLead?.id) {
            updateLeadStage(selectedLead.id, 'converted')
          }
          refreshData()
        }}
      />
    </div>
  )
}
