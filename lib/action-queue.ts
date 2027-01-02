/**
 * DNA 360 — Daily Action Queue Engine
 *
 * Replaces passive alerts with an actionable, prioritized daily work queue
 * for front desk, sales consultants, and head trainers.
 */

import { getStoredMembers } from '@/lib/members'
import { getStoredLeads } from '@/lib/leads'
import { logAuditEvent } from '@/lib/audit'
import { toLocalDateStr, parseLocalDate } from '@/lib/dates'
import { isPersonalTrainingMembership } from '@/lib/plan-pricing'

export type ActionQueueCategory = 'RENEWAL' | 'GRACE_RECOVERY' | 'PT_BURNDOWN' | 'LEAD_OUTREACH'
export type ActionQueueStatus = 'pending' | 'done' | 'snoozed'

export interface ActionQueueItem {
  id: string
  category: ActionQueueCategory
  title: string
  description: string
  memberId?: string
  memberName: string
  phone: string
  assignedTo: string
  assignedRole: string
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM'
  status: ActionQueueStatus
  dueDate: string
  dueCountdown: string
  ltvMinor?: number
  planName?: string
  expiryDate?: string
  sessionsLeft?: number
  completedAt?: string
  completedBy?: string
}

const ACTION_QUEUE_STORAGE_KEY = 'dna360_daily_action_queue_v2'

export function generateDailyActionQueue(): ActionQueueItem[] {
  const members = getStoredMembers()
  const leads = getStoredLeads()

  const queue: ActionQueueItem[] = []

  const todayStr = toLocalDateStr()
  const todayMs = parseLocalDate(todayStr).getTime()

  // 1. Grace Period Critical Items (Top Priority)
  const graceMembers = members.filter((m) => m.status === 'grace_period').slice(0, 4)
  graceMembers.forEach((m) => {
    const expStr = m.active_memberships?.[0]?.expiry_date?.slice(0, 10) || todayStr
    const daysExpired = Math.max(0, Math.round((todayMs - parseLocalDate(expStr).getTime()) / 86400000))
    const graceLeft = Math.max(0, 7 - daysExpired)
    queue.push({
      id: `act_grace_${m.id}`,
      category: 'GRACE_RECOVERY',
      title: `Grace Period Dues: ${m.name}`,
      description: `Plan expired ${daysExpired} day${daysExpired === 1 ? '' : 's'} ago. In 7-day grace window · Call to settle dues before turnstile lockout.`,
      memberId: m.id,
      memberName: m.name,
      phone: m.phone,
      assignedTo: 'Monica Picholla',
      assignedRole: 'Sales Head',
      priority: 'CRITICAL',
      status: 'pending',
      dueDate: expStr,
      dueCountdown: `${graceLeft} day${graceLeft === 1 ? '' : 's'} left in grace`,
      ltvMinor: m.lifetime_value,
      planName: m.active_memberships?.[0]?.product_name || 'Annual Gym',
      expiryDate: m.active_memberships?.[0]?.expiry_date || undefined,
    })
  })

  // 2. Renewals Due Soon (Sorted by earliest expiry date)
  const expiringMembers = members
    .filter((m) => m.status === 'expiring_soon')
    .sort((a, b) =>
      String(a.active_memberships?.[0]?.expiry_date || '9999').localeCompare(
        String(b.active_memberships?.[0]?.expiry_date || '9999')
      )
    )
    .slice(0, 5)

  expiringMembers.forEach((m, idx) => {
    const expStr = m.active_memberships?.[0]?.expiry_date?.slice(0, 10) || todayStr
    const daysLeft = Math.max(0, Math.round((parseLocalDate(expStr).getTime() - todayMs) / 86400000))
    queue.push({
      id: `act_renew_${m.id}`,
      category: 'RENEWAL',
      title: `Renewal Due: ${m.name}`,
      description: `${m.active_memberships?.[0]?.product_name || 'Annual Plan'} expires ${daysLeft === 0 ? 'today' : `in ${daysLeft} days`}`,
      memberId: m.id,
      memberName: m.name,
      phone: m.phone,
      assignedTo: idx % 2 === 0 ? 'Monica Picholla' : 'Keith Shah',
      assignedRole: 'Sales Head',
      priority: 'HIGH',
      status: 'pending',
      dueDate: expStr,
      dueCountdown: daysLeft === 0 ? 'Today' : `in ${daysLeft} days`,
      ltvMinor: m.lifetime_value,
      planName: m.active_memberships?.[0]?.product_name,
      expiryDate: m.active_memberships?.[0]?.expiry_date || undefined,
    })
  })

  // 3. PT Pack Burn-Down Upsell (Sessions <= 3 remaining)
  const ptMembers = members
    .filter((m) => {
      const ms = m.active_memberships?.[0]
      return (
        ms &&
        isPersonalTrainingMembership(ms) &&
        ms.sessions_total &&
        ms.sessions_remaining !== null &&
        ms.sessions_remaining <= 3
      )
    })
    .slice(0, 3)

  ptMembers.forEach((m) => {
    const ms = m.active_memberships[0]
    queue.push({
      id: `act_pt_${m.id}`,
      category: 'PT_BURNDOWN',
      title: `PT Pack Top-Up: ${m.name}`,
      description: `Only ${ms.sessions_remaining} sessions left of ${ms.sessions_total} total · Pitch renewal pack with Coach ${m.assigned_trainer_name || 'Rajesh Poojary'}`,
      memberId: m.id,
      memberName: m.name,
      phone: m.phone,
      assignedTo: m.assigned_trainer_name || 'Rajesh Poojary',
      assignedRole: 'Head Trainer',
      priority: 'HIGH',
      status: 'pending',
      dueDate: ms.expiry_date?.slice(0, 10) || todayStr,
      dueCountdown: `${ms.sessions_remaining} sessions left`,
      planName: ms.product_name,
      sessionsLeft: ms.sessions_remaining || 0,
    })
  })

  // 4. New Uncontacted Leads (or Lapsed Member Re-Activation Outreach from real member cohort)
  const uncontactedLeads = leads.filter((l) => l.stage === 'inquiry').slice(0, 3)
  if (uncontactedLeads.length > 0) {
    uncontactedLeads.forEach((l) => {
      queue.push({
        id: `act_lead_${l.id}`,
        category: 'LEAD_OUTREACH',
        title: `Trial Inquiry: ${l.name}`,
        description: `Inquiry via ${l.source} (${l.planInterest || 'Gym Floor'}) · Schedule 1-on-1 club walkthrough`,
        memberName: l.name,
        phone: l.phone,
        assignedTo: 'Monica Picholla',
        assignedRole: 'Asst Sales Head',
        priority: 'MEDIUM',
        status: 'pending',
        dueDate: toLocalDateStr(),
        dueCountdown: 'Today',
        planName: l.planInterest || 'General Membership',
      })
    })
  } else {
    const lapsedMembers = members.filter((m) => m.status === 'inactive').slice(0, 2)
    lapsedMembers.forEach((m) => {
      queue.push({
        id: `act_lead_winback_${m.id}`,
        category: 'LEAD_OUTREACH',
        title: `Win-Back Outreach: ${m.name}`,
        description: `Lapsed member (${m.member_code}) · Invite for complimentary assessment & reactivation offer`,
        memberId: m.id,
        memberName: m.name,
        phone: m.phone,
        assignedTo: 'Krish Rawat',
        assignedRole: 'Sales Executive',
        priority: 'MEDIUM',
        status: 'pending',
        dueDate: toLocalDateStr(),
        dueCountdown: 'Today',
        planName: m.active_memberships[0]?.product_name || 'Annual Gym Membership',
      })
    })
  }

  return queue
}

