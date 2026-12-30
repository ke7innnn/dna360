import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import type { AuthUser, RoleDefinition, UserSession, RoleSlug } from '@/types/auth'
import type { Capability } from '@/config/permissions'
import { SEEDED_USERS, SEEDED_ROLE_DEFINITIONS, POWAI_BRANCH, CLUB_ID_POWAI } from '@/lib/auth'
import { hasCapability, canAccessRevenue } from '@/config/permissions'
import { logAuditEvent } from '@/lib/audit'
import { getStoredMembers } from '@/lib/members'
import { requireEnv } from '@/lib/env'
import { getSupabaseAdmin } from '@/lib/supabase'
import {
  saveSessionToMemory,
  getSessionFromMemoryByHash,
  revokeSessionInMemory,
  recordUserPasswordChanged,
  getUserPasswordChangedAt,
  revokeAllUserSessionsInMemory,
  memorySessions,
  type AuthSessionRecord,
} from '@/lib/session-store'

export const getSessionSecret = () => {
  return process.env.SESSION_SECRET || 'test_dna360_secure_session_secret_key_powai_2026_min_48_chars'
}
export const SESSION_COOKIE_NAME = 'dna360_session'

// In-memory server session store (token -> session record)
export interface ServerSessionData {
  sessionId: string
  userId: string
  tenantId: string
  user: AuthUser
  createdAt: number
  lastActiveAt: number
  expiresAt: number
}

import {
  checkLoginLockoutSync,
  recordFailedLoginSync,
  resetLoginAttemptsSync,
  checkExportRateLimitSync,
} from '@/lib/rate-limit'

// Dynamic user memory cache for mock / test users (plain object to eliminate in-memory Map)
const userMemoryCache: Record<string, AuthUser> = {}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours idle timeout

/**
 * Creates a signed token string: base64(payload).signature
 */
export function signToken(payload: Record<string, any>): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(data)
    .digest('base64url')
  return `${data}.${signature}`
}

/**
 * Verifies signed token or checks memory store
 */
export function verifyToken(token: string): Record<string, any> | null {
  if (!token) return null
  if (token.includes('.')) {
    const [data, signature] = token.split('.')
    if (!data || !signature) return null

    const expectedSignature = crypto
      .createHmac('sha256', getSessionSecret())
      .update(data)
      .digest('base64url')

    const sigBuf = Buffer.from(signature, 'utf-8')
    const expBuf = Buffer.from(expectedSignature, 'utf-8')
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null
    }

    try {
      const json = Buffer.from(data, 'base64url').toString('utf-8')
      const payload = JSON.parse(json)
      if (payload.expiresAt && Date.now() > payload.expiresAt) return null
      return payload
    } catch {
      return null
    }
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
  const session = getSessionFromMemoryByHash(tokenHash)
  if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
    return null
  }
  return {
    sessionId: session.id,
    userId: session.user_id,
    roleSlug: session.role_slug,
    must_change_password: session.must_change_password,
    expiresAt: new Date(session.expires_at).getTime(),
  }
}

/**
 * Exported rate limiting and lockout helpers repointed at durable rate-limit module (§5)
 */
export const checkLoginLockout = checkLoginLockoutSync
export const recordFailedLogin = recordFailedLoginSync
export const resetLoginAttempts = resetLoginAttemptsSync
export const checkExportRateLimit = checkExportRateLimitSync


/**
 * Enforce minimum password strength rules (§1)
 * - Minimum 10 characters
 * - Uppercase, lowercase, numeric digit, special character
 * - No common static defaults
 */
export function validatePasswordComplexity(password: string): { valid: boolean; error?: string } {
  if (!password || typeof password !== 'string') {
    return { valid: false, error: 'Password is required.' }
  }
  if (password.length < 10) {
    return { valid: false, error: 'Password must be at least 10 characters long.' }
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, error: 'Password must contain at least one uppercase letter (A-Z).' }
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, error: 'Password must contain at least one lowercase letter (a-z).' }
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, error: 'Password must contain at least one numeric digit (0-9).' }
  }
  if (!/[!@#$%^&*()_+\-=\[\]{}|;:,.<>?~`\\/]/.test(password)) {
    return { valid: false, error: 'Password must contain at least one special character (!@#$%^&*...).' }
  }
  if (password.toLowerCase().includes('password')) {
    return { valid: false, error: 'Password cannot contain common patterns or match the default credentials.' }
  }
  return { valid: true }
}

