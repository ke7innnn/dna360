/* ============================================================
   DNA 360 — Client-Safe Auth Utilities & Role Definitions
   Safe to import in 'use client' components and Edge Middleware.
   NEVER contains staff credentials, password hashes, temporary
   passwords, or private employee PII (phones/PF UANs/PINs).
   ============================================================ */

import type { AuthUser, RoleDefinition } from '@/types/auth'
import type { Capability } from '@/config/permissions'
import { ROLE_CAPS, hasCapability, canAccessRevenue } from '@/config/permissions'

export const CLUB_ID_POWAI = 'club_powai_01'
export const PRODUCTION_STAFF_COUNT = 32

export const POWAI_BRANCH = {
  id: 'pow',
  name: 'Hiranandani Gardens, Powai',
  code: 'POW',
  address: 'Knowledge Park, 502, Hiranandani Gardens, Mumbai Suburban, Maharashtra 400076',
  timezone: 'Asia/Kolkata',
  phone: '+919324462384',
  isActive: true,
}

// ─── 13 Role Definitions (9 Canonical + Support & Member) ───
export const SEEDED_ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    id: 'role_owner_admin',
    name: 'Executive Admin / Owner',
    slug: 'owner_admin',
    description: 'Unrestricted administrative access. Full revenue, all exports, settings, pricing, and role management.',
    capabilities: ROLE_CAPS.owner_admin,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_owner',
    name: 'Owner / Executive',
    slug: 'OWNER',
    description: 'Unrestricted administrative access. Full revenue, all exports, settings, pricing, and role management.',
    capabilities: ROLE_CAPS.OWNER,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_hr_head',
    name: 'HR Head',
    slug: 'hr_head',
    description: 'Manages people, staff rosters, attendance, and audit trail.',
    capabilities: ROLE_CAPS.hr_head,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_marketing_head',
    name: 'Marketing Head',
    slug: 'marketing_head',
    description: 'Runs marketing campaigns, CRM leads pipeline, and member directory overview.',
    capabilities: ROLE_CAPS.manager,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_sales_head',
    name: 'Asst Sales Head',
    slug: 'sales_head',
    description: 'Directs sales desk, memberships, enrollments, and operational tax billing.',
    capabilities: ROLE_CAPS.sales_head,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_sales_consultant',
    name: 'Sales Consultant',
    slug: 'sales_consultant',
    description: 'Lead pipeline, member enrollments, and operational invoices.',
    capabilities: ROLE_CAPS.sales_consultant,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_front_desk',
    name: 'Front Desk Operations',
    slug: 'front_desk',
    description: 'Front desk turnstile scanning, check-in operations, and day passes.',
    capabilities: ROLE_CAPS.front_desk,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_supervisor',
    name: 'Supervisor',
    slug: 'supervisor',
    description: 'Turnstile gate operations, check-in feeds, and staff attendance monitoring.',
    capabilities: ROLE_CAPS.supervisor,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_head_trainer',
    name: 'Head Trainer',
    slug: 'head_trainer',
    description: 'Studio timetables, trainer allocations, class bookings, workout programming, check-in view.',
    capabilities: ROLE_CAPS.head_trainer,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_general_trainer',
    name: 'General Trainer',
    slug: 'general_trainer',
    description: 'Scoped to assigned personal training clients and assigned sessions only. Log workouts and self-service.',
    capabilities: ROLE_CAPS.general_trainer,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_trainer',
    name: 'General Trainer (Legacy)',
    slug: 'TRAINER',
    description: 'Scoped to assigned personal training clients and assigned sessions only.',
    capabilities: ROLE_CAPS.TRAINER,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_fitness_consultant',
    name: 'Fitness Consultant (Legacy)',
    slug: 'FITNESS_CONSULTANT',
    description: 'Sales floor & front desk: lead pipeline, member enrollments, operational invoices, and turnstile check-ins.',
    capabilities: ROLE_CAPS.FITNESS_CONSULTANT,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_masseur',
    name: 'Masseur (Service)',
    slug: 'masseur',
    description: 'Scoped to assigned clients and therapy session bookings + staff self-service.',
    capabilities: ROLE_CAPS.masseur,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_employee',
    name: 'Employee (Support Staff)',
    slug: 'employee',
    description: 'Staff self-service baseline: attendance punch logs, shift schedules, payslips, and profile.',
    capabilities: ROLE_CAPS.employee,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'role_member',
    name: 'Member',
    slug: 'member',
    description: 'Member self-service portal: rolling QR token, class bookings, tax invoice receipts, and renewals.',
    capabilities: ROLE_CAPS.member,
    isSystem: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
]

