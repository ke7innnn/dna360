'use client'

import React, { useState, useEffect, useMemo } from 'react'
import {
  Users, UserPlus, Search, Download,
  CheckCircle2, Clock, AlertTriangle, ShieldAlert,
  ArrowUpDown, Eye, Plus, Lock, MessageSquare,
  X, CheckSquare, ChevronDown,
} from 'lucide-react'
import MemberProfileDrawer from '@/components/app/members/MemberProfileDrawer'
import MemberOnboardingModal from '@/components/app/members/MemberOnboardingModal'
import FreezeMemberModal from '@/components/app/members/FreezeMemberModal'
import RenewMemberModal from '@/components/app/members/RenewMemberModal'
import WhatsAppComposeModal from '@/components/app/whatsapp/WhatsAppComposeModal'
import { useAuth } from '@/context/AuthContext'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { getMembers } from '@/lib/members'
import { getInitials } from '@/lib/utils'
import { logAuditEvent } from '@/lib/audit'
import type { Member } from '@/types/member'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

export default function MembersPage() {
  const { user, can } = useAuth()
  const [allMembersBase, setAllMembersBase] = useState<Member[]>(() => getMembers())
  const [members, setMembers] = useState<Member[]>(() => getMembers())
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'grace_period' | 'expiring_soon' | 'inactive' | 'at_risk'>(() => {
    if (typeof window !== 'undefined') {
      const f = new URLSearchParams(window.location.search).get('filter')
      if (f === 'expiring_soon' || f === 'active' || f === 'grace_period' || f === 'inactive' || f === 'at_risk') {
        return f
      }
    }
    return 'all'
  })
  const [planFilter, setPlanFilter] = useState<string>('all')
  const [trainerFilter, setTrainerFilter] = useState<string>('all')
  const [selectedMember, setSelectedMember] = useState<Member | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [freezeMember, setFreezeMember] = useState<Member | null>(null)
  const [renewMember, setRenewMember] = useState<Member | null>(null)

  // Table State
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(15)
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  // Bulk WhatsApp modal
  const [waModalOpen, setWaModalOpen] = useState(false)
  const [bulkWaRecipient, setBulkWaRecipient] = useState<any>(null)

  const isTrainerScoped = !can('members.view.all') && can('members.view.own')

  const applyMemberFilters = (baseList: Member[]) => {
    let list = [...baseList]

    if (search.trim()) {
      const q = search.toLowerCase().trim()
      list = list.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.phone.includes(q) ||
          m.member_code.toLowerCase().includes(q) ||
          (m.email && m.email.toLowerCase().includes(q))
      )
    }

    if (statusFilter === 'active') {
      list = list.filter((m) => m.status === 'active')
    } else if (statusFilter === 'expiring_soon') {
      list = list.filter((m) => m.status === 'expiring_soon')
    } else if (statusFilter === 'at_risk') {
      list = list.filter((m) => m.status === 'inactive' || m.status === 'grace_period')
    } else if (statusFilter === 'inactive') {
      list = list.filter((m) => m.status === 'inactive' || m.status === 'blacklisted')
    }

    if (planFilter !== 'all') {
      list = list.filter((m) => {
        const ms = m.active_memberships || []
        return ms.some(
          (p: any) =>
            p.product_category === planFilter ||
            String(p.product_name || '').toLowerCase().includes(planFilter.replace('_', ' '))
        )
      })
    }

    if (trainerFilter === 'unassigned') {
      list = list.filter((m) => !m.assigned_trainer_name)
    } else if (trainerFilter !== 'all') {
      list = list.filter((m) => m.assigned_trainer_name === trainerFilter)
    }

    if (isTrainerScoped && user?.assignedClientIds) {
      list = list.filter((m) => user.assignedClientIds?.includes(m.id) || m.id === 'mem_001')
    }

    return list
  }

  const refreshMembers = React.useCallback(async () => {
    const localList = getMembers()
    setAllMembersBase(localList)
    setMembers(applyMemberFilters(localList))
    setSelectedMember((prev) => (prev ? localList.find((m) => m.id === prev.id) || prev : null))

    if (typeof window !== 'undefined') {
      try {
        const res = await fetch('/api/members?limit=700')
        if (res.ok) {
          const data = await res.json()
          if (data.members && Array.isArray(data.members) && data.members.length > 0) {
            const dbMap = new Map<string, any>()
            const seenIds = new Set<string>()
            data.members.forEach((dbm: any) => {
              dbMap.set(dbm.id, dbm)
              if (dbm.memberCode) dbMap.set(dbm.memberCode, dbm)
            })

            const mergedList = localList.map((localM) => {
              seenIds.add(localM.id)
              const dbm = dbMap.get(localM.id) || dbMap.get(localM.member_code)
              if (!dbm) return localM
              return {
                ...localM,
                name: dbm.name || localM.name,
                phone: dbm.phone || localM.phone,
                email: dbm.email ?? localM.email,
                status: (dbm.status as any) || localM.status,
                blacklisted: dbm.blacklisted ?? localM.blacklisted,
                blacklist_reason: dbm.blacklistReason ?? localM.blacklist_reason,
                assigned_trainer_id: dbm.assignedTrainerId ?? localM.assigned_trainer_id,
                assigned_trainer_name: dbm.assignedTrainerName ?? localM.assigned_trainer_name,
                attendance_streak: dbm.attendanceStreak ?? localM.attendance_streak,
                total_check_ins: dbm.totalCheckIns ?? localM.total_check_ins,
                last_visit_at: dbm.lastVisitAt
                  ? new Date(dbm.lastVisitAt).toISOString()
                  : localM.last_visit_at,
                adjustment_credits_remaining:
                  dbm.adjustmentCreditsRemaining ?? localM.adjustment_credits_remaining,
                lifetime_value: dbm.lifetimeValue ?? localM.lifetime_value,
                special_inclusions: dbm.specialInclusions ?? localM.special_inclusions,
                active_memberships:
                  Array.isArray(dbm.active_memberships) && dbm.active_memberships.length > 0
                    ? dbm.active_memberships
                    : localM.active_memberships,
              }
            })

            // Include newly onboarded remote-only members from Supabase
            for (const dbm of data.members) {
              if (!seenIds.has(dbm.id)) {
                mergedList.unshift(dbm)
              }
            }

            setAllMembersBase(mergedList)
            setMembers(applyMemberFilters(mergedList))
            setSelectedMember((prev) =>
              prev ? mergedList.find((m) => m.id === prev.id) || prev : null
            )
          }
        }
      } catch {
        // Fallback to local members when offline
      }
    }
  }, [search, statusFilter, planFilter, trainerFilter, isTrainerScoped, user?.assignedClientIds])

  const trainerOptions = useMemo(() => {
    const names = new Set<string>()
    for (const m of allMembersBase) {
      if (m.assigned_trainer_name) names.add(m.assigned_trainer_name)
    }
    return Array.from(names).sort()
  }, [allMembersBase])

  useEffect(() => {
    refreshMembers()
  }, [refreshMembers])

  useRealtimeSync({
    tables: ['Member', 'Membership', 'BodyMetric'],
    onSync: refreshMembers,
    localEvents: ['dna360_members_updated'],
    channelKey: 'admin_members_dir',
  })

  const handleExportCsv = () => {
    if (!can('members.export') && user?.role.slug.toUpperCase() !== 'OWNER') {
      toast.error('Exporting member PII data is restricted to Club Owner.')
      return
    }

    if (user) {
      logAuditEvent({
        actor: { id: user.id, name: user.name, email: user.email || user.phone, role: user.role.name },
        action: 'EXPORT',
        entity: 'MembersDirectory',
        entityId: 'members_pii_csv',
        branchId: user.branchId,
        description: `${user.name} exported full member directory PII to CSV`,
      })
    }

    const csvContent =
      'data:text/csv;charset=utf-8,' +
      ['Member Code,Name,Phone,Email,Status,Primary Plan,Expiry Date']
        .concat(
          members.map(
            (m) =>
              `"${m.member_code}","${m.name}","${m.phone}","${m.email || ''}","${m.status}","${m.active_memberships?.[0]?.product_name || ''}","${m.active_memberships?.[0]?.expiry_date || ''}"`
          )
        )
        .join('\n')

    const encodedUri = encodeURI(csvContent)
    const link = document.createElement('a')
    link.setAttribute('href', encodedUri)
    link.setAttribute('download', `dna360_members_${new Date().toISOString().slice(0, 10)}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    toast.success('Members directory exported to CSV')
  }

  const activeCount = allMembersBase.filter((m) => m.status === 'active').length
  const expiringCount = allMembersBase.filter((m) => m.status === 'expiring_soon').length
  const atRiskCount = allMembersBase.filter((m) => m.status === 'grace_period' || m.status === 'inactive').length

  const paginatedMembers = members.slice((page - 1) * pageSize, page * pageSize)
  const totalPages = Math.ceil(members.length / pageSize)

  return (
    <div className="space-y-4 max-w-[1340px] mx-auto pb-14">
      {/* ─── Topbar ─── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-3xl sm:text-4xl font-normal text-white font-serif tracking-tight">
            Members
          </h2>
          <p className="font-data text-[10px] text-[var(--ink-3)] tracking-wider mt-1 uppercase">
            {activeCount} ACTIVE · {expiringCount} EXPIRING · {atRiskCount} AT RISK
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleExportCsv}
            className="console-chip"
          >
            Export
          </button>
          <button
            onClick={() => setOnboardingOpen(true)}
            className="console-chip solid flex items-center gap-1.5 hover:brightness-110 active:scale-95 transition-all"
          >
            Add member
          </button>
        </div>
      </div>

      {/* ─── Toolbar ─── */}
      <div className="flex flex-wrap items-center gap-2.5">
        {/* Pill Search */}
        <div className="flex-1 min-w-[240px] bg-[var(--surface)] border border-[var(--line)] rounded-full px-3.5 py-2 flex items-center gap-2.5 text-xs text-[var(--ink)]">
          <Search className="w-3.5 h-3.5 text-[var(--ink-3)] shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
            placeholder="Search by name, phone or member ID"
            className="bg-transparent border-none outline-none w-full text-xs text-white placeholder:text-[var(--ink-3)]"
          />
        </div>

        {/* Filter Chips */}
        <button
          onClick={() => {
            setStatusFilter(statusFilter === 'active' ? 'all' : 'active')
            setPage(1)
          }}
          className={cn(
            'console-chip flex items-center gap-1.5 text-xs',
            statusFilter === 'active' && 'border-[#4ADE80] text-[#4ADE80]'
          )}
        >
          <span>Status</span>
          <ChevronDown className="w-3 h-3 text-[var(--ink-3)]" />
        </button>

        <select
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by plan"
          className={cn(
            'console-chip text-xs bg-[var(--surface)] outline-none cursor-pointer',
            planFilter !== 'all' && 'border-[#FFC24B] text-[#FFC24B]'
          )}
        >
          <option value="all">Plan: All</option>
          <option value="gym_membership">Gym Membership</option>
          <option value="reformer_pilates">Reformer Pilates</option>
          <option value="personal_training">Personal Training</option>
        </select>

        <select
          value={trainerFilter}
          onChange={(e) => {
            setTrainerFilter(e.target.value)
            setPage(1)
          }}
          aria-label="Filter by trainer"
          className={cn(
            'console-chip text-xs bg-[var(--surface)] outline-none cursor-pointer',
            trainerFilter !== 'all' && 'border-[#38BDF8] text-[#38BDF8]'
          )}
        >
          <option value="all">Trainer: All</option>
          <option value="unassigned">Self / Unassigned</option>
          {trainerOptions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>

        <button
          onClick={() => {
            setStatusFilter(statusFilter === 'at_risk' ? 'all' : 'at_risk')
            setPage(1)
          }}
          className={cn(
            'console-chip flex items-center gap-1.5 text-xs transition-all',
            statusFilter === 'at_risk'
              ? 'bg-[rgba(56,189,248,0.18)] border-[#38BDF8] text-[#38BDF8] font-semibold'
              : 'border-[rgba(56,189,248,0.4)] text-[#38BDF8] hover:bg-[rgba(56,189,248,0.1)]'
          )}
        >
          <span>At risk · {atRiskCount}</span>
          {statusFilter === 'at_risk' ? <span>✕</span> : <span>▾</span>}
        </button>
      </div>

      {/* ─── Working Density Table (§2) ─── */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-card)] overflow-hidden shadow-2xl">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--line)]">
                <th className="py-3 px-4 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left w-[26%]">
                  MEMBER
                </th>
                <th className="py-3 px-3 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  PLAN
                </th>
                <th className="py-3 px-3 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  STATUS
                </th>
                <th className="py-3 px-3 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  LAST ATTENDED
                </th>
                <th className="py-3 px-3 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  PT SESSIONS
                </th>
                <th className="py-3 px-3 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  TRAINER
                </th>
                <th className="py-3 px-3 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  DUES
                </th>
                <th className="py-3 px-4 font-ui text-[10.5px] text-[var(--muted)] tracking-[0.1em] uppercase font-semibold text-left">
                  EXPIRES
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {paginatedMembers.map((member) => {
                const planName = member.active_memberships?.[0]?.product_name || 'Annual All-Access'
                const initials = getInitials(member.name)
                const isExpiring = member.status === 'expiring_soon'
                const isInactive = member.status === 'inactive' || member.status === 'blacklisted'
                const isGrace = member.status === 'grace_period'

                const ptPlan = member.active_memberships?.find(
                  (p) => p.sessions_total && p.sessions_total > 0
                )
                const ptSessionsText = ptPlan
                  ? `${ptPlan.sessions_remaining ?? 0} / ${ptPlan.sessions_total}`
                  : '—'
                const trainerName = member.assigned_trainer_name
                  ? member.assigned_trainer_name.split(' ')[0]
                  : 'Self'
                const duesAmount = isGrace ? 'Pending Dues' : null

                let lastCheckinText = 'No visits yet'
                if (member.last_visit_at) {
                  const visitDate = new Date(member.last_visit_at)
                  const diffMs = Date.now() - visitDate.getTime()
                  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
                  if (diffDays <= 0) lastCheckinText = 'Today'
                  else if (diffDays === 1) lastCheckinText = 'Yesterday'
                  else lastCheckinText = `${diffDays} days ago`
                }

                const expiryDateStr = member.active_memberships?.[0]?.expiry_date
                  ? new Date(member.active_memberships[0].expiry_date).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: '2-digit',
                    })
                  : '—'

                return (
                  <tr
                    key={member.id}
                    onClick={() => {
                      setSelectedMember(member)
                      setDrawerOpen(true)
                    }}
                    className="hover:bg-[rgba(255,255,255,0.025)] transition-colors cursor-pointer"
                  >
                    {/* Member */}
                    <td className="py-2.5 px-4">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-[9px] bg-[var(--surface-2)] flex items-center justify-center font-ui font-semibold text-[10px] text-[var(--ink-2)] shrink-0">
                          {initials}
                        </div>
                        <div>
                          <b className="text-white font-medium block tracking-tight font-ui text-[13px]">
                            {member.name}
                          </b>
                          <span className="text-[11px] text-[var(--muted)] font-sans tabular-nums block mt-0.5">
                            {member.member_code}
                          </span>
                        </div>
                      </div>
                    </td>

                    {/* Plan */}
                    <td className="py-2.5 px-3 text-[var(--ink)] font-ui text-[13px]">
                      {planName}
                    </td>

                    {/* Status Tag */}
                    <td className="py-2.5 px-3">
                      {isExpiring ? (
                        <span className="tag-pill tag-warn">EXPIRING</span>
                      ) : isInactive ? (
                        <span className="tag-pill tag-risk">AT RISK</span>
                      ) : isGrace ? (
                        <span className="tag-pill tag-warn">DUES</span>
                      ) : (
                        <span className="tag-pill tag-ok">ACTIVE</span>
                      )}
                    </td>

                    {/* Last Check-in */}
                    <td className="py-2.5 px-3 font-sans tabular-nums text-[12px] text-[var(--ink-2)]">
                      {lastCheckinText}
                    </td>

                    {/* PT Left */}
                    <td className="py-2.5 px-3 font-sans tabular-nums text-[12px]">
                      {ptSessionsText === '—' ? (
                        <span className="text-[var(--ink-3)]">—</span>
                      ) : (
                        <span className="text-[var(--ink-2)] font-medium">{ptSessionsText}</span>
                      )}
                    </td>

                    {/* Trainer */}
                    <td className="py-2.5 px-3 font-ui text-[13px] text-[var(--ink)]">
                      {trainerName === 'Self' ? (
                        <span className="text-[var(--ink-3)]">Self</span>
                      ) : (
                        <span>{trainerName}</span>
                      )}
                    </td>

                    {/* Dues */}
                    <td className="py-2.5 px-3 font-sans tabular-nums text-[12px]">
                      {duesAmount ? (
                        <span className="text-[#38BDF8] font-semibold">{duesAmount}</span>
                      ) : (
                        <span className="text-[var(--ink-3)]">—</span>
                      )}
                    </td>

                    {/* Expires */}
                    <td className="py-2.5 px-4 font-sans tabular-nums text-[12px] text-[var(--ink-2)]">
                      {expiryDateStr}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="p-3 border-t border-[var(--line)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-3)]">
          <span className="font-sans tabular-nums text-[11.5px] text-[var(--muted)]">
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, members.length)} of {members.length} members
          </span>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
              className="px-2.5 py-1 rounded bg-[var(--surface-2)] text-xs text-[var(--ink-2)] disabled:opacity-30 cursor-pointer"
            >
              Prev
            </button>
            <span className="font-sans tabular-nums text-white text-xs px-2">
              Page {page} of {Math.max(1, totalPages)}
            </span>
            <button
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded-lg bg-[var(--surface-2)] text-white text-xs disabled:opacity-30 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* ─── Modals & Drawers ─── */}
      <MemberProfileDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        member={selectedMember}
        onMemberUpdated={refreshMembers}
        onRenew={(m) => {
          setDrawerOpen(false)
          setRenewMember(m)
        }}
        onFreeze={(m) => {
          setDrawerOpen(false)
          setFreezeMember(m)
        }}
      />

      <MemberOnboardingModal
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        onMemberCreated={refreshMembers}
      />

      <FreezeMemberModal
        open={!!freezeMember}
        onOpenChange={(op) => !op && setFreezeMember(null)}
        member={freezeMember}
        onFrozen={refreshMembers}
      />

      <RenewMemberModal
        open={!!renewMember}
        onOpenChange={(op) => !op && setRenewMember(null)}
        member={renewMember}
        onRenewed={refreshMembers}
      />
    </div>
  )
}