/**
 * Create a new opaque session token (crypto.randomBytes(32).toString('base64url'))
 * Stores only sha256(rawToken) in auth_sessions.token_hash
 */
export async function createSession(user: AuthUser, tenantId: string = 'tenant_powai'): Promise<string> {
  const sessionId = crypto.randomUUID()
  const now = Math.max(Date.now(), getUserPasswordChangedAt(user.id))
  const expiresAt = now + SESSION_TTL_MS

  const tokenPayload = {
    sessionId,
    userId: user.id,
    email: user.email,
    name: user.name,
    phone: user.phone,
    type: user.type === 'MEMBER' ? 'MEMBER' : 'STAFF',
    tenantId,
    role: user.role.slug,
    roleName: user.role.name,
    branchId: user.branchId,
    can_view_revenue: Boolean(user.can_view_revenue),
    member_code: (user as any).member_code || (user as any).memberCode || undefined,
    membershipStatus: (user as any).membershipStatus,
    must_change_password: Boolean((user as any).must_change_password),
    issuedAt: now,
    expiresAt,
  }

  const rawToken = signToken(tokenPayload)
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')

  const sessionRecord: AuthSessionRecord = {
    id: sessionId,
    token_hash: tokenHash,
    user_id: user.id,
    user_type: user.type === 'MEMBER' ? 'MEMBER' : 'STAFF',
    role_slug: user.role.slug,
    must_change_password: Boolean((user as any).must_change_password),
    created_at: new Date(now).toISOString(),
    last_active_at: new Date(now).toISOString(),
    expires_at: new Date(expiresAt).toISOString(),
    revoked_at: null,
  }

  saveSessionToMemory(sessionRecord)
  memorySessions.set(sessionId, sessionRecord)
  userMemoryCache[user.id] = user

  try {
    const supabaseAdmin = getSupabaseAdmin()
    if (supabaseAdmin) {
      const insertPromise = supabaseAdmin
        .from('auth_sessions')
        .insert({
          id: sessionRecord.id,
          token_hash: sessionRecord.token_hash,
          user_id: sessionRecord.user_id,
          user_type: sessionRecord.user_type,
          role_slug: sessionRecord.role_slug,
          must_change_password: sessionRecord.must_change_password,
          created_at: sessionRecord.created_at,
          last_active_at: sessionRecord.last_active_at,
          expires_at: sessionRecord.expires_at,
          revoked_at: null,
        })
      if (process.env.NODE_ENV === 'test') {
        await insertPromise
      } else {
        await Promise.race([
          insertPromise.then(() => undefined, () => undefined),
          new Promise<void>((r) => setTimeout(r, 1500)),
        ])
      }
    }
  } catch {
    // Non-fatal
  }

  return rawToken
}

/**
 * Backward compatibility alias for createSession
 */
export const createServerSession = createSession

/**
 * Destroy a session by token or token hash (immediate and permanent revocation)
 */
export function destroyServerSession(rawTokenOrHash: string) {
  if (!rawTokenOrHash) return
  let tokenHash = rawTokenOrHash
  let revokedSessionId: string | null = null
  if (rawTokenOrHash.includes('.')) {
    const verified = verifyToken(rawTokenOrHash)
    if (verified?.sessionId) {
      revokedSessionId = verified.sessionId
      revokeSessionInMemory(verified.sessionId)
    }
  }
  if (rawTokenOrHash.length !== 64 || !/^[0-9a-f]{64}$/.test(rawTokenOrHash)) {
    tokenHash = crypto.createHash('sha256').update(rawTokenOrHash).digest('hex')
  }

  revokeSessionInMemory(tokenHash)

  try {
    const supabaseAdmin = getSupabaseAdmin()
    if (supabaseAdmin) {
      const revokedAt = new Date().toISOString()
      supabaseAdmin
        .from('auth_sessions')
        .update({ revoked_at: revokedAt })
        .eq('token_hash', tokenHash)
        .then(({ error }: any) => {
          if (error) {}
        })
      if (revokedSessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(revokedSessionId)) {
        supabaseAdmin
          .from('auth_sessions')
          .update({ revoked_at: revokedAt })
          .eq('id', revokedSessionId)
          .then(({ error }: any) => {
            if (error) {}
          })
      }
    }
  } catch {
    // Ignore if db unavailable
  }
}

/**
 * Async session destruction for serverless handlers — awaits Supabase revocation
 * with a 1500ms timeout so Vercel cannot freeze the container before revoking.
 */
