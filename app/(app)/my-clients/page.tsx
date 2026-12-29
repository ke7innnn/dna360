'use client'

import React, { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Users, AlertTriangle, CheckCircle2, Clock, Dumbbell,
  ArrowRightLeft, MessageSquare, Video, ShieldCheck,
  Plus, Copy, ChevronRight, Search, Check, X, Phone,
  RefreshCw, TrendingUp, SlidersHorizontal, UserCheck
} from 'lucide-react'
import Card from '@/components/app/ui/glass-card'
import Button from '@/components/app/ui/button'
import Badge from '@/components/app/ui/badge'
import PageHeader from '@/components/app/ui/PageHeader'
import { useAuth } from '@/context/AuthContext'
import { toast } from '@/components/app/ui/toast'
import type { TrainerClientSummary, AdaptationPolicy } from '@/types/training'
import { cn } from '@/lib/utils'

import { getStoredMembers } from '@/lib/members'
import { getStoredPTSessions } from '@/lib/trainers'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { openExternalUrl } from '@/lib/mobile-links'

/** Real programme progress from package activation/expiry dates. */
function weekProgress(start?: string | null, end?: string | null) {
  if (!start || !end) return { current: 1, total: 1 }
  const s = new Date(start).getTime()
  const e = new Date(end).getTime()
  if (isNaN(s) || isNaN(e) || e <= s) return { current: 1, total: 1 }
  const total = Math.max(1, Math.ceil((e - s) / (7 * 86400000)))
  const current = Math.min(total, Math.max(1, Math.ceil((Date.now() - s) / (7 * 86400000))))
  return { current, total }
}

/** Opens a WhatsApp chat with the client (trainer → client). */
function openClientWhatsApp(phone: string, name: string, trainerName?: string) {
  const digits = (phone || '').replace(/\D/g, '')
  if (!digits) return
  const text = encodeURIComponent('Hi ' + name.split(' ')[0] + ', this is ' + (trainerName || 'your trainer') + ' from DNA 360.')
  openExternalUrl('https://wa.me/' + (digits.length === 10 ? '91' + digits : digits) + '?text=' + text)
}

// ─── Real Member Client Roster (§6) ───
// Derived directly from the real gym member database (0 fake dummy clients or duplicate IDs)
function buildRealInitialRoster(currentUser?: any): TrainerClientSummary[] {
  if (typeof window === 'undefined') return []
  const members = getStoredMembers()
  const isScopedTrainer =
    currentUser &&
    Array.isArray(currentUser.assignedClientIds) &&
    currentUser.assignedClientIds.length > 0 &&
    !['owner_admin', 'owner', 'head_trainer'].includes(String(currentUser.role?.slug || '').toLowerCase())

  const ptLogs = getStoredPTSessions()
  const ptClients = members.filter((m) => {
    const trainedByCurrent =
      currentUser?.id &&
      ptLogs.some(
        (l) =>
          l.clientId === m.id &&
          (l.trainerId === currentUser.id ||
            (currentUser.name && l.trainerName?.toLowerCase() === currentUser.name.toLowerCase()))
      )
    if (isScopedTrainer) {
      return (
        currentUser.assignedClientIds.includes(m.id) ||
        m.assigned_trainer_id === currentUser.id ||
        (currentUser.name && m.assigned_trainer_name?.toLowerCase() === currentUser.name.toLowerCase()) ||
        trainedByCurrent
      )
    }
    return (
      m.assigned_trainer_id ||
      trainedByCurrent ||
      m.active_memberships.some((ms) => ms.product_name?.toLowerCase().includes('pt') || ms.product_name?.toLowerCase().includes('pilates'))
    )
  })

  return ptClients.slice(0, 100).map((m) => {
    const ptMs = m.active_memberships.find(
      (ms) => ms.product_name?.toLowerCase().includes('pt') || ms.product_name?.toLowerCase().includes('pilates')
    )
    return {
      memberId: m.id,
      memberName: m.name,
      memberCode: m.member_code,
      phone: m.phone,
      programName: ptMs?.product_name || 'No active PT package',
      coachingMode: m.assigned_trainer_id ? 'TRAINER_LED' : 'SELF_COACHED',
      weekCurrent: weekProgress(ptMs?.activation_date, ptMs?.expiry_date).current,
      weekTotal: weekProgress(ptMs?.activation_date, ptMs?.expiry_date).total,
      adherencePct: m.attendance_streak > 0 ? Math.min(95, 55 + m.attendance_streak * 8) : 42,
      lastLoggedSessionDate: m.last_visit_at || '',
      ptSessionsRemaining: ptMs?.sessions_remaining ?? 0,
      ptSessionsTotal: ptMs?.sessions_total ?? 0,
      ptTier: ptMs?.product_name?.toLowerCase().includes('elite') ? 'Elite PT' : 'Premium PT',
      deviationCount: 0,
      hasUnreadNotes: false,
      pendingFormChecks: 0,
    }
  })
}

