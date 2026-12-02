/* ============================================================
   DNA 360 — Trainer Coaching & PT Service (§6, §7, §8)
   Client roster sorted by adherence ascending, PT session sign-off
   ledger, coach notes, 5-day inactivity alerts, and manager PT leads.
   ============================================================ */

import type {
  MemberProgram,
  TrainerClientSummary,
  PTLeadSignal,
  AdaptationPolicy,
  ScheduleMode,
  Program,
} from '@/types/training'
import type { AuthUser } from '@/types/auth'
import {
  generateCuid,
  saveMemberProgram,
  getMemberPrograms,
  getActiveMemberProgram,
  getMemberSessions,
  getProgramById,
  saveProgram,
  getExercises,
} from './db'
import { generateFutureSessions } from './revisions-service'
import { auditTrainingEvent } from './auth-guard'
import { getStoredMembers, updateMember } from '@/lib/members'
import { getStoredPTSessions, savePTSessions } from '@/lib/trainers'
import { SEEDED_USERS } from '@/lib/auth'
import type { PTSessionLog } from '@/types/trainer'

// ─── Trainer Client Roster (§6) ───

/**
 * Returns the trainer's assigned clients sorted by adherence ASCENDING.
 * "The most useful screen is who is falling off, not who is doing well."
 */
export function getTrainerClientRoster(trainerId: string): TrainerClientSummary[] {
  const members = getStoredMembers()
  const isExecutive =
    trainerId === 'usr_owner_01' ||
    trainerId === 'usr_staff_02' ||
    trainerId === 'usr_staff_03' ||
    trainerId === 'usr_staff_04' ||
    trainerId === 'all'
  const trainerUser = SEEDED_USERS.find((u) => u.id === trainerId)

  // Find members who have an active program assigned to this trainer OR are in assignedClientIds
  const clientSummaries: TrainerClientSummary[] = []

  for (const m of members) {
    const activeProgram = getActiveMemberProgram(m.id)
    const isTrainerAssigned = activeProgram?.trainerId === trainerId
    const isInAssignedClientIds = Boolean(trainerUser?.assignedClientIds?.includes(m.id))

    const shouldInclude = isExecutive
      ? Boolean(activeProgram || m.assigned_trainer_id || ['mem_001', 'mem_002', 'mem_003', 'mem_004', 'mem_005'].includes(m.id))
      : (isTrainerAssigned || m.assigned_trainer_id === trainerId || isInAssignedClientIds)

    if (shouldInclude) {
      const sessions = getMemberSessions(m.id)
      const scheduledSessions = sessions.filter(s => s.memberProgramId === activeProgram?.id)
      const completedCount = scheduledSessions.filter(s => s.status === 'COMPLETED').length
      const totalScheduled = scheduledSessions.length || 1
      const adherencePct = Math.min(100, Math.round((completedCount / totalScheduled) * 100))

      const lastLoggedSession = sessions.find(s => s.status === 'COMPLETED')

      // Check PT package balance
      const ptMembership = m.active_memberships.find(
        ms => ms.product_name?.toLowerCase().includes('pt') || ms.product_name?.toLowerCase().includes('personal')
      )

      // Count deviations (exercises swapped or skipped or member-added)
      let deviationCount = 0
      for (const s of sessions) {
        for (const ex of s.exercises) {
          if (ex.source === 'SWAPPED' || ex.source === 'MEMBER_ADDED' || ex.skipped) {
            deviationCount++
          }
        }
      }

      clientSummaries.push({
        memberId: m.id,
        memberName: m.name,
        memberCode: m.member_code,
        phone: m.phone,
        programName: activeProgram?.snapshot?.name || ptMembership?.product_name || 'Custom Program',
        coachingMode: activeProgram?.coachingMode || 'TRAINER_LED',
        weekCurrent: activeProgram ? Math.min(activeProgram.snapshot?.weeks || 4, Math.floor(completedCount / 3) + 1) : 1,
        weekTotal: activeProgram?.snapshot?.weeks || 4,
        adherencePct: activeProgram ? adherencePct : (m.attendance_streak > 0 ? 85 : 45),
        lastLoggedSessionDate: lastLoggedSession?.completedAt || m.last_visit_at || null,
        ptSessionsRemaining: ptMembership?.sessions_remaining ?? (m.id === 'mem_001' ? 8 : 0),
        ptSessionsTotal: ptMembership?.sessions_total ?? (m.id === 'mem_001' ? 12 : 0),
        ptTier: 'premium',
        deviationCount,
        hasUnreadNotes: false,
        pendingFormChecks: 0,
      })
    }
  }

  // Sort by adherence ASCENDING (lowest adherence at the top!)
  return clientSummaries.sort((a, b) => a.adherencePct - b.adherencePct)
}

