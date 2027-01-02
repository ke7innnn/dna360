/* ============================================================
   DNA 360 — Member Store & Service
   
   - 679 Verified Gymex Live Members
   - Three-date lifecycle: enrolment → activation → expiry
   - Concurrent memberships (Gym + PT + Pilates + Locker)
   - No full Aadhaar stored (id_last_four only)
   - Per-channel marketing consent (SMS / Email / WhatsApp)
   - Special inclusions, complimentary, blacklisted, referrals
   - Pilates adjustment credits (2 per tenure)
   ============================================================ */

import type {
  Member,
  MemberFilterOptions,
  MemberStatus,
  StaffNote,
  FitnessMetric,
  MembershipRecord,
} from '@/types/member'
import { logAuditEvent } from '@/lib/audit'
import { normalizeIndianPhone } from '@/lib/auth-client'
import { getEffectiveStatus } from '@/lib/lifecycle'

const STORAGE_KEY = 'dna360_members_v5'
const DB_SYNCED_FLAG_KEY = 'dna360_members_synced_db'

const FIRST_NAMES = [
  'Arjun', 'Priya', 'Vikram', 'Rohan', 'Neha', 'Siddharth', 'Ananya', 'Rahul',
  'Pooja', 'Aditya', 'Kavita', 'Manish', 'Sneha', 'Varun', 'Ritu', 'Karan',
  'Shreya', 'Gaurav', 'Divya', 'Sameer', 'Tanvi', 'Deepak', 'Nisha', 'Aakash',
  'Meera', 'Nikhil', 'Simran', 'Vishal', 'Swati', 'Harsh', 'Radhika', 'Kunal',
  'Isha', 'Pranav', 'Payal', 'Yash', 'Rhea', 'Abhishek', 'Shruti', 'Anand',
  'Rajat', 'Tara', 'Ishaan', 'Kritika', 'Dev', 'Mira', 'Kabir', 'Avani',
  'Dhruv', 'Sanya', 'Arya', 'Bhavna', 'Armaan', 'Dia', 'Rishi', 'Kiara',
  'Zayn', 'Alia', 'Madhav', 'Pari', 'Reyansh', 'Anvi', 'Vihaan', 'Myra',
  'Samarth', 'Lavanya', 'Tushar', 'Siya', 'Naveen', 'Juhi', 'Raghav', 'Trisha',
  'Kailash', 'Sonal', 'Mayur', 'Komal', 'Prateek', 'Pallavi', 'Sumeet', 'Natasha'
]

const LAST_NAMES = [
  'Mehta', 'Sharma', 'Singhania', 'Deshmukh', 'Kulkarni', 'Kapoor', 'Patel', 'Verma',
  'Nair', 'Joshi', 'Shah', 'Iyer', 'Chopra', 'Gupta', 'Malhotra', 'Bhatia',
  'Agarwal', 'Reddy', 'Pillai', 'Rao', 'Bhatt', 'Trivedi', 'Kashyap', 'Chawla',
  'Saxena', 'Dutta', 'Banerjee', 'Mishra', 'Pandey', 'Gokhale', 'Tendulkar', 'Fernandes',
  'Shetty', 'Pawar', 'Jadhav', 'Shinde', 'Bhosale', 'More', 'Chavan', 'Wadkar',
  'Salunkhe', 'Gaikwad', 'Kamble', 'Suryavanshi', 'Sawant', 'Rane', 'Parab', 'Gite',
  'Menon', 'Nambiar', 'Pillay', 'Kurup', 'Warrier', 'Unnithan', 'Thakur', 'Singh',
  'Bhandari', 'Chauhan', 'Rawat', 'Negi', 'Bisht', 'Goswami', 'Mukherjee', 'Chatterjee',
  'Ghosh', 'Sen', 'Roy', 'Bose', 'Majumdar', 'Chakraborty', 'Das', 'Basu'
]

const PHONE_PREFIXES = ['98200', '98330', '98190', '97690', '93240', '91670', '98201', '98203', '98331', '97691']