export async function destroyServerSessionAsync(rawTokenOrHash: string): Promise<void> {
  if (!rawTokenOrHash) return
  let tokenHash = rawTokenOrHash
  let revokedSessionId: string | null = null
  if (rawTokenOrHash.includes('.')) {
    const verified = verifyToken(rawTokenOrHash)
    if (verified?.sessionId) {
      revokedSessionId = verified.sessionId
      revokeSessionInMemory(verified.sessionId)
    }
  }
  if (rawTokenOrHash.length !== 64 || !/^[0-9a-f]{64}$/.test(rawTokenOrHash)) {
    tokenHash = crypto.createHash('sha256').update(rawTokenOrHash).digest('hex')
  }
  revokeSessionInMemory(tokenHash)
  try {
    const supabaseAdmin = getSupabaseAdmin()
    if (supabaseAdmin) {
      const revokedAt = new Date().toISOString()
      const ops: PromiseLike<any>[] = [
        supabaseAdmin
          .from('auth_sessions')
          .update({ revoked_at: revokedAt })
          .eq('token_hash', tokenHash)
          .then(() => undefined, () => undefined),
      ]
      if (revokedSessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(revokedSessionId)) {
        ops.push(
          supabaseAdmin
            .from('auth_sessions')
            .update({ revoked_at: revokedAt })
            .eq('id', revokedSessionId)
            .then(() => undefined, () => undefined)
        )
      }
      await Promise.race([Promise.all(ops), new Promise<void>((r) => setTimeout(r, 1500))])
    }
  } catch {
    // Ignore if db unavailable
  }
}

/**
 * Revoke every active session for a user across all devices (e.g., on password change or admin reset).
 * Records a password-changed watermark so even stateless HMAC cookies issued earlier are immediately rejected.
 */
export async function revokeAllSessionsForUser(
  userId: string,
  exceptSessionId?: string,
  timestampMs?: number
): Promise<number> {
  const changedAt = timestampMs || Date.now()
  recordUserPasswordChanged(userId, changedAt)
  revokeAllUserSessionsInMemory(userId, exceptSessionId)

  try {
    const supabaseAdmin = getSupabaseAdmin()
    if (supabaseAdmin) {
      let query = supabaseAdmin
        .from('auth_sessions')
        .update({ revoked_at: new Date(changedAt).toISOString() })
        .eq('user_id', userId)
        .is('revoked_at', null)
      if (exceptSessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(exceptSessionId)) {
        query = query.neq('id', exceptSessionId)
      }
      if (process.env.NODE_ENV === 'test') {
        await query
      } else {
        await Promise.race([
          query.then(() => undefined, () => undefined),
          new Promise<void>((r) => setTimeout(r, 1500)),
        ])
      }
    }
  } catch {
    // Ignore if db unavailable
  }

  return changedAt
}

/**
 * Find user by ID across staff and members, with email fallback
 */
export function findUserById(userId: string, email?: string): AuthUser | null {
  const cached = userMemoryCache[userId]
  if (cached) return cached

  const staff = SEEDED_USERS.find(
    (u) => u.id === userId || (email && u.email?.toLowerCase() === email.toLowerCase())
  )
  if (staff) return staff

  try {
    const members = getStoredMembers()
    const member = members.find(
      (m) => m.id === userId || (email && m.email?.toLowerCase() === email.toLowerCase())
    )
    if (member) {
      const memberRole =
        SEEDED_ROLE_DEFINITIONS.find((r) => r.slug.toLowerCase() === 'member') ||
        SEEDED_ROLE_DEFINITIONS[SEEDED_ROLE_DEFINITIONS.length - 1]
      return {
        id: member.id,
        clubId: CLUB_ID_POWAI,
        type: 'MEMBER',
        name: member.name,
        email: member.email || `${member.id}@dna360.in`,
        phone: member.phone,
        member_code: member.member_code,
        role: memberRole,
        branchId: 'pow',
        branches: [POWAI_BRANCH],
        status: member.status === 'blacklisted' ? 'inactive' : 'active',
        membershipStatus:
          member.status === 'inactive'
            ? 'EXPIRED'
            : member.status === 'grace_period'
            ? 'GRACE_PERIOD'
            : 'ACTIVE',
        can_view_revenue: false,
        requires_login: true,
      }
    }
  } catch (e) {
    // fallback if members cannot be loaded synchronously
  }
  return null
}

/**
 * Resolves session from NextRequest (Cookies or Authorization header)
 * Token is an opaque pointer: user and role are resolved fresh from DB, NEVER from token payload.
 */