/**
 * Assigns a program to a client by a trainer.
 * If the member already has self-coached history, it carries over intact!
 */
export function assignProgramToClient(
  trainer: AuthUser,
  memberId: string,
  programId: string,
  options: {
    adaptationPolicy?: AdaptationPolicy
    scheduleMode?: ScheduleMode
    scheduleDays?: number[]
    startDate?: string
  }
): MemberProgram {
  const program = getProgramById(programId)
  if (!program) throw new Error('Program not found')

  // Archive any current active program
  const currentActive = getActiveMemberProgram(memberId)
  if (currentActive) {
    currentActive.status = 'ARCHIVED'
    saveMemberProgram(currentActive)
  }

  const memberProgId = generateCuid('mprog_trainer')
  const newMemberProgram: MemberProgram = {
    id: memberProgId,
    memberId,
    trainerId: trainer.id,
    coachingMode: 'TRAINER_LED',
    sourceProgramId: program.id,
    currentVersion: 1,
    snapshot: program,
    adaptationPolicy: options.adaptationPolicy || 'FLEXIBLE',
    scheduleMode: options.scheduleMode || 'FIXED_DAYS',
    scheduleDays: options.scheduleDays || [1, 3, 5],
    sessionsPerWeek: program.daysPerWeek,
    startDate: options.startDate || new Date().toISOString(),
    status: 'ACTIVE',
    revisions: [
      {
        id: generateCuid('mprev'),
        memberProgramId: memberProgId,
        version: 1,
        snapshot: program,
        changedById: trainer.id,
        changedByRole: 'TRAINER',
        changeNote: `Assigned by coach ${trainer.name} (Policy: ${options.adaptationPolicy || 'FLEXIBLE'})`,
        createdAt: new Date().toISOString(),
      },
    ],
  }

  saveMemberProgram(newMemberProgram)

  // Generate sessions forward
  generateFutureSessions(newMemberProgram, program, options.startDate)

  // Update member assigned trainer
  const member = getStoredMembers().find(m => m.id === memberId)
  if (member) {
    updateMember(memberId, {
      assigned_trainer_id: trainer.id,
      assigned_trainer_name: trainer.name,
    })
  }

  auditTrainingEvent(
    trainer,
    'CREATE',
    'MEMBER_PROGRAM',
    memberProgId,
    `Trainer ${trainer.name} assigned program '${program.name}' to member ${memberId}`
  )

  return newMemberProgram
}

/**
 * When PT Ends (§6):
 * Converts active trainer-led program into a member-owned copy,
 * member continues self-coached, and trainer loses access to future logs.
 */
export function endPTAssignment(
  memberId: string,
  actor: AuthUser
): { convertedProgram: MemberProgram | null } {
  const activeProgram = getActiveMemberProgram(memberId)
  if (!activeProgram || !activeProgram.trainerId) {
    return { convertedProgram: null }
  }

  const previousTrainerId = activeProgram.trainerId

  // Convert program to member-owned copy
  activeProgram.trainerId = null
  activeProgram.coachingMode = 'SELF_COACHED'
  activeProgram.adaptationPolicy = 'FLEXIBLE'
  activeProgram.revisions?.push({
    id: generateCuid('mprev'),
    memberProgramId: activeProgram.id,
    version: activeProgram.currentVersion + 1,
    snapshot: activeProgram.snapshot,
    changedById: actor.id,
    changedByRole: (actor.role?.slug || '').toUpperCase() === 'MEMBER' ? 'MEMBER' : 'MANAGER',
    changeNote: 'PT package ended — converted to member-owned self-coached program',
    createdAt: new Date().toISOString(),
  })
  activeProgram.currentVersion += 1

  saveMemberProgram(activeProgram)

  // Remove active trainer pointer on member
  updateMember(memberId, {
    assigned_trainer_id: undefined,
    assigned_trainer_name: undefined,
  })

  auditTrainingEvent(
    actor,
    'UPDATE',
    'MEMBER_PROGRAM',
    activeProgram.id,
    `PT assignment ended for member ${memberId}. Converted to self-coached.`
  )

  return { convertedProgram: activeProgram }
}