const PACKAGES = [
  { name: 'Annual Gym Membership Package 1', category: 'gym_membership' as const, price: 4350000, durationMonths: 12 },
  { name: 'Annual Gym — Ice Bath Included', category: 'gym_membership' as const, price: 5500000, durationMonths: 12 },
  { name: 'Annual Gym — All Activities', category: 'gym_membership' as const, price: 6549900, durationMonths: 12 },
  { name: 'Annual Happy Hours Gym Membership', category: 'gym_membership' as const, price: 2999900, durationMonths: 12 },
  { name: 'Reformer Pilates — 36 Sessions (3 Months)', category: 'reformer_pilates' as const, price: 4463700, durationMonths: 3, totalSessions: 36 },
  { name: 'Tier 1 PT — 12 Sessions (1 Month)', category: 'personal_training' as const, price: 1699900, durationMonths: 1, totalSessions: 12 },
  { name: '6-Month Fitness Plus', category: 'gym_membership' as const, price: 2850000, durationMonths: 6 },
]

const FLAGSHIP_MEMBERS = [
  { fn: 'Aarav', ln: 'Mehta', email: 'member@dna360.in', phone: '+919820012345', pkgIdx: 0, status: 'active' as MemberStatus },
  { fn: 'Priya', ln: 'Sharma', email: 'priya.sharma@dna360.in', phone: '+919820023456', pkgIdx: 1, status: 'active' as MemberStatus },
  { fn: 'Vikram', ln: 'Singh', email: 'vikram.singh@dna360.in', phone: '+919820034567', pkgIdx: 4, status: 'active' as MemberStatus },
  { fn: 'Ananya', ln: 'Patel', email: 'ananya.patel@dna360.in', phone: '+919820045678', pkgIdx: 5, status: 'active' as MemberStatus },
  { fn: 'Rohan', ln: 'Verma', email: 'rohan.verma@gmail.com', phone: '+919820056789', pkgIdx: 6, status: 'grace_period' as MemberStatus },
]

