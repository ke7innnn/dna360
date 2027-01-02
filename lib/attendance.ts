/* ============================================================
   DNA 360 — Attendance & Turnstile Access Engine
   
   - Single location (Powai gates)
   - Evaluates access via evaluateCheckIn (Happy Hours, grace period,
     session balance, blacklist)
   - Real-time occupancy calculation
   - Turnstile scan logging with audit
   ============================================================ */

import type {
  AccessDecision,
  AccessLogEntry,
  FloorOccupancy,
  AttendanceFilterOptions,
  ScanType,
  GateDevice,
} from '@/types/attendance'
import { getStoredMembers, updateMember } from '@/lib/members'
import { evaluateCheckIn } from '@/lib/checkin'
import { logAuditEvent } from '@/lib/audit'
import { validateAndConsumeQrToken, recordInvalidScan } from '@/lib/qr-security'
import { toLocalDateStr } from '@/lib/dates'

const ACCESS_LOGS_STORAGE_KEY = 'dna360_access_logs'

export type { GateDevice } from '@/types/attendance'

export const SEEDED_GATES: GateDevice[] = [
  {
    id: 'gate_pow_01',
    name: 'Gate 1 - Main Turnstile',
    branchId: 'pow',
    branchName: 'Hiranandani Gardens, Powai',
    type: 'entry',
    status: 'online',
    ipAddress: '192.168.1.101',
    lastHeartbeat: new Date().toISOString(),
  },
  {
    id: 'gate_pow_02',
    name: 'Gate 2 - Steam & Locker Turnstile',
    branchId: 'pow',
    branchName: 'Hiranandani Gardens, Powai',
    type: 'steam_zone',
    status: 'online',
    ipAddress: '192.168.1.102',
    lastHeartbeat: new Date().toISOString(),
  },
  {
    id: 'gate_pow_03',
    name: 'Gate 3 - Exit Turnstile',
    branchId: 'pow',
    branchName: 'Hiranandani Gardens, Powai',
    type: 'exit',
    status: 'online',
    ipAddress: '192.168.1.103',
    lastHeartbeat: new Date().toISOString(),
  },
]

const LEGACY_DUMMY_LOG_IDS = new Set(['acc_000', 'acc_001', 'acc_002', 'acc_003'])

export const SEEDED_ACCESS_LOGS: AccessLogEntry[] = []

export function getStoredAccessLogs(): AccessLogEntry[] {
  if (typeof window === 'undefined') return SEEDED_ACCESS_LOGS
  const stored = localStorage.getItem(ACCESS_LOGS_STORAGE_KEY)
  if (!stored) {
    localStorage.setItem(ACCESS_LOGS_STORAGE_KEY, JSON.stringify(SEEDED_ACCESS_LOGS))
    return SEEDED_ACCESS_LOGS
  }
  try {
    const parsed = JSON.parse(stored)
    if (Array.isArray(parsed)) {
      const cleaned = parsed.filter(l => l && !LEGACY_DUMMY_LOG_IDS.has(l.id))
      if (cleaned.length !== parsed.length) {
        localStorage.setItem(ACCESS_LOGS_STORAGE_KEY, JSON.stringify(cleaned))
      }
      return cleaned
    }
    return SEEDED_ACCESS_LOGS
  } catch {
    return SEEDED_ACCESS_LOGS
  }
}

export function saveAccessLogs(logs: AccessLogEntry[]) {
  if (typeof window === 'undefined') return
  const trimmed = logs.slice(0, 5000)
  localStorage.setItem(ACCESS_LOGS_STORAGE_KEY, JSON.stringify(trimmed))
  if (trimmed[0]) {
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'LOG_ACCESS', entry: trimmed[0] }),
    }).catch(() => {})
  }
  window.dispatchEvent(new Event('dna360_access_logs_updated'))
  window.dispatchEvent(new Event('dna360_attendance_updated'))
}