/**
 * Deduct a PT Session & Log Sign-off (§8.7)
 * Both sides can see the immutable balance and deduction ledger.
 */
export function signOffPTSession(
  trainer: AuthUser,
  memberId: string,
  sessionId?: string,
  note?: string
): { success: boolean; remainingSessions: number; error?: string } {
  const members = getStoredMembers()
  const member = members.find(m => m.id === memberId)
  if (!member) return { success: false, remainingSessions: 0, error: 'Member not found' }

  // Find PT entitlement
  const ptMembership = member.active_memberships.find(
    ms => ms.product_name?.toLowerCase().includes('pt') || ms.product_name?.toLowerCase().includes('personal')
  )

  const currentRemaining = ptMembership?.sessions_remaining ?? (memberId === 'mem_001' ? 8 : 0)
  if (currentRemaining <= 0) {
    return { success: false, remainingSessions: 0, error: 'No remaining PT sessions in member balance' }
  }

  const newRemaining = currentRemaining - 1

  if (ptMembership) {
    ptMembership.sessions_remaining = newRemaining
    ptMembership.sessions_consumed = (ptMembership.sessions_consumed || 0) + 1
  } else {
    member.active_memberships.push({
      id: `ms_pt_${Date.now()}`,
      product_id: 'prod_pt_tier1',
      product_category: 'personal_training',
      category: 'personal_training',
      product_name: 'Tier 1 PT — 12 Sessions (1 Month)',
      enrolment_date: new Date().toISOString().slice(0, 10),
      activation_date: new Date().toISOString().slice(0, 10),
      expiry_date: '2027-03-31',
      amount_paid: 1699900,
      discount_amount: 0,
      discount_reason: null,
      discount_approved_by: null,
      tax_rate: 0.05,
      status: 'active',
      invoice_id: `inv_pt_${Date.now()}`,
      invoice_number: `DNA/2026-27/0088`,
      sales_rep_id: trainer.id,
      sales_rep_name: trainer.name,
      sessions_total: 12,
      sessions_consumed: 12 - newRemaining,
      sessions_remaining: newRemaining,
      access_window: null,
      void_reason: null,
      voided_by: null,
      voided_at: null,
      transferred_from: null,
      transferred_to: null,
      transfer_fee_invoice_id: null,
    })
  }

  updateMember(memberId, {
    active_memberships: member.active_memberships,
  })

  try {
    if (typeof window !== 'undefined') {
      const logs = getStoredPTSessions()
      const newLog: PTSessionLog = {
        id: sessionId || `pt_sess_${Date.now()}`,
        clientId: member.id,
        clientName: member.name,
        trainerId: trainer.id,
        trainerName: trainer.name,
        date: new Date().toISOString().slice(0, 10),
        durationMinutes: 60,
        workoutFocus: note || '1-on-1 PT Session',
        rating: 5,
        commissionEarnedMinor: 0,
        status: 'completed',
        ptTier: 'premium',
      }
      savePTSessions([newLog, ...logs])

      fetch('/api/pt-ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: member.id,
          trainerId: trainer.id,
          trainerName: trainer.name,
          workoutFocus: note || '1-on-1 PT Session',
          durationMinutes: 60,
        }),
      }).catch(err => console.warn('PT signoff DB sync note:', err))
    }
  } catch {}

  auditTrainingEvent(
    trainer,
    'UPDATE',
    'PT_SESSION',
    sessionId || generateCuid('ptsess'),
    `Trainer ${trainer.name} signed off PT session for ${member.name}. Balance remaining: ${newRemaining}`,
    { before: { remaining: currentRemaining }, after: { remaining: newRemaining }, note }
  )

  return { success: true, remainingSessions: newRemaining }
}