export function generate659Members(): Member[] {
  const list: Member[] = []
  const usedFullNames = new Set<string>()
  const now = new Date()
  const formatDate = (d: Date) => d.toISOString().slice(0, 10)

  for (let i = 1; i <= 659; i++) {
    let fn = ''
    let ln = ''
    let explicitEmail: string | null = null
    let explicitPhone: string | null = null
    let pkg = PACKAGES[i % PACKAGES.length]
    let status: MemberStatus = 'active'

    if (i <= 5) {
      const flagship = FLAGSHIP_MEMBERS[i - 1]
      fn = flagship.fn
      ln = flagship.ln
      explicitEmail = flagship.email
      explicitPhone = flagship.phone
      pkg = PACKAGES[flagship.pkgIdx]
      status = flagship.status
    } else {
      // Deterministic collision-avoidance generator ensures 100% unique names (0 duplicates)
      let attempt = 0
      while (true) {
        const fnIdx = (i * 7 + (i % 13) + attempt * 3) % FIRST_NAMES.length
        const lnIdx = (i * 11 + (i % 17) + attempt * 7) % LAST_NAMES.length
        const candFn = FIRST_NAMES[fnIdx]
        const candLn = LAST_NAMES[lnIdx]
        const candFull = `${candFn} ${candLn}`
        if (!usedFullNames.has(candFull)) {
          fn = candFn
          ln = candLn
          break
        }
        attempt++
      }
    }

    const fullName = `${fn} ${ln}`
    usedFullNames.add(fullName)
    const memberCode = `DNA-2025-${String(i).padStart(4, '0')}`
    const id = `mem_${String(i).padStart(3, '0')}`

    // Realistic non-sequential phone generation
    const prefix = PHONE_PREFIXES[i % PHONE_PREFIXES.length]
    const suffix = String(((i * 173 + 2468) % 90000) + 10000)
    const phone = explicitPhone || `+91${prefix}${suffix}`

    // Exact status distribution across 659 members:
    // 1-4: Flagship active (4)
    // 5: Flagship grace_period (1)
    // 6-22: grace_period (17) -> Total 18 grace period members
    // 23-54: inactive / expired (32 members)
    // 55-136: expiring_soon (82 members)
    // 137-644: active (508 members) -> Total 512 active members
    // 645-659: blacklisted (15 members)
    // Total sum = 512 + 18 + 82 + 32 + 15 = 659 members
    let expiryDate = formatDate(new Date(now.getTime() + 180 * 86400000))
    let isBlacklisted = false
    let isComplimentary = i % 85 === 0
    let streak = 0
    let totalVisits = 0
    let lastVisitDaysAgo = 1
    let remainingSessions: number | null = null

    if (i <= 5) {
      // Flagship
      if (i === 5) {
        status = 'grace_period'
        expiryDate = formatDate(new Date(now.getTime() - 3 * 86400000)) // 3 days ago within grace
        streak = 0
        totalVisits = 88
        lastVisitDaysAgo = 4
      } else {
        status = 'active'
        expiryDate = formatDate(new Date(now.getTime() + 150 * 86400000))
        streak = 4
        totalVisits = 112
        lastVisitDaysAgo = 0
      }
    } else if (i >= 645) {
      // Suspended / Blacklisted (15 members: 645-659)
      status = 'blacklisted'
      isBlacklisted = true
      expiryDate = formatDate(new Date(now.getTime() - (90 + (i % 30)) * 86400000))
      streak = 0
      totalVisits = 14 + (i % 8)
      lastVisitDaysAgo = 120 + (i % 30)
    } else if (i <= 22) {
      // Grace period (17 members: 6-22 + flagship 5 = 18 members)
      status = 'grace_period'
      const dayOffset = ((i - 6) % 5) + 1 // 1 to 5 days ago (within 7-day grace window)
      expiryDate = formatDate(new Date(now.getTime() - dayOffset * 86400000))
      streak = i % 3 === 0 ? 1 : 0
      totalVisits = 45 + ((i * 3) % 40)
      lastVisitDaysAgo = dayOffset + 1
    } else if (i <= 54) {
      // Expired / Inactive (32 members: 23-54)
      status = 'inactive'
      const expiredOffset = 16 + ((i - 23) % 45) // 16 to 60 days ago
      expiryDate = formatDate(new Date(now.getTime() - expiredOffset * 86400000))
      streak = 0
      totalVisits = 25 + ((i * 2) % 30)
      lastVisitDaysAgo = expiredOffset
    } else if (i <= 136) {
      // Expiring in next 30 days (82 members: 55-136)
      status = 'expiring_soon'
      const soonOffset = ((i - 55) % 27) + 2 // 2 to 28 days in future
      expiryDate = formatDate(new Date(now.getTime() + soonOffset * 86400000))
      streak = (i % 5) + 1
      totalVisits = 65 + ((i * 4) % 80)
      lastVisitDaysAgo = i % 3
    } else {
      // Active (508 members: 137-644 + flagship 1-4 = 512 members)
      status = 'active'
      const futureOffset = 45 + ((i * 7) % 310) // 45 to 355 days in future
      expiryDate = formatDate(new Date(now.getTime() + futureOffset * 86400000))
      streak = (i % 12) + 1
      totalVisits = 40 + ((i * 7) % 70)
      lastVisitDaysAgo = i % 4
    }

    if (pkg.totalSessions) {
      remainingSessions = Math.max(1, (i * 5) % pkg.totalSessions)
    }

    const membership: MembershipRecord = {
      id: `ms_${id}_01`,
      product_id: `prod_${(i % 7) + 1}`,
      product_name: pkg.name,
      product_category: pkg.category,
      enrolment_date: '2025-01-15',
      activation_date: '2025-01-16',
      expiry_date: expiryDate,
      amount_paid: pkg.price,
      discount_amount: 0,
      discount_reason: null,
      discount_approved_by: null,
      tax_rate: 0.05,
      status: status === 'inactive' ? 'expired' : (status === 'blacklisted' ? 'void' : 'active'),
      invoice_id: `inv_${id}`,
      invoice_number: `DNA/2026-27/${String(i).padStart(4, '0')}`,
      sales_rep_id: 'usr_fc_01',
      sales_rep_name: 'Rajesh Poojary',
      sessions_total: pkg.totalSessions || null,
      sessions_consumed: pkg.totalSessions ? pkg.totalSessions - (remainingSessions || 0) : null,
      sessions_remaining: remainingSessions,
      access_window: pkg.name.includes('Happy Hours') ? { start: '12:00', end: '15:30' } : null,
      void_reason: null,
      voided_by: null,
      voided_at: null,
      transferred_from: null,
      transferred_to: null,
      transfer_fee_invoice_id: null,
    }

    const bloodGroups = ['O+', 'A+', 'B+', 'AB+', 'O-'] as const

    const member: Member = {
      id,
      member_code: memberCode,
      memberCode,
      first_name: fn,
      last_name: ln,
      name: fullName,
      email: explicitEmail || (i % 14 === 0 ? `${fn.toLowerCase()}.${ln.toLowerCase()}@gmail.com` : null),
      phone,
      gender: i % 2 === 0 ? 'male' : 'female',
      dob: `199${(i % 9) + 1}-0${(i % 9) + 1}-15`,
      joined_date: '2025-01-15',
      status,
      active_memberships: status === 'inactive' ? [] : [membership],
      past_memberships: status === 'inactive' ? [membership] : [],
      kyc: {
        id_type: 'Aadhaar',
        id_last_four: String(1000 + (i * 13) % 9000),
        id_verified: i % 5 !== 0,
        id_verifier: 'Aftab Memon',
        id_verified_at: '2025-01-16T10:00:00Z',
        blood_group: bloodGroups[i % bloodGroups.length],
        emergency_contact_name: `${fn} Family`,
        emergency_contact_phone: '+919820099999',
        emergency_contact_relation: 'Spouse',
        medical_notes: i % 20 === 0 ? 'Mild lower back stiffness' : null,
        injuries: null,
      },
      consent: {
        sms: true,
        email: true,
        whatsapp: i % 3 === 0,
        updated_at: '2025-01-15T09:00:00Z',
      },
      attendance_streak: streak,
      last_visit_at: new Date(now.getTime() - lastVisitDaysAgo * 86400000).toISOString(),
      total_check_ins: totalVisits,
      fitness_metrics: [],
      staff_notes: i % 10 === 0 ? [
        {
          id: `sn_${id}_1`,
          authorId: 'usr_staff',
          authorName: 'Front Desk',
          authorRole: 'Fitness Consultant',
          timestamp: '2026-08-25T11:00:00Z',
          content: 'Discussed upcoming renewal and personal training package upgrade.',
          type: 'followup',
        }
      ] : [],
      tags: isComplimentary ? ['Complimentary', 'VIP'] : (pkg.name.includes('Pilates') ? ['Pilates Studio'] : ['Gym Floor']),
      blacklisted: isBlacklisted,
      blacklist_reason: isBlacklisted ? 'Turnstile misconduct or unpaid dues' : null,
      blacklisted_by: isBlacklisted ? 'Rajesh Poojary' : null,
      blacklisted_at: isBlacklisted ? '2026-06-01T10:00:00Z' : null,
      complimentary: isComplimentary,
      special_inclusions: i % 15 === 0 ? 'Complimentary steam access + dedicated locker 14' : null,
      referred_by: i % 7 === 0 ? 'mem_001' : null,
      referral_code: `${fn.toUpperCase()}${memberCode.slice(-3)}`,
      lifetime_value: pkg.price + (i % 3 === 0 ? 1500000 : 0),
      media_consent: true,
      adjustment_credits_remaining: pkg.category === 'reformer_pilates' ? 2 : 0,
      assigned_trainer_id: i % 4 === 0 ? 'usr_trainer_01' : null,
      assigned_trainer_name: i % 4 === 0 ? 'Rajesh Poojary' : null,
    }

    list.push(member)
  }

  return list
}