export async function syncAccessLogsFromRemote(): Promise<AccessLogEntry[]> {
  if (typeof window === 'undefined') return SEEDED_ACCESS_LOGS
  try {
    const res = await fetch('/api/settings?scope=access_logs')
    if (res.ok) {
      const data = await res.json()
      if (Array.isArray(data?.accessLogs) && data.accessLogs.length > 0) {
        const local = getStoredAccessLogs()
        const map = new Map<string, AccessLogEntry>()
        for (const l of local) map.set(l.id, l)
        for (const r of data.accessLogs) {
          if (r?.id) map.set(r.id, r)
        }
        const merged = Array.from(map.values()).sort(
          (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        )
        localStorage.setItem(ACCESS_LOGS_STORAGE_KEY, JSON.stringify(merged.slice(0, 5000)))
        window.dispatchEvent(new Event('dna360_access_logs_updated'))
        window.dispatchEvent(new Event('dna360_attendance_updated'))
        return merged
      }
    }
  } catch {
    // offline fallback
  }
  return getStoredAccessLogs()
}

export function getStoredGates(): GateDevice[] {
  return SEEDED_GATES
}

export function getAccessLogs(filters: AttendanceFilterOptions = {}): AccessLogEntry[] {
  let list = getStoredAccessLogs()

  if (filters.search) {
    const q = filters.search.toLowerCase().trim()
    list = list.filter(l =>
      l.memberName.toLowerCase().includes(q) ||
      l.memberPhone.includes(q) ||
      l.reason.toLowerCase().includes(q)
    )
  }

  if (filters.decision && filters.decision !== 'all') {
    list = list.filter(l => l.decision === filters.decision)
  }

  if (filters.date) {
    list = list.filter(l => l.timestamp.startsWith(filters.date!))
  }

  return list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
}

export function getLiveOccupancy(_branchId?: string): FloorOccupancy {
  const logs = getStoredAccessLogs()
  const todayStr = toLocalDateStr()
  const todaysLogs = logs.filter((l) => toLocalDateStr(new Date(l.timestamp)) === todayStr)

  const ninetyMinsAgo = Date.now() - 90 * 60 * 1000
  const latestByMember = new Map<string, AccessLogEntry>()
  const hourCounts = new Map<number, number>()
  for (const l of todaysLogs) {
    const key = l.memberId && l.memberId !== 'unknown' ? l.memberId : l.id
    const prev = latestByMember.get(key)
    if (!prev || new Date(l.timestamp).getTime() > new Date(prev.timestamp).getTime()) {
      latestByMember.set(key, l)
    }
    const isExit = String(l.reason || '').toLowerCase().includes('exit check-out')
    if (!isExit && (l.decision === 'GRANTED' || l.decision === 'GRANTED_GRACE_PERIOD' || l.decision === 'MANUAL_OVERRIDE')) {
      const istHour = new Date(new Date(l.timestamp).getTime() + 330 * 60 * 1000).getUTCHours()
      hourCounts.set(istHour, (hourCounts.get(istHour) || 0) + 1)
    }
  }
  const activeOnFloor = Array.from(latestByMember.values()).filter((l) => {
    const isExit = String(l.reason || '').toLowerCase().includes('exit check-out')
    return (
      !isExit &&
      (l.decision === 'GRANTED' || l.decision === 'GRANTED_GRACE_PERIOD' || l.decision === 'MANUAL_OVERRIDE') &&
      new Date(l.timestamp).getTime() >= ninetyMinsAgo
    )
  }).length
  const topHour = Array.from(hourCounts.entries()).sort((a, b) => b[1] - a[1])[0]
  const fmtH = (h: number) => `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:00 ${h >= 12 ? 'PM' : 'AM'}`
  const peakTimeToday = topHour ? `${fmtH(topHour[0])} – ${fmtH((topHour[0] + 1) % 24)}` : '—'

  return {
    currentCount: Math.min(200, activeOnFloor),
    maxCapacity: 200,
    peakTimeToday,
    avgDwellMinutes: 0,
  }
}

/**
 * Scan turnstile QR or search code and evaluate access.
 */
export function scanTurnstilePass(query: string, gateId = 'gate_pow_01', scanType: ScanType = 'QR') {
  const members = getStoredMembers()
  let cleanQuery = query.trim()

  if (scanType === 'QR' && cleanQuery.startsWith('DNA360:')) {
    const qrValidation = validateAndConsumeQrToken(cleanQuery)
    if (!qrValidation.valid) {
      const logEntry: AccessLogEntry = {
        id: `acc_${Date.now()}`,
        timestamp: new Date().toISOString(),
        memberId: 'unknown',
        memberName: 'Unverified QR Token',
        memberPhone: query,
        gateId,
        gateName: gateId === 'gate_pow_01' ? 'Gate 1 - Main Turnstile' : 'Gate 2 - Secondary Turnstile',
        scanType,
        decision: 'DENIED_EXPIRED',
        reason: qrValidation.message || 'Dynamic QR validation failed.',
      }
      const logs = getStoredAccessLogs()
      saveAccessLogs([logEntry, ...logs])
      return { entry: logEntry, member: undefined }
    }
    cleanQuery = qrValidation.memberCode || cleanQuery
  } else if (cleanQuery.startsWith('DNA360:')) {
    const parts = cleanQuery.split(':')
    cleanQuery = parts[1] === 'MEMBER' ? parts[2] || '' : parts[1] || ''
  }
  const q = cleanQuery.trim().toLowerCase()

  const member = members.find(
    m =>
      m.id === cleanQuery ||
      m.member_code.toLowerCase() === q ||
      m.phone.includes(q) ||
      m.name.toLowerCase().includes(q)
  )

  let decision: AccessDecision = 'GRANTED'
  let reason = 'Active membership verified. Turnstile unlocked.'
  let dayPassChargeMinor: number | undefined
  let graceDaysRemaining: number | undefined
  let specialInclusions: string | undefined
  let adjustmentCreditsRemaining: number | undefined

  if (!member) {
    recordInvalidScan()
    decision = 'DENIED_EXPIRED'
    reason = 'No active member record or QR pass found in database.'
  } else {
    const result = evaluateCheckIn(member)
    decision = result.decision
    reason = result.reason
    dayPassChargeMinor = result.dayPassChargeMinor
    graceDaysRemaining = result.graceDaysRemaining || undefined
    specialInclusions = result.specialInclusions || undefined
    adjustmentCreditsRemaining = result.adjustmentCreditsRemaining || undefined

    if (decision === 'GRANTED' || decision === 'GRANTED_GRACE_PERIOD') {
      if (typeof window !== 'undefined') {
        fetch('/api/member/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            memberId: member.id,
            action: 'GATE_CHECKIN',
          }),
        }).catch(() => {})
        // Trigger physical eSSL eBioServer-New Door Unlock (`DeviceCommand_UnlockDoor`)
        fetch('/api/essl', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'UNLOCK_DOOR',
            memberId: member.id,
            memberCode: member.member_code,
            gateId,
          }),
        }).catch(() => {})
      }
    }
  }

  const logEntry: AccessLogEntry = {
    id: `acc_${Date.now()}`,
    timestamp: new Date().toISOString(),
    memberId: member ? member.id : 'unknown',
    memberName: member ? member.name : 'Unknown Visitor',
    memberPhone: member ? member.phone : query,
    memberCode: member ? member.member_code : undefined,
    gateId,
    gateName: gateId === 'gate_pow_01' ? 'Gate 1 - Main Turnstile' : 'Gate 2 - Secondary Turnstile',
    scanType,
    decision,
    reason,
    dayPassChargeMinor,
    graceDaysRemaining,
    specialInclusions,
    adjustmentCreditsRemaining,
  }

  const logs = getStoredAccessLogs()
  saveAccessLogs([logEntry, ...logs])

  logAuditEvent({
    actor: { id: 'usr_turnstile', name: 'Turnstile Scanner', email: 'hardware@dna360.in', role: 'Hardware' },
    action: 'CREATE',
    entity: 'TurnstileAccess',
    entityId: logEntry.id,
    branchId: 'pow',
    description: `Turnstile Scan at ${gateId}: ${logEntry.memberName} -> ${decision} (${reason})`,
    afterState: logEntry,
  })

  return { entry: logEntry, member }
}

