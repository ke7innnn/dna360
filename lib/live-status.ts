/* ============================================================
   DNA 360 — Live Date/Lifecycle & Entitlement Helpers
   Pure, IST-anchored helpers shared across API routes and UI
   so stale Postgres Member.status / Membership.status values
   never drift out of sync with real expiry dates.
   ============================================================ */

import { toLocalDateStr, localDateOffset } from '@/lib/dates'

export type LiveMemberStatus =
  | 'active'
  | 'expiring_soon'
  | 'grace_period'
  | 'inactive'
  | 'frozen'
  | 'blacklisted'

export interface MembershipDateLike {
  status?: string | null
  expiryDate?: string | null
  expiry_date?: string | null
  category?: string | null
  product_category?: string | null
}

export interface MemberStatusInput {
  status?: string | null
  blacklisted?: boolean | null
  memberships?: MembershipDateLike[] | null
  active_memberships?: MembershipDateLike[] | null
  past_memberships?: MembershipDateLike[] | null
}

/**
 * Computes the true live status of a member strictly from IST today's date
 * and real membership expiry dates, while honoring manual `blacklisted` and
 * `frozen` holds.
 */
export function computeLiveMemberStatusFromDates(
  input: MemberStatusInput,
  todayStr: string = toLocalDateStr(),
  graceCutoff: string = localDateOffset(-7),
  expiringCutoff: string = localDateOffset(30)
): LiveMemberStatus {
  const rawStatus = String(input.status || '').toLowerCase()
  if (input.blacklisted || rawStatus === 'blacklisted') return 'blacklisted'
  if (rawStatus === 'frozen') return 'frozen'

  const allMs: MembershipDateLike[] = [
    ...(Array.isArray(input.memberships) ? input.memberships : []),
    ...(Array.isArray(input.active_memberships) ? input.active_memberships : []),
    ...(Array.isArray(input.past_memberships) ? input.past_memberships : []),
  ]

  const nonVoidWithExpiry = allMs.filter((ms) => {
    const st = String(ms.status || '').toLowerCase()
    const exp = ms.expiryDate || ms.expiry_date
    return st !== 'void' && st !== 'cancelled' && Boolean(exp)
  })

  if (nonVoidWithExpiry.length === 0) {
    if (
      rawStatus === 'active' ||
      rawStatus === 'expiring_soon' ||
      rawStatus === 'grace_period' ||
      rawStatus === 'inactive'
    ) {
      return rawStatus
    }
    return 'inactive'
  }

  const gymRows = nonVoidWithExpiry.filter(
    (ms) => (ms.category || ms.product_category) === 'gym_membership'
  )
  const candidates = gymRows.length > 0 ? gymRows : nonVoidWithExpiry

  let maxExpiry = ''
  for (const ms of candidates) {
    const exp = String(ms.expiryDate || ms.expiry_date || '').slice(0, 10)
    if (exp && exp > maxExpiry) maxExpiry = exp
  }

  if (!maxExpiry || maxExpiry < graceCutoff) return 'inactive'
  if (maxExpiry < todayStr) return 'grace_period'
  if (maxExpiry <= expiringCutoff) return 'expiring_soon'
  return 'active'
}

/**
 * Checks whether a membership row is currently valid (not expired/void).
 * When `includeGrace` is true, allows the 7-day grace window past expiryDate.
 */
export function isMembershipCurrentlyValid(
  ms: MembershipDateLike,
  includeGrace = true,
  todayStr: string = toLocalDateStr(),
  graceCutoff: string = localDateOffset(-7)
): boolean {
  if (String(ms.status || '').toLowerCase() !== 'active') return false
  const exp = String(ms.expiryDate || ms.expiry_date || '').slice(0, 10)
  if (!exp) return true
  const cutoff = includeGrace ? graceCutoff : todayStr
  return exp >= cutoff
}

/**
 * Derives separate Happy Hours access windows for Gym vs Reformer Pilates plans.
 */
export function deriveHappyHoursWindow(
  productName?: string | null,
  category?: string | null
): { start: string; end: string } | null {
  if (!/happy\s*hours?/i.test(productName || '')) return null
  if (category === 'reformer_pilates' || /pilates/i.test(productName || '')) {
    return { start: '14:00', end: '16:00' }
  }
  return { start: '12:00', end: '15:30' }
}

/**
 * Detects fabricated placeholder emails generated at login when a member has no real email.
 */
export function isSyntheticMemberEmail(email?: string | null): boolean {
  if (!email) return true
  return /^(prod_mem_|mem_|guest_)[a-z0-9_]+@dna360\.in$/i.test(email.trim())
}