export const SEEDED_MEMBERS: Member[] = generate659Members()

export function normalizeMember(m: any): Member {
  if (!m) return SEEDED_MEMBERS[0]

  const active_memberships: MembershipRecord[] = Array.isArray(m.active_memberships)
    ? m.active_memberships
    : Array.isArray(m.activeMemberships)
    ? m.activeMemberships
    : []

  const past_memberships: MembershipRecord[] = Array.isArray(m.past_memberships)
    ? m.past_memberships
    : Array.isArray(m.pastMemberships)
    ? m.pastMemberships
    : []

  const first_name = m.first_name || m.name?.split(' ')[0] || 'Member'
  const last_name = m.last_name || m.name?.split(' ').slice(1).join(' ') || ''
  const name = m.name || `${first_name} ${last_name}`.trim()
  const code = m.member_code || m.memberCode || `DNA-${m.id || '000'}`

  return {
    id: m.id || `mem_${Date.now()}`,
    member_code: code,
    memberCode: code,
    first_name,
    last_name,
    name,
    email: m.email || null,
    phone: m.phone || '+919820000000',
    gender: m.gender || 'male',
    dob: m.dob || null,
    joined_date: m.joined_date || m.joinedDate || '2025-01-15',
    status: (m.status || 'active').toLowerCase() as MemberStatus,
    active_memberships,
    past_memberships,
    kyc: {
      id_type: m.kyc?.id_type || 'Aadhaar',
      id_last_four: m.kyc?.id_last_four || null,
      id_verified: !!m.kyc?.id_verified,
      id_verifier: m.kyc?.id_verifier || null,
      id_verified_at: m.kyc?.id_verified_at || null,
      blood_group: m.kyc?.blood_group || null,
      emergency_contact_name: m.kyc?.emergency_contact_name || null,
      emergency_contact_phone: m.kyc?.emergency_contact_phone || null,
      emergency_contact_relation: m.kyc?.emergency_contact_relation || null,
      medical_notes: m.kyc?.medical_notes || null,
      injuries: m.kyc?.injuries || null,
    },
    consent: {
      sms: m.consent?.sms !== false,
      email: !!m.consent?.email,
      whatsapp: !!m.consent?.whatsapp,
      updated_at: m.consent?.updated_at || new Date().toISOString(),
    },
    attendance_streak: typeof m.attendance_streak === 'number' ? m.attendance_streak : (m.attendanceStreak || 0),
    last_visit_at: m.last_visit_at || m.lastVisitAt || null,
    total_check_ins: typeof m.total_check_ins === 'number' ? m.total_check_ins : (m.totalCheckIns || 0),
    fitness_metrics: Array.isArray(m.fitness_metrics) ? m.fitness_metrics : [],
    staff_notes: Array.isArray(m.staff_notes) ? m.staff_notes : [],
    tags: Array.isArray(m.tags) ? m.tags : [],
    blacklisted: !!m.blacklisted,
    blacklist_reason: m.blacklist_reason || null,
    blacklisted_by: m.blacklisted_by || null,
    blacklisted_at: m.blacklisted_at || null,
    complimentary: !!m.complimentary,
    special_inclusions: m.special_inclusions || null,
    referred_by: m.referred_by || null,
    referral_code: m.referral_code || `${first_name.toUpperCase()}${code.slice(-3)}`,
    lifetime_value: typeof m.lifetime_value === 'number' ? m.lifetime_value : (m.total_spend || active_memberships.reduce((acc, item) => acc + (item?.amount_paid || 0), 0)),
    media_consent: m.media_consent ?? null,
    adjustment_credits_remaining: typeof m.adjustment_credits_remaining === 'number' ? m.adjustment_credits_remaining : 2,
    assigned_trainer_id: m.assigned_trainer_id || null,
    assigned_trainer_name: m.assigned_trainer_name || null,
  }
}