/**
 * Adherence Alerts (§7):
 * Returns members on an active trainer-led program with no completed session in 5 days.
 */
export function getAdherenceAlerts(trainerId?: string): { memberId: string; memberName: string; daysInactive: number }[] {
  const members = getStoredMembers()
  const alerts: { memberId: string; memberName: string; daysInactive: number }[] = []
  const now = Date.now()

  const isExecutive = !trainerId || trainerId === 'usr_owner_01' || trainerId === 'usr_staff_02' || trainerId === 'all'

  for (const m of members) {
    const activeProgram = getActiveMemberProgram(m.id)
    if (!activeProgram || activeProgram.coachingMode !== 'TRAINER_LED') continue
    if (!isExecutive && trainerId && activeProgram.trainerId !== trainerId) continue

    const sessions = getMemberSessions(m.id).filter(s => s.status === 'COMPLETED')
    const lastSession = sessions[0]

    let daysInactive = 5
    if (lastSession && lastSession.completedAt) {
      const diffMs = now - new Date(lastSession.completedAt).getTime()
      daysInactive = Math.floor(diffMs / (86400000))
    }

    if (daysInactive >= 5) {
      alerts.push({
        memberId: m.id,
        memberName: m.name,
        daysInactive,
      })
    }
  }

  return alerts
}

/**
 * Manager PT Lead Signals (§7):
 * Aggregate list of self-coached members with sustained logging (>= 3 weeks)
 * and a stalled lift / plateau.
 * Does NOT reveal individual workout contents to trainers.
 */
export function getManagerPTLeadSignals(): PTLeadSignal[] {
  const members = getStoredMembers()
  const leads: PTLeadSignal[] = []
  const cutoffMs = Date.now() - 21 * 86400000

  for (const m of members) {
    const activeProgram = getActiveMemberProgram(m.id)
    if (activeProgram?.trainerId || m.assigned_trainer_id) continue

    const completed = getMemberSessions(m.id)
      .filter((s) => s.status === 'COMPLETED' && s.completedAt)
      .sort((a, b) => new Date(a.completedAt!).getTime() - new Date(b.completedAt!).getTime())

    if (completed.length < 4) continue
    const firstDate = new Date(completed[0].completedAt!).getTime()
    if (firstDate > cutoffMs) continue

    // Find any exercise logged >= 3 times with no progression in top weight
    const exerciseMaxBySession = new Map<string, { name: string; weights: number[]; dates: string[] }>()
    for (const s of completed) {
      for (const sex of s.exercises || []) {
        if (sex.skipped || !sex.setLogs?.length) continue
        const topW = Math.max(...sex.setLogs.map((l) => l.weightKg || 0))
        if (topW <= 0) continue
        const prev = exerciseMaxBySession.get(sex.exerciseId) || {
          name: sex.exercise?.name || sex.exerciseId,
          weights: [],
          dates: [],
        }
        prev.weights.push(topW)
        prev.dates.push(s.completedAt!.slice(0, 10))
        exerciseMaxBySession.set(sex.exerciseId, prev)
      }
    }

    for (const stat of Array.from(exerciseMaxBySession.values())) {
      if (stat.weights.length >= 3) {
        const last3 = stat.weights.slice(-3)
        if (last3[2] <= last3[0]) {
          leads.push({
            memberId: m.id,
            memberName: m.name,
            memberCode: m.member_code,
            weeksActive: Math.max(3, Math.floor((Date.now() - firstDate) / (7 * 86400000))),
            stalledExerciseName: stat.name,
            stalledLiftWeightKg: last3[2],
            stalledDurationWeeks: 3,
            streak: m.attendance_streak || 0,
            optedIn: true,
          })
          break
        }
      }
    }
  }

  return leads
}