export default function TrainerClientsPage() {
  const { user } = useAuth()
  const [clients, setClients] = useState<TrainerClientSummary[]>([])
  const [adherenceAlerts, setAdherenceAlerts] = useState<{ memberId: string; memberName: string; daysInactive: number }[]>([])
  const [loading, setLoading] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  // Client Inspection Drawer
  const [selectedClient, setSelectedClient] = useState<TrainerClientSummary | null>(null)
  const [coachNoteText, setCoachNoteText] = useState('')
  const [isSigningOff, setIsSigningOff] = useState(false)

  // Program Assign Modal
  const [assignModalOpen, setAssignModalOpen] = useState(false)
  const [assignPolicy, setAssignPolicy] = useState<AdaptationPolicy>('FLEXIBLE')
  const [availablePrograms, setAvailablePrograms] = useState<any[]>([])
  const [selectedProgramId, setSelectedProgramId] = useState('')
  const [isAssigningProgram, setIsAssigningProgram] = useState(false)

  const loadTrainerData = React.useCallback(async () => {
    try {
      const res = await fetch('/api/training/trainer/clients')
      if (res.ok) {
        const data = await res.json()
        setClients(Array.isArray(data.clients) ? data.clients : [])
        setAdherenceAlerts(data.adherenceAlerts || [])
      } else {
        setClients(buildRealInitialRoster(user))
      }
    } catch (e) {
      console.error('Failed to load trainer clients', e)
      setClients(buildRealInitialRoster(user))
    } finally {
      setLoading(false)
    }
  }, [user])

  useEffect(() => {
    loadTrainerData()
  }, [loadTrainerData])

  useEffect(() => {
    if (!assignModalOpen || availablePrograms.length > 0) return
    fetch('/api/training/programs')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const list = Array.isArray(data?.gymPrograms) ? data.gymPrograms : []
        setAvailablePrograms(list)
        if (list[0]?.id) setSelectedProgramId(list[0].id)
      })
      .catch(() => null)
  }, [assignModalOpen, availablePrograms.length])

  useRealtimeSync({
    tables: ['Member', 'Membership', 'MemberProgram', 'PTSessionLog', 'WorkoutSession'],
    onSync: loadTrainerData,
    localEvents: ['dna360_members_updated', 'dna360_pt_sessions_updated'],
    channelKey: 'trainer_clients',
  })

  // Sign off PT Session (§8.7)
  const handleSignOffPT = async (memberId: string) => {
    setIsSigningOff(true)
    const note = coachNoteText || 'Standard 1-on-1 PT Session Delivered'
    try {
      const res = await fetch('/api/training/trainer/deduct-pt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId,
          note,
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        toast.success(`PT Session Signed Off`, {
          description: `Member remaining balance: ${data.remainingSessions} sessions.`,
        })
        setCoachNoteText('')
        window.dispatchEvent(new Event('dna360_pt_sessions_updated'))
        await loadTrainerData()
        if (selectedClient && selectedClient.memberId === memberId) {
          setSelectedClient((prev) => (prev ? { ...prev, ptSessionsRemaining: data.remainingSessions } : null))
        }
      } else {
        toast.error(data.error || 'Could not deduct PT session')
      }
    } catch {
      toast.error('Network error while recording PT session')
    } finally {
      setIsSigningOff(false)
    }
  }

  const handleAssignProgram = async () => {
    if (!selectedClient || !selectedProgramId) return
    setIsAssigningProgram(true)
    try {
      const res = await fetch('/api/training/trainer/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: selectedClient.memberId,
          programId: selectedProgramId,
          adaptationPolicy: assignPolicy,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || 'Failed to assign program')
      } else {
        toast.success('Program assigned to client', {
          description: `Syncing workout split to ${selectedClient.memberName}'s portal.`,
        })
        setAssignModalOpen(false)
        await loadTrainerData()
      }
    } catch {
      toast.error('Network error while assigning program')
    } finally {
      setIsAssigningProgram(false)
    }
  }

  // Filtered clients list (sorted by adherence ascending per specification §6)
  const filteredClients = clients
    .filter(
      (c) =>
        c.memberName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.memberCode.toLowerCase().includes(searchQuery.toLowerCase())
    )
    .sort((a, b) => a.adherencePct - b.adherencePct)

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-16 select-none">
      {/* 1. Standard PageHeader */}
      <PageHeader
        eyebrow="OPERATIONS · PT COACHING"
        title="Trainer Coaching Roster & PT"
        description="Sorted by adherence ascending — prioritize members who are falling off schedule (§6)."
        actions={
          <div className="flex items-center gap-3">
            <div className="relative min-w-[240px]">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
              <input
                type="text"
                placeholder="Search clients by name or code..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-8 h-[38px] rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--line)] text-white font-ui text-xs focus:border-[var(--accent)] focus:outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-white p-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        }
      />

      {/* 2. Adherence Alerts Banner (§7) */}
      {adherenceAlerts.length > 0 && (
        <Card className="p-4 bg-[rgba(245,158,11,0.06)] border-[rgba(245,158,11,0.25)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[rgba(245,158,11,0.15)] text-[var(--amber)] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-xs font-semibold text-white uppercase tracking-wider font-ui">
                Adherence Alert · {adherenceAlerts.length} Client(s) Inactive ≥ 5 Days
              </h4>
              <p className="text-xs text-[var(--ink-2)] mt-0.5 font-ui">
                {adherenceAlerts.map((a) => `${a.memberName} (${a.daysInactive}d inactive)`).join(' · ')}
              </p>
            </div>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const firstAlert = adherenceAlerts[0]
              const match = firstAlert ? clients.find((c) => c.memberId === firstAlert.memberId) : null
              if (match?.phone) {
                openClientWhatsApp(match.phone, match.memberName, user?.name)
              } else {
                toast.error('No phone number found for flagged client')
              }
            }}
            className="text-xs text-[var(--amber)] border-[rgba(245,158,11,0.3)] shrink-0 cursor-pointer"
          >
            Message Top Inactive
          </Button>
        </Card>
      )}

      {/* 3. Client Roster Table (§6) */}
      <Card className="p-0 border-[var(--line)] overflow-hidden">
        {filteredClients.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-[var(--surface-2)] flex items-center justify-center mx-auto text-[var(--muted)]">
              <Search className="w-5 h-5" />
            </div>
            <h3 className="font-ui font-semibold text-sm text-[var(--ink)]">No coached clients matched your search</h3>
            <p className="font-ui text-xs text-[var(--muted)] max-w-sm mx-auto">
              Try searching by partial member name or member code.
            </p>
            {searchQuery && (
              <Button variant="secondary" size="sm" onClick={() => setSearchQuery('')}>
                Clear search query
              </Button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--surface-2)] text-[10.5px] font-sans font-semibold uppercase tracking-[0.14em] text-[var(--muted)] border-b border-[var(--line)]">
                <tr>
                  <th className="py-3.5 px-4">Member</th>
                  <th className="py-3.5 px-3">Programme</th>
                  <th className="py-3.5 px-3">Adherence (Ascending)</th>
                  <th className="py-3.5 px-3">Last Logged</th>
                  <th className="py-3.5 px-3">PT Remaining</th>
                  <th className="py-3.5 px-3">Deviations</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {filteredClients.map((client) => {
                  const isFallingOff = client.adherencePct < 60

                  return (
                    <tr
                      key={client.memberId}
                      className="hover:bg-[var(--surface-2)] transition-colors cursor-pointer group"
                      onClick={() => setSelectedClient(client)}
                    >
                      {/* Member */}
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-white font-ui group-hover:text-[var(--accent)] transition-colors">
                          {client.memberName}
                        </div>
                        <div className="text-[11px] text-[var(--muted)] font-sans tabular-nums mt-0.5">
                          {client.memberCode} · {client.phone}
                        </div>
                      </td>

                      {/* Programme */}
                      <td className="py-3 px-3 text-[var(--ink-2)]">
                        <div className="font-ui font-medium">{client.programName}</div>
                        <div className="text-[11px] text-[var(--muted)] font-sans tabular-nums mt-0.5">
                          Week {client.weekCurrent} of {client.weekTotal}
                        </div>
                      </td>

                      {/* Adherence Progress */}
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-20 h-1.5 rounded-full bg-[var(--surface-2)] overflow-hidden border border-[var(--line-soft)]">
                            <div
                              style={{ width: `${client.adherencePct}%` }}
                              className={`h-full transition-all duration-300 ${
                                isFallingOff ? 'bg-[#EF4444]' : 'bg-[#10B981]'
                              }`}
                            />
                          </div>
                          <span
                            className={`font-sans font-bold tabular-nums text-xs ${
                              isFallingOff ? 'text-[#EF4444]' : 'text-[#10B981]'
                            }`}
                          >
                            {client.adherencePct}%
                          </span>
                        </div>
                      </td>

                      {/* Last Logged */}
                      <td className="py-3 px-3 font-sans tabular-nums text-[var(--muted)] text-xs">
                        {client.lastLoggedSessionDate
                          ? new Date(client.lastLoggedSessionDate).toLocaleDateString('en-IN', {
                              day: 'numeric',
                              month: 'short',
                            })
                          : 'Never'}
                      </td>

                      {/* PT Remaining */}
                      <td className="py-3 px-3">
                        <span className="font-sans font-bold text-white text-xs tabular-nums">
                          {client.ptSessionsRemaining}
                        </span>
                        <span className="text-[11px] text-[var(--muted)] font-sans tabular-nums ml-1">
                          / {client.ptSessionsTotal}
                        </span>
                      </td>

                      {/* Deviations */}
                      <td className="py-3 px-3">
                        {client.deviationCount > 0 ? (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[rgba(245,158,11,0.15)] text-[#F59E0B] border border-[rgba(245,158,11,0.3)] font-sans font-medium">
                            {client.deviationCount} deviations
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-[var(--muted-2)] font-sans">
                            On plan
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={(e) => {
                              e.stopPropagation()
                              openClientWhatsApp(client.phone, client.memberName, user?.name)
                            }}
                            className="text-xs h-7 px-2.5 text-emerald-400"
                          >
                            WhatsApp
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedClient(client)
                            }}
                            className="text-xs h-7 px-2.5"
                          >
                            Details
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleSignOffPT(client.memberId)
                            }}
                            className="text-xs h-7 px-2.5"
                          >
                            Sign Off
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* 4. Client Inspection Slide-Over Drawer */}
      <AnimatePresence>
        {selectedClient && (
          <div className="fixed inset-0 z-50 overflow-hidden flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/70 backdrop-blur-sm"
              onClick={() => setSelectedClient(null)}
            />

            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="relative w-full max-w-md bg-[#0C1019] border-l border-[var(--line)] h-full p-6 shadow-2xl flex flex-col justify-between overflow-y-auto z-10 font-ui"
            >
              <div>
                <div className="flex items-center justify-between border-b border-[var(--line)] pb-4">
                  <div>
                    <h3 className="text-lg font-bold text-white font-ui">{selectedClient.memberName}</h3>
                    <p className="text-xs text-[var(--muted)] font-sans tabular-nums mt-0.5">
                      {selectedClient.memberCode} · {selectedClient.phone}
                    </p>
                  </div>
                  <button
                    onClick={() => setSelectedClient(null)}
                    className="p-1 rounded-lg hover:bg-[var(--surface-2)] text-[var(--muted)] hover:text-white cursor-pointer transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="mt-6 space-y-4">
                  {/* Status Card */}
                  <div className="p-4 rounded-xl bg-[var(--surface)] border border-[var(--line)]">
                    <span className="text-[10.5px] font-sans font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                      Current Programme
                    </span>
                    <h4 className="text-sm font-semibold text-white mt-1">{selectedClient.programName}</h4>
                    <div className="flex items-center justify-between text-xs text-[var(--muted)] mt-2 font-sans tabular-nums">
                      <span>Week {selectedClient.weekCurrent} of {selectedClient.weekTotal}</span>
                      <span>{selectedClient.adherencePct}% Adherence</span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setAssignModalOpen((v) => !v)}
                      className="mt-3 w-full justify-center text-xs"
                    >
                      {assignModalOpen ? 'Hide Assign Program' : 'Assign / Switch Program'}
                    </Button>
                    {assignModalOpen && (
                      <div className="mt-3 pt-3 border-t border-[var(--line)] space-y-2.5">
                        <select
                          value={selectedProgramId}
                          onChange={(e) => setSelectedProgramId(e.target.value)}
                          className="w-full h-8 px-2.5 text-xs rounded-lg bg-[var(--surface-2)] border border-[var(--line)] text-white"
                        >
                          {availablePrograms.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.weeks}w · {p.daysPerWeek}d/wk)
                            </option>
                          ))}
                        </select>
                        <select
                          value={assignPolicy}
                          onChange={(e) => setAssignPolicy(e.target.value as AdaptationPolicy)}
                          className="w-full h-8 px-2.5 text-xs rounded-lg bg-[var(--surface-2)] border border-[var(--line)] text-white"
                        >
                          <option value="FLEXIBLE">Flexible Adaptation</option>
                          <option value="SWAP_ONLY">Swap Similar Only</option>
                          <option value="LOCKED">Strict Trainer Lock</option>
                        </select>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={isAssigningProgram || !selectedProgramId}
                          onClick={handleAssignProgram}
                          className="w-full justify-center text-xs"
                        >
                          {isAssigningProgram ? 'Assigning...' : 'Confirm Program Assignment'}
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* PT Sessions Ledger */}
                  <div className="p-4 rounded-xl bg-[var(--surface)] border border-[var(--line)] space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-white">PT Balance</span>
                      <span className="text-sm font-bold text-[#60A5FA] font-sans tabular-nums">
                        {selectedClient.ptSessionsRemaining} Sessions Left
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--muted)] font-ui leading-relaxed">
                      Session completion deducts 1 credit from the member’s package and logs an immutable audit trail entry.
                    </div>
                    <textarea
                      placeholder="Coaching notes for today's session (e.g. focused on barbell hip thrust mechanics)..."
                      value={coachNoteText}
                      onChange={(e) => setCoachNoteText(e.target.value)}
                      rows={3}
                      className="w-full p-2.5 text-xs rounded-lg bg-[var(--surface-2)] border border-[var(--line)] text-white focus:border-[var(--accent)] focus:outline-none placeholder:text-[var(--muted-2)] font-ui"
                    />
                    <Button
                      variant="primary"
                      size="md"
                      onClick={() => handleSignOffPT(selectedClient.memberId)}
                      disabled={isSigningOff || selectedClient.ptSessionsRemaining <= 0}
                      className="w-full justify-center"
                    >
                      {isSigningOff ? 'Recording Session...' : 'Sign Off 1-on-1 PT Session'}
                    </Button>
                  </div>
                </div>
              </div>

              <div className="pt-6 border-t border-[var(--line)] flex gap-3">
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => openClientWhatsApp(selectedClient.phone, selectedClient.memberName, user?.name)}
                  className="flex-1 justify-center bg-emerald-600 hover:bg-emerald-500"
                >
                  WhatsApp Client
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => setSelectedClient(null)}
                  className="flex-1 justify-center"
                >
                  Close
                </Button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