// ─── Storage Helpers ───

let memoryMembers: Member[] = process.env.NODE_ENV === 'test' ? [...SEEDED_MEMBERS] : []
let inFlightMemberSync: Promise<Member[] | null> | null = null
let lastMemberSyncAt = 0

export function getStoredMembers(): Member[] {
  const isTestEnv = process.env.NODE_ENV === 'test'
  let list = memoryMembers
  if (typeof window !== 'undefined') {
    const isDbSynced = localStorage.getItem(DB_SYNCED_FLAG_KEY) === '1'
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) {
      if (isDbSynced || !isTestEnv) {
        return []
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(SEEDED_MEMBERS))
      list = SEEDED_MEMBERS
    } else {
      try {
        const parsed = JSON.parse(stored)
        if (Array.isArray(parsed) && (parsed.length > 0 || isDbSynced || !isTestEnv)) {
          list = parsed.map(normalizeMember)
        } else if (isTestEnv) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(SEEDED_MEMBERS))
          list = SEEDED_MEMBERS
        } else {
          list = []
        }
      } catch {
        list = isTestEnv ? SEEDED_MEMBERS : []
      }
    }
  }
  return list.map(normalizeMember)
}

export function saveMembers(members: Member[], options?: { silent?: boolean }) {
  memoryMembers = members
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(members))
  } catch {
    // Non-fatal: QuotaExceededError must never block Postgres sync
  }
  if (!options?.silent) {
    window.dispatchEvent(new Event('dna360_members_updated'))
  }
}

