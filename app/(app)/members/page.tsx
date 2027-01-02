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
import { getMembers, normalizeMember, saveMembers } from '@/lib/members'
import { cn, getInitials } from '@/lib/utils'
import { logAuditEvent } from '@/lib/audit'
import type { Member } from '@/types/member'
import { toast } from '@/components/app/ui/toast'
import { isPersonalTrainingMembership } from '@/lib/plan-pricing'
import { toLocalDateStr } from '@/lib/dates'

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
    } else if (statusFilter === 'grace_period') {
      list = list.filter((m) => m.status === 'grace_period')
    } else if (statusFilter === 'at_risk') {
      list = list.filter((m) => m.status === 'inactive' || m.status === 'grace_period')
    } else if (statusFilter === 'inactive') {
      list = list.filter((m) => m.status === 'inactive' || m.status === 'blacklisted')
    }

    if (planFilter !== 'all') {
      list = list.filter((m) => {
        const ms = [...(m.active_memberships || []), ...(m.past_memberships || [])]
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

    if (isTrainerScoped) {
      list = list.filter(
        (m) =>
          m.assigned_trainer_id === user?.id ||
          Boolean(user?.assignedClientIds?.includes(m.id))
      )
    }

    return list
  }

  const refreshMembers = React.useCallback(async () => {
    const localList = getMembers()
    setAllMembersBase(localList)
    setSelectedMember((prev) => (prev ? localList.find((m) => m.id === prev.id) || prev : null))

    if (typeof window !== 'undefined') {
      try {
        const res = await fetch('/api/members?limit=2000', { cache: 'no-store' })
        if (res.ok) {
          const data = await res.json()
          if (
            Array.isArray(data.members) &&
            (data.source === 'database' || data.members.length > 0)
          ) {
            const liveList: Member[] = data.members.map(normalizeMember)
            if (!isTrainerScoped) {
              try {
                localStorage.setItem('dna360_members_synced_db', '1')
              } catch {}
              // Silent write avoids re-triggering useRealtimeSync's dna360_members_updated listener
              saveMembers(liveList, { silent: true })
            }
            setAllMembersBase(liveList)
            setSelectedMember((prev) =>
              prev ? liveList.find((m) => m.id === prev.id) || prev : null
            )
          }
        }
      } catch {
        // Fallback to local members when offline
      }
    }
  }, [isTrainerScoped, user?.id, user?.assignedClientIds])

  // Client-side filtering (no full 678-row DB fetch on every keystroke!)
  useEffect(() => {
    setMembers(applyMemberFilters(allMembersBase))
  }, [allMembersBase, search, statusFilter, planFilter, trainerFilter, isTrainerScoped, user?.id, user?.assignedClientIds])

  // Debounced server search ONLY when searching digits (>=4 chars) so masked phones still resolve!
  useEffect(() => {
    const digits = search.replace(/\D/g, '')
    if (digits.length < 4) return
    const timer = setTimeout(() => {
      fetch(`/api/members?search=${encodeURIComponent(search.trim())}&limit=50`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (Array.isArray(data?.members) && data.members.length > 0) {
            setMembers(data.members.map(normalizeMember))
          }
        })
        .catch(() => null)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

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

  const handleExportCsv = async () => {
    if (!can('members.export') && user?.role.slug.toUpperCase() !== 'OWNER') {
      toast.error('Exporting member PII data is restricted to Club Owner.')
      return
    }

    try {
      const res = await fetch('/api/members/export', { cache: 'no-store' })
      if (!res.ok) {
        const errData = await res.json().catch(() => null)
        toast.error(errData?.error || `Export failed (HTTP ${res.status})`)
        return
      }
      const blob = await res.blob()
      const disp = res.headers.get('content-disposition') || ''
      const match = disp.match(/filename="?([^"]+)"?/)
      const filename = match?.[1] || `dna360_members_${new Date().toISOString().slice(0, 10)}.csv`

      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.setAttribute('href', url)
      link.setAttribute('download', filename)
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      toast.success('Audited members CSV exported with unmasked contacts')
    } catch (err: any) {
      toast.error(err?.message || 'Failed to export members CSV')
    }
  }

  const activeCount = allMembersBase.filter((m) => m.status === 'active').length
  const expiringCount = allMembersBase.filter((m) => m.status === 'expiring_soon').length
  const graceCount = allMembersBase.filter((m) => m.status === 'grace_period').length
  const frozenCount = allMembersBase.filter((m) => String(m.status || '').toLowerCase() === 'frozen').length
  const expiredOrBlockedCount = allMembersBase.filter(
    (m) => m.status === 'inactive' || m.status === 'blacklisted' || m.blacklisted
  ).length
  const atRiskCount = graceCount + expiredOrBlockedCount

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
            {allMembersBase.length} TOTAL · {activeCount} ACTIVE · {expiringCount} EXPIRING · {graceCount} GRACE{frozenCount > 0 ? ` · ${frozenCount} FROZEN` : ''}{expiredOrBlockedCount > 0 ? ` · ${expiredOrBlockedCount} EXPIRED/BLOCKED` : ''}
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
            type="search"
            name="dna360_member_directory_filter"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            data-lpignore="true"
            data-form-type="other"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
            placeholder="Search by name, phone or member ID"
            className="bg-transparent border-none outline-none w-full text-xs text-white placeholder:text-[var(--ink-3)]"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setPage(1)
              }}
              className="text-[var(--ink-3)] hover:text-white transition-colors shrink-0 cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Status Dropdown (all statuses!) */}
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as any)
            setPage(1)
          }}
          aria-label="Filter by status"
          className={cn(
            'console-chip text-xs bg-[var(--surface)] outline-none cursor-pointer',
            statusFilter !== 'all' && 'border-[#4ADE80] text-[#4ADE80]'
          )}
        >
          <option value="all">Status: All</option>
          <option value="active">Active</option>
          <option value="expiring_soon">Expiring Soon</option>
          <option value="grace_period">Grace Period</option>
          <option value="frozen">Frozen</option>
          <option value="inactive">Expired / Blocked</option>
        </select>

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
                const primaryPlan = member.active_memberships?.[0] || member.past_memberships?.[0]
                const planName = primaryPlan?.product_name || 'No active plan'
                const initials = getInitials(member.name)
                const isExpiring = member.status === 'expiring_soon'
                const isFrozen = String(member.status || '').toLowerCase() === 'frozen'
                const isInactive = member.status === 'inactive' || member.status === 'blacklisted'
                const isGrace = member.status === 'grace_period'

                const ptPlan = member.active_memberships?.find(
                  (p) => isPersonalTrainingMembership(p) && p.sessions_total && p.sessions_total > 0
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

                const expiryDateStr = primaryPlan?.expiry_date
                  ? new Date(primaryPlan.expiry_date).toLocaleDateString('en-GB', {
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
                      {member.blacklisted || member.status === 'blacklisted' ? (
                        <span className="tag-pill tag-risk">BLOCKED</span>
                      ) : isFrozen ? (
                        <span className="tag-pill border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#38BDF8]">FROZEN</span>
                      ) : isExpiring ? (
                        <span className="tag-pill tag-warn">EXPIRING</span>
                      ) : isInactive ? (
                        <span className="tag-pill border-white/15 bg-white/5 text-[var(--muted)]">EXPIRED</span>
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