export function normaliseIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 10) return `+91${digits}`
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`
  if (digits.length === 13 && digits.startsWith('910')) return `+91${digits.slice(3)}`
  if (digits.length === 14 && digits.startsWith('0091')) return `+91${digits.slice(4)}`
  return raw
}

export function maskPhoneNumber(phone: string): string {
  if (!phone) return ''
  const trimmed = phone.trim()
  if (trimmed.length <= 4) return '••••'
  const lastFour = trimmed.slice(-4)
  if (trimmed.startsWith('+91')) {
    return `+91 ••••• •${lastFour}`
  }
  return `••••••${lastFour}`
}

/**
 * Default Redirect after Login based on Role & Population
 */
export function getRoleDefaultRedirect(userOrSlug: AuthUser | string, maybeUser?: AuthUser): string {
  const user = typeof userOrSlug === 'object' ? userOrSlug : maybeUser
  const rawSlug = typeof userOrSlug === 'string' ? userOrSlug : user?.role?.slug || ''
  const slug = rawSlug.toLowerCase()

  if (user?.must_change_password) {
    return '/change-password'
  }
  if (user?.type === 'MEMBER' || slug === 'member') {
    return '/m'
  }
  // Staff routing
  if (slug === 'owner_admin' || slug === 'owner' || slug === 'sales_head' || slug === 'marketing_head') {
    return '/overview'
  }
  if (slug === 'hr_head') {
    return '/staff'
  }
  if (slug === 'head_trainer' || slug === 'general_trainer' || slug === 'trainer' || slug === 'masseur') {
    return '/classes'
  }
  if (slug === 'sales_consultant' || slug === 'fitness_consultant') {
    return '/leads'
  }
  if (slug === 'front_desk') {
    return '/front-desk'
  }
  if (slug === 'supervisor') {
    return '/attendance'
  }
  return '/overview'
}

/**
 * Server-side / Client Capability Guard Helper (§7)
 */
export function requireCapability(user: AuthUser | null, capability: Capability): boolean {
  if (!user) return false
  const slug = user.role.slug.toLowerCase()
  if (slug === 'owner_admin' || slug === 'owner') return true
  return hasCapability(user.role.slug, capability)
}

/**
 * Scoped record check (Kills IDOR (§7))
 */
export function canAccessMemberRecord(user: AuthUser | null, targetMemberId: string): boolean {
  if (!user) return false
  const slug = user.role.slug.toLowerCase()
  if (slug === 'owner_admin' || slug === 'owner' || hasCapability(user.role.slug, 'members.view.all')) {
    return true
  }
  if (hasCapability(user.role.slug, 'members.view.own')) {
    return user.assignedClientIds?.includes(targetMemberId) ?? false
  }
  if (user.type === 'MEMBER' || slug === 'member') {
    return user.id === targetMemberId
  }
  return false
}

// Re-exports & Compatibility Helpers
export { canAccessRevenue, hasCapability } from '@/config/permissions'
export const normalizeIndianPhone = normaliseIndianPhone

/**
 * Public-safe sales rep labels for invoice attribution dropdowns.
 * Contains zero credentials, hashes, or personal phone numbers.
 */
export function getSalesReps(): { id: string; name: string; designation: string }[] {
  return [
    { id: 'usr_owner_01', name: 'Executive Admin', designation: 'Owner / Executive' },
    { id: 'usr_staff_10', name: 'Monica Picholla', designation: 'Asst Sales Head' },
    { id: 'usr_staff_14', name: 'Krish Rawat', designation: 'Sales Executive' },
  ]
}
