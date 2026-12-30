import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import {
  createServerSession,
  destroyServerSession,
  SESSION_COOKIE_NAME,
} from '@/lib/server-auth'
import {
  checkLockout,
  recordFailedAttempt,
  clearAttempts,
} from '@/lib/rate-limit'
import { SEEDED_USERS, SEEDED_ROLE_DEFINITIONS, SEEDED_DEFAULT_PASSWORD_HASH, normaliseIndianPhone, getRoleDefaultRedirect } from '@/lib/auth'
import { computeLiveMemberStatusFromDates } from '@/lib/live-status'
import { getStoredMembers } from '@/lib/members'
import { logAuditEvent } from '@/lib/audit'
import { supabase } from '@/lib/supabase'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const GENERIC_INVALID_MSG = 'Invalid credentials. Check your email or phone and password.'

// Constant-work dummy hash to mitigate user enumeration timing attacks
const DUMMY_HASH = '$2b$12$e8YQj0kE3vY0NqT9QO7K5u5zWqE6Vq3o5e4Pz8l4K6f1v9Y8X2y8K'

function genericFailure(isLocked: boolean = false, remainingSeconds: number = 0) {
  if (isLocked) {
    const res = NextResponse.json(
      {
        error: 'Too many failed login attempts. Account temporarily locked for 15 minutes.',
        code: 'ACCOUNT_LOCKED',
        locked: true,
        remainingSeconds,
      },
      { status: 429 }
    )
    if (remainingSeconds > 0) {
      res.headers.set('Retry-After', String(remainingSeconds))
    }
    return res
  }
  return NextResponse.json(
    {
      error: GENERIC_INVALID_MSG,
      code: 'INVALID_CREDENTIALS',
    },
    { status: 401 }
  )
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const rawId = body.identifier || body.email || body.phone
    const { password, otp } = body

    if (!rawId) {
      return NextResponse.json({ error: 'Identifier (email or phone) is required.' }, { status: 400 })
    }

    const identifier = String(rawId).trim()
    const cleanId = identifier.toLowerCase().replace(/\s+/g, ' ')
    const cleanPhone = normaliseIndianPhone(identifier)

    // Extract client IP (strict gate prevents user lockout denial-of-service)
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1'

    // 1. Check rate limit lockout keyed on identifier and IP separately (§5) — enforced BEFORE password check in ALL environments
    const lockout = await checkLockout(cleanId, clientIp)
    if (lockout.isLocked) {
      return genericFailure(true, lockout.remainingSeconds || 900)
    }

    // 2. Authentication Flow
    let authenticated = false
    let mustChangePassword = false
    let matchedUser: any = null

    // 1. Check Staff Directory by Full Name, Email, Employee Code, or unique personal Phone
    const SHARED_DESK_PHONES = new Set(['+919324462384', '+918422824228', '9324462384', '8422824228'])
    const STAFF_ALIASES: Record<string, string> = {
      'jateen gaonkar': 'jateen gaokar',
      'jateen kadam': 'jateen gaokar',
      'aditya shinde': 'aditya sarmalkar',
      'vaibhav pawar': 'vaibhav gawade',
      'mohd hussain ansari': 'hussain ansari',
      'hussain shaikh': 'hussain ansari',
      'liladhar gaikwad': 'liladhar kahiram mestry',
      'suresh patil': 'suresh jivanvar',
      'kishun safi': 'kisan safi',
      'dashrath lolam': 'dasharath lolam',
      'pandurang sankpal': 'pandurang sakpal',
    }
    const resolvedStaffQuery = STAFF_ALIASES[cleanId] || cleanId

    matchedUser = SEEDED_USERS.find((u) => {
      const uName = (u.name || '').toLowerCase().replace(/\s+/g, ' ').trim()
      const uEmail = (u.email || '').toLowerCase().trim()
      const uEmpCode = (u.employeeCode || '').toLowerCase().trim()
      const uPhone = (u.phone || '').trim()
      const isSharedDeskPhone = SHARED_DESK_PHONES.has(uPhone) || SHARED_DESK_PHONES.has(cleanPhone) || SHARED_DESK_PHONES.has(identifier)
      return (
        uName === cleanId ||
        uName === resolvedStaffQuery ||
        (Boolean(uEmail) && uEmail === cleanId) ||
        (Boolean(uEmpCode) && uEmpCode === cleanId) ||
        (!isSharedDeskPhone && (uPhone === cleanPhone || uPhone === identifier))
      )
    })

    // Immediately block inactive/suspended or biometric-only (requires_login: false) staff
    if (matchedUser && (matchedUser.status !== 'active' || matchedUser.requires_login === false)) {
      const attempt = await recordFailedAttempt(cleanId, clientIp)
      return genericFailure(attempt.isLocked, attempt.isLocked ? 900 : 0)
    }

    // 2. Check Member Directory by Full Name, Email, Phone, or Member Code (Prisma first in live DB)
    if (!matchedUser) {
      try {
        let found: any = null

        const phoneDigitsOnly = identifier.replace(/\D/g, '')
      if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
          try {
            const dbMember = await prisma.member.findFirst({
              where: {
                OR: [
                  { email: { equals: cleanId, mode: 'insensitive' } },
                  { phone: cleanPhone },
                  { phone: identifier },
                  ...(phoneDigitsOnly.length === 9 ? [{ phone: `+91${phoneDigitsOnly}` }] : []),
                  { memberCode: { equals: cleanId, mode: 'insensitive' } },
                  { name: { equals: cleanId, mode: 'insensitive' } },
                ],
              },
              include: {
                memberships: { orderBy: { expiryDate: 'desc' }, take: 5 },
              },
            })
            if (dbMember) {
              found = {
                id: dbMember.id,
                name: dbMember.name,
                email: dbMember.email,
                phone: dbMember.phone,
                member_code: dbMember.memberCode,
                status: computeLiveMemberStatusFromDates(dbMember),
              }
            }
          } catch {}
        }

        if (!found) {
          const members = getStoredMembers()
          found = members.find((m: any) => {
            const mName = (m.name || '').toLowerCase().replace(/\s+/g, ' ').trim()
            const mEmail = (m.email || '').toLowerCase().trim()
            const mPhone = (m.phone || '').trim()
            const mCode = (m.member_code || '').toLowerCase().trim()
            return (
              mName === cleanId ||
              mEmail === cleanId ||
              mPhone === cleanPhone ||
              mPhone === identifier ||
              mCode === cleanId
            )
          })
        }

        if (found) {
          const memberRole =
            SEEDED_ROLE_DEFINITIONS.find((r) => r.slug.toLowerCase() === 'member') ||
            SEEDED_ROLE_DEFINITIONS[SEEDED_ROLE_DEFINITIONS.length - 1]

          matchedUser = {
            id: found.id,
            clubId: 'club_powai_01',
            type: 'MEMBER',
            name: found.name,
            email: found.email || `${found.id}@dna360.in`,
            phone: found.phone,
            member_code: found.member_code,
            role: memberRole,
            designation: 'Member',
            branchId: 'pow',
            branches: [SEEDED_USERS[0].branches[0]],
            status: found.status === 'blacklisted' ? 'inactive' : 'active',
            membershipStatus:
              found.status === 'inactive'
                ? 'EXPIRED'
                : found.status === 'grace_period'
                ? 'GRACE_PERIOD'
                : 'ACTIVE',
            can_view_revenue: false,
            requires_login: true,
            passwordHash: (found as any).passwordHash || SEEDED_DEFAULT_PASSWORD_HASH,
            must_change_password: false,
          }
        }
      } catch (e) {}
    }

    // Step A: Direct password verification for resolved user
    let hasPersistedPassword = false
    if (matchedUser && password) {
      // Load any persisted custom password hash stored in PostgreSQL (survives cold starts)
      let persistedHash: string | null = null
      let persistedMustChange = Boolean(matchedUser.must_change_password)
      if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
        try {
          const credRow = await prisma.coachNote.findUnique({
            where: { id: `auth_pw_${matchedUser.id}` },
          })
          if (credRow?.body) {
            const parsedCred = JSON.parse(credRow.body)
            if (parsedCred?.passwordHash) {
              persistedHash = String(parsedCred.passwordHash)
              hasPersistedPassword = true
              persistedMustChange = Boolean(parsedCred.mustChangePassword)
            }
          }
        } catch {
          // ignore if unavailable
        }
      }

      if (persistedHash) {
        // Strict bcrypt-only check once user has persisted a custom password (zero pattern backdoors)
        const ok = await bcrypt.compare(password, persistedHash)
        if (ok) {
          authenticated = true
          mustChangePassword = persistedMustChange
          matchedUser.passwordHash = persistedHash
        }
      } else {
        // Staff accounts: NEVER accept predictable <FirstName>@123 / Admin@123 / Frontdesk@123 backdoors.
        // Only check bcrypt hash directly.
        const isMemberAccount = matchedUser.type === 'MEMBER'
        if (matchedUser.passwordHash) {
          const ok = await bcrypt.compare(password, matchedUser.passwordHash)
          if (ok) {
            authenticated = true
            // Members still using the shared initial password must set a private strong password immediately
            mustChangePassword = isMemberAccount ? true : Boolean(matchedUser.must_change_password)
          }
        }

        // Initial onboarding pattern allowed ONLY for CSV-imported Member accounts with no custom password yet
        // Forces mandatory password change on first login so <FirstName>@123 stops working permanently after onboarding.
        if (!authenticated && isMemberAccount) {
          const rawTokens = (matchedUser.name || '').trim().split(/\s+/).filter(Boolean)
          const rawFirstToken = rawTokens[0] || 'User'
          const nameParts = rawTokens
            .map((part: string) => part.replace(/[^a-zA-Z0-9]/g, ''))
            .filter(Boolean)
          const rawFirst = nameParts[0] || 'User'
          const candidates = new Set<string>([
            `${rawFirstToken}@123`,
            `${rawFirst.charAt(0).toUpperCase()}${rawFirst.slice(1).toLowerCase()}@123`,
          ])
          if (
            nameParts.length >= 2 &&
            /^(dr|mr|ms|mrs|prof)$/i.test(rawFirst)
          ) {
            const second = nameParts[1]
            candidates.add(`${second.charAt(0).toUpperCase()}${second.slice(1).toLowerCase()}@123`)
          }
          const lowerPass = password.toLowerCase()
          if (Array.from(candidates).some((c) => c.toLowerCase() === lowerPass)) {
            authenticated = true
            mustChangePassword = true
          }
        }
      }
    }

    // Step B (Fallback): Attempt Supabase Auth ONLY if no persisted custom password hash failed in Step A
    const targetEmail = cleanId.includes('@') ? cleanId : matchedUser?.email
    if (!authenticated && !hasPersistedPassword && process.env.NODE_ENV !== 'test' && password && targetEmail && targetEmail.includes('@')) {
      try {
        const { data: sbData, error: sbError } = await supabase.auth.signInWithPassword({
          email: targetEmail,
          password,
        })
        if (!sbError && sbData?.user) {
          const meta = sbData.user.user_metadata || {}
          const userRoleSlug = (meta.role || matchedUser?.role?.slug || 'member').toLowerCase()
          const roleDef =
            SEEDED_ROLE_DEFINITIONS.find((r) => r.slug.toLowerCase() === userRoleSlug) ||
            SEEDED_ROLE_DEFINITIONS.find((r) => r.slug.toUpperCase() === userRoleSlug.toUpperCase()) ||
            matchedUser?.role ||
            SEEDED_ROLE_DEFINITIONS[SEEDED_ROLE_DEFINITIONS.length - 1]

          mustChangePassword = Boolean(meta.must_change_password)

          matchedUser = {
            id: matchedUser?.id || sbData.user.id,
            clubId: 'club_powai_01',
            type: userRoleSlug === 'member' ? 'MEMBER' : (matchedUser?.type || 'STAFF'),
            name: meta.name || matchedUser?.name || sbData.user.email?.split('@')[0] || 'User',
            email: sbData.user.email || targetEmail,
            phone: meta.phone || matchedUser?.phone || '+919999900000',
            member_code: meta.member_code || matchedUser?.member_code,
            role: roleDef,
            designation: meta.roleName || matchedUser?.designation || roleDef.name,
            branchId: 'pow',
            branches: [SEEDED_USERS[0].branches[0]],
            status: matchedUser?.status === 'inactive' ? 'inactive' : 'active',
            can_view_revenue: userRoleSlug === 'owner_admin' || userRoleSlug === 'owner' || Boolean(matchedUser?.can_view_revenue),
            assignedClientIds: matchedUser?.assignedClientIds,
            requires_login: true,
            twoFactorRequired: false,
            must_change_password: mustChangePassword,
          }
          authenticated = true
        }
      } catch (e) {
        // Fallback failed
      }
    }

    // If authentication failed
    if (!authenticated) {
      if (!matchedUser?.passwordHash) {
        await bcrypt.compare(password || '', DUMMY_HASH).catch(() => false)
      }
      const lock = await recordFailedAttempt(cleanId, clientIp)
      const lockoutStatus = await checkLockout(cleanId, clientIp)
      const isLocked = lockout.isLocked || lock.isLocked
      const remainingSec = lockoutStatus.remainingSeconds || lockout.remainingSeconds

      logAuditEvent({
        actor: { id: cleanId, name: 'Anonymous', email: cleanId, role: 'Unknown' },
        action: isLocked ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
        entity: 'Auth',
        entityId: cleanId,
        branchId: 'pow',
        ipAddress: clientIp,
        description: isLocked
          ? `Account/IP locked for identifier ${cleanId} from ${clientIp} after 5 consecutive failed attempts.`
          : `Failed login attempt for identifier ${cleanId} from ${clientIp}.`,
      })
      return genericFailure(isLocked, remainingSec)
    }

    if (!authenticated || !matchedUser) {
      return genericFailure()
    }

    if (matchedUser.status !== 'active') {
      return NextResponse.json({ error: 'Your account is deactivated.' }, { status: 403 })
    }

    // Reset failed login tracker on success for both identifier and IP (§5)
    await clearAttempts(cleanId, clientIp)

    // 2.6 Session Rotation: Revoke any existing session cookie before issuing the new one
    const existingCookie = req.cookies.get(SESSION_COOKIE_NAME)?.value
    if (existingCookie) {
      destroyServerSession(existingCookie)
    }

    // 4. Create Server Session Token with resolved must_change_password state
    const sessionUser = { ...matchedUser, must_change_password: mustChangePassword }
    const token = await createServerSession(sessionUser, 'tenant_powai')
    const redirectUrl = getRoleDefaultRedirect(sessionUser.role.slug, sessionUser)

    logAuditEvent({
      actor: {
        id: sessionUser.id,
        name: sessionUser.name,
        email: sessionUser.email || sessionUser.phone,
        role: sessionUser.role.name,
      },
      action: 'LOGIN',
      entity: 'Auth',
      entityId: sessionUser.id,
      branchId: sessionUser.branchId,
      branchName: sessionUser.branches?.[0]?.name,
      description: `${sessionUser.name} (${sessionUser.role.name}) logged in successfully.${
        mustChangePassword ? ' Mandatory first-login password change required.' : ''
      }`,
    })

    const sanitizedUser = {
      id: sessionUser.id,
      name: sessionUser.name,
      email: sessionUser.email,
      phone: sessionUser.phone,
      type: sessionUser.type,
      role: sessionUser.role,
      designation: sessionUser.designation,
      branchId: sessionUser.branchId,
      branches: sessionUser.branches,
      can_view_revenue: sessionUser.can_view_revenue,
      assignedClientIds: sessionUser.assignedClientIds,
      membershipStatus: sessionUser.membershipStatus,
      member_code: (sessionUser as any).member_code,
      must_change_password: mustChangePassword,
    }

    const response = NextResponse.json({
      success: true,
      user: sanitizedUser,
      must_change_password: mustChangePassword,
      redirectUrl: mustChangePassword ? '/change-password' : redirectUrl,
    })

    // Set secure HttpOnly cookie
    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 12 * 60 * 60, // 12 hours
    })

    return response
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Internal login error' }, { status: 500 })
  }
}