export function triggerManualOverride(
  memberId: string,
  gateId = 'gate_pow_01',
  reason: string,
  staffName = 'Aftab Memon (Front Desk)'
): AccessLogEntry | null {
  const members = getStoredMembers()
  const member = members.find(m => m.id === memberId)
  if (!member) return null

  if (typeof window !== 'undefined') {
    fetch('/api/member/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: member.id,
        action: 'GATE_CHECKIN',
      }),
    }).catch(() => {})
  }

  if (typeof window !== 'undefined') {
    fetch('/api/essl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'UNLOCK_DOOR',
        memberId: member.id,
        memberCode: member.member_code,
        gateId,
      }),
    }).catch(() => {})
  }

  const logEntry: AccessLogEntry = {
    id: `acc_${Date.now()}`,
    timestamp: new Date().toISOString(),
    memberId: member.id,
    memberName: member.name,
    memberPhone: member.phone,
    memberCode: member.member_code,
    gateId,
    gateName: gateId === 'gate_pow_01' ? 'Gate 1 - Main Turnstile' : 'Gate 2 - Secondary Turnstile',
    scanType: 'Manual',
    decision: 'MANUAL_OVERRIDE',
    reason: `Manual override by ${staffName}: ${reason}`,
    overrideBy: staffName,
    overrideReason: reason,
    specialInclusions: member.special_inclusions || undefined,
    adjustmentCreditsRemaining: member.adjustment_credits_remaining || undefined,
  }

  const logs = getStoredAccessLogs()
  saveAccessLogs([logEntry, ...logs])

  logAuditEvent({
    actor: { id: 'system', name: staffName, email: '', role: 'Staff' },
    action: 'CHECKIN_OVERRIDE',
    entity: 'TurnstileAccess',
    entityId: logEntry.id,
    branchId: 'pow',
    description: `Manual override for ${member.name}: ${reason}`,
    afterState: logEntry,
  })

  return logEntry
}