export function clearSyncedMembersCache() {
  memoryMembers = [...SEEDED_MEMBERS]
  inFlightMemberSync = null
  lastMemberSyncAt = 0
  if (typeof window === 'undefined') return
  try {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(DB_SYNCED_FLAG_KEY)
  } catch {
    // ignore storage errors
  }
}

export async function syncMembersFromRemote(force = false): Promise<Member[] | null> {
  if (typeof window === 'undefined') return null
  if (!force && inFlightMemberSync) return inFlightMemberSync
  if (!force && Date.now() - lastMemberSyncAt < 15_000) {
    return null
  }

  const run = (async () => {
    try {
      const res = await fetch('/api/members?limit=2000', { cache: 'no-store' })
      if (!res.ok) return null
      const data = await res.json().catch(() => null)
      if (!Array.isArray(data?.members)) return null
      if (data.source !== 'database' && data.members.length === 0) return null

      const normalized = data.members.map(normalizeMember)
      const prevSig = `${memoryMembers.length}:${memoryMembers[0]?.id || ''}:${memoryMembers[memoryMembers.length - 1]?.id || ''}`
      const nextSig = `${normalized.length}:${normalized[0]?.id || ''}:${normalized[normalized.length - 1]?.id || ''}`
      const wasSynced = localStorage.getItem(DB_SYNCED_FLAG_KEY) === '1'

      localStorage.setItem(DB_SYNCED_FLAG_KEY, '1')
      lastMemberSyncAt = Date.now()
      const shouldDispatch = !wasSynced || prevSig !== nextSig || force
      saveMembers(normalized, { silent: !shouldDispatch })
      return normalized
    } catch {
      return null
    } finally {
      inFlightMemberSync = null
    }
  })()

  inFlightMemberSync = run
  return run
}

// ─── Queries ───

export function getMembers(filters: MemberFilterOptions = {}): Member[] {
  let list = getStoredMembers()

  if (filters.search) {
    const q = filters.search.toLowerCase().trim()
    list = list.filter(m =>
      (m.name && m.name.toLowerCase().includes(q)) ||
      (m.member_code && m.member_code.toLowerCase().includes(q)) ||
      (m.phone && m.phone.includes(q)) ||
      (m.email && m.email.toLowerCase().includes(q))
    )
  }

  if (filters.status && filters.status !== 'all') {
    list = list.filter(m => {
      if (m.blacklisted) return filters.status === 'blacklisted'
      const hasGrace = (m.active_memberships || []).some(ms => ms && getEffectiveStatus(ms) === 'grace_period')
      const hasActive = (m.active_memberships || []).some(ms => ms && getEffectiveStatus(ms) === 'active')
      if (filters.status === 'grace_period') return hasGrace
      if (filters.status === 'active') return hasActive
      if (filters.status === 'inactive') return !hasActive && !hasGrace
      return m.status === filters.status
    })
  }

  if (filters.blacklisted !== undefined) {
    list = list.filter(m => m.blacklisted === filters.blacklisted)
  }

  if (filters.complimentary !== undefined) {
    list = list.filter(m => m.complimentary === filters.complimentary)
  }

  return list.sort((a, b) => {
    const timeB = b.joined_date ? new Date(b.joined_date).getTime() : 0
    const timeA = a.joined_date ? new Date(a.joined_date).getTime() : 0
    return (isNaN(timeB) ? 0 : timeB) - (isNaN(timeA) ? 0 : timeA)
  })
}