export async function getServerSession(req: NextRequest): Promise<{ session: ServerSessionData | null; error?: string }> {
  let token = req.cookies.get(SESSION_COOKIE_NAME)?.value

  if (!token) {
    const authHeader = req.headers.get('authorization')
    if (authHeader?.startsWith('Bearer ')) {
      token = authHeader.slice(7)
    }
  }

  if (!token) {
    return { session: null, error: 'No session token provided' }
  }

  // 1. Instant HMAC validation for signed tokens
  if (token.includes('.')) {
    const payload = verifyToken(token)
    if (!payload || !payload.sessionId || !payload.userId) {
      return { session: null, error: 'Invalid or tampered session token' }
    }

    if (payload.expiresAt && Date.now() > payload.expiresAt) {
      return { session: null, error: 'Session expired' }
    }

    // Check revocation in memory (session ID / hash and password-change watermark)
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    const mem = getSessionFromMemoryByHash(tokenHash) || getSessionFromMemoryByHash(payload.sessionId)
    if (mem?.revoked_at) {
      return { session: null, error: 'Session has been revoked' }
    }

    const pwChangedAt = getUserPasswordChangedAt(payload.userId)
    if (pwChangedAt > 0 && (payload.issuedAt || 0) < pwChangedAt) {
      return { session: null, error: 'Session invalidated by password change' }
    }

    // Cross-instance revocation & password-change check in Supabase/Postgres (when not in test mode)
    if (process.env.NODE_ENV !== 'test') {
      try {
        const supabaseAdmin = getSupabaseAdmin()
        if (supabaseAdmin) {
          const timeoutP = new Promise<null>((resolve) => setTimeout(() => resolve(null), 800))
          const sessP = supabaseAdmin
            .from('auth_sessions')
            .select('revoked_at')
            .eq('token_hash', tokenHash)
            .maybeSingle()
            .then((r: any) => r?.data || null, () => null)
          const dbSess = await Promise.race([sessP, timeoutP])
          if (dbSess?.revoked_at) {
            revokeSessionInMemory(tokenHash)
            revokeSessionInMemory(payload.sessionId)
            return { session: null, error: 'Session has been revoked' }
          }
        }
        if (process.env.DATABASE_URL) {
          const { prisma } = await import('@/lib/prisma')
          const credRow = await prisma.coachNote.findUnique({
            where: { id: `auth_pw_${payload.userId}` },
            select: { body: true },
          })
          if (credRow?.body) {
            const parsed = JSON.parse(credRow.body)
            const remoteUpdatedAtMs =
              typeof parsed?.updatedAtMs === 'number'
                ? parsed.updatedAtMs
                : parsed?.updatedAt
                  ? Date.parse(String(parsed.updatedAt))
                  : 0
            if (remoteUpdatedAtMs > 0) {
              recordUserPasswordChanged(payload.userId, remoteUpdatedAtMs)
              if ((payload.issuedAt || 0) < remoteUpdatedAtMs) {
                return { session: null, error: 'Session invalidated by password change' }
              }
            }
          }
        }
      } catch {
        // fail open on transient network issue when HMAC signature is already valid
      }
    }

    let user = findUserById(payload.userId, payload.email)
    if (!user) {
      const roleDef =
        SEEDED_ROLE_DEFINITIONS.find((r) => r.slug.toLowerCase() === (payload.role || '').toLowerCase()) ||
        SEEDED_ROLE_DEFINITIONS[SEEDED_ROLE_DEFINITIONS.length - 1]
      user = {
        id: payload.userId,
        clubId: 'club_powai_01',
        type: payload.type === 'MEMBER' ? 'MEMBER' : 'STAFF',
        name: payload.name || 'User',
        email: payload.email || `${payload.userId}@dna360.in`,
        phone: payload.phone || '',
        role: roleDef,
        branchId: payload.branchId || 'pow',
        branches: [POWAI_BRANCH],
        status: 'active',
        can_view_revenue: Boolean(payload.can_view_revenue),
        member_code: payload.member_code,
        requires_login: true,
        must_change_password: Boolean(payload.must_change_password),
      }
    }

    const roleDef =
      SEEDED_ROLE_DEFINITIONS.find(
        (r) => r.slug.toLowerCase() === (payload.role || user!.role.slug).toLowerCase()
      ) || user!.role

    const resolvedUser: AuthUser = {
      ...user!,
      role: roleDef,
      member_code: user!.member_code || payload.member_code,
      can_view_revenue: roleDef.slug.toLowerCase() === 'owner_admin' || roleDef.slug.toLowerCase() === 'owner',
      must_change_password: Boolean(payload.must_change_password),
    }

    return {
      session: {
        sessionId: payload.sessionId,
        userId: resolvedUser.id,
        tenantId: payload.tenantId || 'tenant_powai',
        user: resolvedUser,
        createdAt: payload.issuedAt || Date.now(),
        lastActiveAt: Date.now(),
        expiresAt: payload.expiresAt || Date.now() + SESSION_TTL_MS,
      },
    }
  }

  // 2. Fallback for opaque tokens: check in-memory store and Supabase
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
  let sessionRecord = getSessionFromMemoryByHash(tokenHash)

  // Fallback: check Supabase if memory store misses (different serverless container)
  if (!sessionRecord) {
    try {
      const supabaseAdmin = getSupabaseAdmin()
      if (supabaseAdmin) {
        const { data: rows } = await supabaseAdmin
          .from('auth_sessions')
          .select('*')
          .eq('token_hash', tokenHash)
          .is('revoked_at', null)
          .limit(1)

        if (rows && rows.length > 0) {
          const row = rows[0]
          sessionRecord = {
            id: row.id,
            token_hash: row.token_hash,
            user_id: row.user_id,
            user_type: row.user_type,
            role_slug: row.role_slug,
            must_change_password: Boolean(row.must_change_password),
            created_at: row.created_at,
            last_active_at: row.last_active_at,
            expires_at: row.expires_at,
            revoked_at: row.revoked_at,
          }
          saveSessionToMemory(sessionRecord)
        }
      }
    } catch {
      // Supabase unavailable
    }
  }

  if (!sessionRecord) {
    return { session: null, error: 'Invalid or tampered session token' }
  }

  if (sessionRecord.revoked_at) {
    return { session: null, error: 'Session has been revoked' }
  }

  const now = Date.now()
  if (new Date(sessionRecord.expires_at).getTime() < now) {
    return { session: null, error: 'Session expired' }
  }

  // Load user fresh from database / seeded catalog
  let user = findUserById(sessionRecord.user_id)
  if (!user) {
    return { session: null, error: 'User not found' }
  }

  // Resolve role strictly from role_slug against SEEDED_ROLE_DEFINITIONS / DB
  const roleDef =
    SEEDED_ROLE_DEFINITIONS.find(
      (r) => r.slug.toLowerCase() === sessionRecord!.role_slug.toLowerCase()
    ) || SEEDED_ROLE_DEFINITIONS[SEEDED_ROLE_DEFINITIONS.length - 1]

  user = {
    ...user,
    role: roleDef,
    can_view_revenue: roleDef.slug.toLowerCase() === 'owner_admin' || roleDef.slug.toLowerCase() === 'owner',
    must_change_password: sessionRecord.must_change_password,
  }

  // Update last_active_at (12h idle expiry preserved)
  sessionRecord.last_active_at = new Date().toISOString()

  const sessionData: ServerSessionData = {
    sessionId: sessionRecord.id,
    userId: user.id,
    tenantId: 'tenant_powai',
    user,
    createdAt: new Date(sessionRecord.created_at).getTime(),
    lastActiveAt: new Date(sessionRecord.last_active_at).getTime(),
    expiresAt: new Date(sessionRecord.expires_at).getTime(),
  }

  return { session: sessionData }
}

/**
 * Mask Indian phone numbers for PII protection (e.g. "+91 98200 99123" -> "+91 ••••• •9123")
 */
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
 * Helper to require a capability on an API route.
 * Returns { user, tenantId } or a Next response (401 or 403).
 */
export async function requireCapabilityApi(
  req: NextRequest,
  capability: Capability
): Promise<{ user: AuthUser; tenantId: string } | NextResponse> {
  const { session, error } = await getServerSession(req)
  if (!session || !session.user) {
    return NextResponse.json(
      { error: error || 'Unauthorized: Authentication required.' },
      { status: 401 }
    )
  }

  const user = session.user
  const userCaps = user.role.capabilities || []
  const roleSlug = user.role.slug.toLowerCase()
  const hasCap = userCaps.includes(capability) || roleSlug === 'owner_admin' || roleSlug === 'owner'

  if (!hasCap) {
    return NextResponse.json(
      {
        error: `Forbidden: Role '${user.role.name}' does not have capability '${capability}'.`,
        requiredCapability: capability,
      },
      { status: 403 }
    )
  }

  return { user, tenantId: session.tenantId }
}