export const evaluateAccess = scanTurnstilePass
export const getFloorOccupancy = getLiveOccupancy

export function triggerEmergencyEvacuation(staffName = 'Duty Manager'): void {
  if (typeof window !== 'undefined') {
    fetch('/api/essl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'UNLOCK_DOOR',
        gateId: 'gate_pow_01',
      }),
    }).catch(() => {})
    fetch('/api/essl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'UNLOCK_DOOR',
        gateId: 'gate_pow_02',
      }),
    }).catch(() => {})
  }
  logAuditEvent({
    actor: { id: 'system', name: staffName, email: '', role: 'Manager' },
    action: 'CHECKIN_OVERRIDE',
    entity: 'TurnstileAccess',
    entityId: `emerg_${Date.now()}`,
    branchId: 'pow',
    description: 'Emergency Evacuation / Power Override Triggered — All turnstiles unlocked open.',
  })
}

export function resetEmergencyGates(staffName = 'Duty Manager'): void {
  logAuditEvent({
    actor: { id: 'system', name: staffName, email: '', role: 'Manager' },
    action: 'CHECKIN_OVERRIDE',
    entity: 'TurnstileAccess',
    entityId: `emerg_rst_${Date.now()}`,
    branchId: 'pow',
    description: 'Emergency state cleared — Turnstiles restored to normal access control.',
  })
}