export function getActionQueue(): ActionQueueItem[] {
  if (typeof window === 'undefined') return generateDailyActionQueue()

  const stored = localStorage.getItem(ACTION_QUEUE_STORAGE_KEY)
  if (!stored) {
    const initial = generateDailyActionQueue()
    localStorage.setItem(ACTION_QUEUE_STORAGE_KEY, JSON.stringify(initial))
    return initial
  }

  try {
    return JSON.parse(stored)
  } catch {
    return generateDailyActionQueue()
  }
}

export function updateActionQueueItem(
  itemId: string,
  newStatus: ActionQueueStatus,
  actorName: string
): ActionQueueItem[] {
  const current = getActionQueue()
  const updated = current.map((item) =>
    item.id === itemId
      ? {
          ...item,
          status: newStatus,
          completedAt: newStatus === 'done' ? new Date().toISOString() : undefined,
          completedBy: newStatus === 'done' ? actorName : undefined,
        }
      : item
  )

  if (typeof window !== 'undefined') {
    localStorage.setItem(ACTION_QUEUE_STORAGE_KEY, JSON.stringify(updated))
    window.dispatchEvent(new Event('dna360_action_queue_updated'))
  }

  logAuditEvent({
    actor: { id: 'usr_staff', name: actorName, email: '', role: 'Staff' },
    action: 'STATUS_CHANGE',
    entity: 'ActionQueueItem',
    entityId: itemId,
    branchId: 'pow',
    description: `${actorName} marked action item '${itemId}' as ${newStatus.toUpperCase()}`,
  })

  return updated
}