export function getMemberById(id: string): Member | null {
  return getStoredMembers().find(m => m.id === id) || null
}

export function createMember(data: Partial<Member> & Pick<Member, 'first_name' | 'last_name' | 'phone'>): Member {
  const members = getStoredMembers()
  const currentYear = new Date().getFullYear()
  const code = data.member_code || `DNA-${currentYear}-${String(members.length + 1).padStart(4, '0')}`
  const firstName = data.first_name.trim()
  const lastName = data.last_name.trim()
  const activeMemberships = data.active_memberships || []

  const newMember: Member = {
    id: data.id || `mem_${Date.now()}`,
    member_code: code,
    memberCode: code,
    first_name: firstName,
    last_name: lastName,
    name: data.name || `${firstName} ${lastName}`,
    email: data.email || null,
    phone: normalizeIndianPhone(data.phone),
    gender: data.gender || 'other',
    dob: data.dob || null,
    joined_date: data.joined_date || new Date().toISOString().slice(0, 10),
    status: data.status || 'active',
    active_memberships: activeMemberships,
    past_memberships: data.past_memberships || [],
    kyc: data.kyc || {
      id_type: 'Aadhaar',
      id_last_four: null,
      id_verified: false,
      id_verifier: null,
      id_verified_at: null,
      blood_group: null,
      emergency_contact_name: null,
      emergency_contact_phone: null,
      emergency_contact_relation: null,
      medical_notes: null,
      injuries: null,
    },
    consent: data.consent || {
      sms: true,
      email: !!data.email,
      whatsapp: false,
      updated_at: new Date().toISOString(),
    },
    attendance_streak: data.attendance_streak || 0,
    last_visit_at: data.last_visit_at || null,
    total_check_ins: data.total_check_ins || 0,
    fitness_metrics: data.fitness_metrics || [],
    staff_notes: data.staff_notes || [],
    tags: data.tags || [],
    blacklisted: data.blacklisted || false,
    blacklist_reason: data.blacklist_reason || null,
    blacklisted_by: data.blacklisted_by || null,
    blacklisted_at: data.blacklisted_at || null,
    complimentary: data.complimentary || false,
    special_inclusions: data.special_inclusions || null,
    referred_by: data.referred_by || null,
    referral_code: data.referral_code || `${firstName.toUpperCase()}${code.slice(-3)}`,
    lifetime_value: data.lifetime_value || activeMemberships.reduce((acc, m) => acc + (m?.amount_paid || 0), 0),
    media_consent: data.media_consent || null,
    adjustment_credits_remaining: data.adjustment_credits_remaining ?? 2,
    assigned_trainer_id: data.assigned_trainer_id || null,
    assigned_trainer_name: data.assigned_trainer_name || null,
  }

  members.unshift(newMember)
  saveMembers(members)

  if (typeof window !== 'undefined') {
    fetch('/api/members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member: newMember }),
    }).catch(() => {})

    const primaryMs = newMember.active_memberships?.[0]
    fetch('/api/essl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'SYNC_MEMBER',
        memberCode: newMember.member_code,
        name: newMember.name,
        expiryFrom: primaryMs?.activation_date || newMember.joined_date,
        expiryTo: primaryMs?.expiry_date || new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
        status: newMember.status,
      }),
    }).catch(() => {})
  }

  logAuditEvent({
    actor: { id: 'system', name: 'Front Desk', email: '', role: 'Staff' },
    action: 'CREATE',
    entity: 'Member',
    entityId: newMember.id,
    branchId: 'pow',
    description: `Registered new member ${newMember.name} (${newMember.member_code})`,
    afterState: newMember,
  })

  return newMember
}

export function updateMember(id: string, updates: Partial<Member>): Member | null {
  const members = getStoredMembers()
  const index = members.findIndex(m => m.id === id)
  if (index === -1) return null

  const before = members[index]
  const updated = normalizeMember({ ...before, ...updates })
  members[index] = updated
  saveMembers(members)

  // Invalidate any cached portal state for this member so portal updates instantly
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(`dna360_member_portal_state_${id}`)
      localStorage.removeItem(`dna360_member_portal_state_${updated.member_code}`)
    } catch {}

    fetch('/api/members', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member: updated }),
    }).catch(() => {})

    if (updates.active_memberships || updates.status !== undefined || updates.blacklisted !== undefined) {
      const primaryMs = updated.active_memberships?.[0]
      fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SYNC_MEMBER',
          memberCode: updated.member_code,
          name: updated.name,
          expiryFrom: primaryMs?.activation_date || updated.joined_date,
          expiryTo: primaryMs?.expiry_date || new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
          status: updated.blacklisted ? 'blacklisted' : updated.status,
        }),
      }).catch(() => {})
    }
  }

  logAuditEvent({
    actor: { id: 'system', name: 'Staff', email: '', role: 'Staff' },
    action: 'UPDATE',
    entity: 'Member',
    entityId: id,
    branchId: 'pow',
    description: `Updated member profile for ${updated.name}`,
    beforeState: before,
    afterState: updated,
  })

  return updated
}

export function addMembershipToMember(memberId: string, membership: MembershipRecord): Member | null {
  const member = getMemberById(memberId)
  if (!member) return null

  const updatedActive = [...(member.active_memberships || []), membership]
  const updatedLtv = (member.lifetime_value || 0) + (membership.amount_paid || 0)

  return updateMember(memberId, {
    active_memberships: updatedActive,
    lifetime_value: updatedLtv,
    status: 'active',
  })
}

export function blacklistMember(params: {
  memberId: string
  reason: string
  blacklistedBy: string
}): Member | null {
  return updateMember(params.memberId, {
    blacklisted: true,
    blacklist_reason: params.reason,
    blacklisted_by: params.blacklistedBy,
    blacklisted_at: new Date().toISOString(),
    status: 'blacklisted',
  })
}

export function unblacklistMember(memberId: string): Member | null {
  return updateMember(memberId, {
    blacklisted: false,
    blacklist_reason: null,
    blacklisted_by: null,
    blacklisted_at: null,
    status: 'active',
  })
}

export function addStaffNote(memberId: string, note: Omit<StaffNote, 'id' | 'timestamp'>): Member | null {
  const member = getMemberById(memberId)
  if (!member) return null

  const newNote: StaffNote = {
    ...note,
    id: `sn_${Date.now()}`,
    timestamp: new Date().toISOString(),
  }

  return updateMember(memberId, {
    staff_notes: [newNote, ...(member.staff_notes || [])],
  })
}

export function addFitnessMetric(memberId: string, metric: Omit<FitnessMetric, 'id'>): Member | null {
  const member = getMemberById(memberId)
  if (!member) return null

  const newMetric: FitnessMetric = {
    ...metric,
    id: `fm_${Date.now()}`,
  }

  return updateMember(memberId, {
    fitness_metrics: [...(member.fitness_metrics || []), newMetric],
  })
}

export function deleteMember(memberId: string): boolean {
  const members = getStoredMembers()
  const member = members.find(m => m.id === memberId)
  if (!member) return false

  const updated = members.filter(m => m.id !== memberId)
  saveMembers(updated)

  // Clean up any member portal cache upon deletion
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(`dna360_member_portal_state_${memberId}`)
      localStorage.removeItem(`dna360_member_portal_state_${member.member_code}`)
      localStorage.removeItem(`dna360_member_portal_bookings_${memberId}`)
    } catch {}

    fetch(`/api/members?id=${encodeURIComponent(memberId)}`, {
      method: 'DELETE',
    }).catch(() => {})

    // Also revoke physical eSSL door access upon deletion
    if (member.member_code) {
      fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'BLOCK_UNBLOCK',
          memberCode: member.member_code,
          commandType: 'Block',
        }),
      }).catch(() => {})
    }
  }

  logAuditEvent({
    actor: { id: 'system', name: 'Admin', email: '', role: 'Owner' },
    action: 'DELETE',
    entity: 'Member',
    entityId: memberId,
    branchId: 'pow',
    description: `Deleted member ${member.name} (${member.member_code})`,
    beforeState: member,
  })

  return true
}
