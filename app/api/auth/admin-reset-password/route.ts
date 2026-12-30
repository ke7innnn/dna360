import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { getServerSession, revokeAllSessionsForUser } from '@/lib/server-auth'
import { SEEDED_USERS, requireCapability } from '@/lib/auth'
import { getStoredMembers } from '@/lib/members'
import { prisma } from '@/lib/prisma'
import { clearAttempts } from '@/lib/rate-limit'
import { logAuditEvent } from '@/lib/audit'
import { generateSecureTempPassword } from '@/lib/auth-otp'

export const dynamic = 'force-dynamic'

const MEMBER_RESET_ROLES = new Set([
  'owner',
  'owner_admin',
  'front_desk',
  'sales_head',
  'sales_consultant',
  'fitness_consultant',
  'supervisor',
  'manager',
])

/**
 * POST /api/auth/admin-reset-password
 * Role-hierarchical one-click temporary password reset:
 * - Owner / owner_admin: can reset any non-self login staff or any member
 * - HR Head: can reset any non-owner login staff
 * - Front Desk / Sales / Supervisor / Manager: can reset MEMBERS ONLY (never staff/admins)
 * Always generates a unique 14-char password, enforces must_change_password: true,
 * and revokes ALL active sessions for the target across every device.
 */
export async function POST(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const caller = session.user
    const callerRole = (caller.role?.slug || '').toLowerCase()
    const isMemberCaller = caller.type === 'MEMBER' || callerRole === 'member'
    if (isMemberCaller || callerRole === 'trainer' || callerRole === 'general_trainer' || callerRole === 'masseur') {
      return NextResponse.json(
        { error: 'Forbidden: You do not have permission to reset user passwords.' },
        { status: 403 }
      )
    }

    const body = await req.json().catch(() => ({}))
    const targetUserId = String(body?.targetUserId || '').trim()
    const targetType = String(body?.targetType || '').toUpperCase() as 'STAFF' | 'MEMBER'

    if (!targetUserId || (targetType !== 'STAFF' && targetType !== 'MEMBER')) {
      return NextResponse.json(
        { error: 'targetUserId and targetType ("STAFF" | "MEMBER") are required.' },
        { status: 400 }
      )
    }

    if (targetUserId === caller.id) {
      return NextResponse.json(
        { error: 'Use Change Password in your profile to update your own password.' },
        { status: 400 }
      )
    }

    const isOwner = callerRole === 'owner' || callerRole === 'owner_admin'
    const isHrHead = callerRole === 'hr_head'

    let target: {
      id: string
      name: string
      code: string
      email: string | null
      phone: string
      roleSlug: string
    } | null = null

    if (targetType === 'STAFF') {
      if (!isOwner && !isHrHead) {
        return NextResponse.json(
          { error: 'Forbidden: Only Owner or HR Head can reset staff passwords.' },
          { status: 403 }
        )
      }

      const staffUser = SEEDED_USERS.find((u) => u.id === targetUserId)
      if (!staffUser) {
        return NextResponse.json({ error: 'Staff member not found.' }, { status: 404 })
      }
      if (staffUser.requires_login === false || staffUser.status !== 'active') {
        return NextResponse.json(
          { error: 'This employee is biometric-only or inactive and cannot log into the app.' },
          { status: 400 }
        )
      }

      const targetRole = (staffUser.role?.slug || '').toLowerCase()
      if (isHrHead && !isOwner && (targetRole === 'owner' || targetRole === 'owner_admin')) {
        return NextResponse.json(
          { error: 'Forbidden: HR Head cannot reset an Owner account password.' },
          { status: 403 }
        )
      }

      target = {
        id: staffUser.id,
        name: staffUser.name,
        code: staffUser.employeeCode || staffUser.id,
        email: staffUser.email || null,
        phone: staffUser.phone || '',
        roleSlug: targetRole,
      }
    } else {
      const canResetMember =
        isOwner ||
        MEMBER_RESET_ROLES.has(callerRole) ||
        requireCapability(caller, 'members.edit')
      if (!canResetMember) {
        return NextResponse.json(
          { error: 'Forbidden: Insufficient permissions to reset member passwords.' },
          { status: 403 }
        )
      }

      let foundMember: any = null
      if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
        try {
          const dbMember = await prisma.member.findUnique({ where: { id: targetUserId } })
          if (dbMember) {
            foundMember = {
              id: dbMember.id,
              name: dbMember.name,
              code: dbMember.memberCode,
              email: dbMember.email || null,
              phone: dbMember.phone || '',
            }
          }
        } catch {
          // fallback below
        }
      }

      if (!foundMember) {
        const localMember = getStoredMembers().find((m) => m.id === targetUserId)
        if (localMember) {
          foundMember = {
            id: localMember.id,
            name: localMember.name,
            code: localMember.member_code,
            email: localMember.email || null,
            phone: localMember.phone || '',
          }
        }
      }

      if (!foundMember) {
        return NextResponse.json({ error: 'Member not found.' }, { status: 404 })
      }

      target = { ...foundMember, roleSlug: 'member' }
    }

    if (!target) {
      return NextResponse.json({ error: 'Target account not found.' }, { status: 404 })
    }

    const tempPassword = generateSecureTempPassword()
    const hashedPassword = await bcrypt.hash(tempPassword, 12)
    const updatedAtMs = Date.now()
    const updatedAtIso = new Date(updatedAtMs).toISOString()

    // Persist to PostgreSQL so change survives serverless cold starts
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      await prisma.coachNote.upsert({
        where: { id: `auth_pw_${target.id}` },
        create: {
          id: `auth_pw_${target.id}`,
          authorId: 'AUTH_CREDENTIAL',
          memberId: target.id,
          body: JSON.stringify({
            passwordHash: hashedPassword,
            mustChangePassword: true,
            updatedAt: updatedAtIso,
            updatedAtMs,
            resetBy: caller.id,
            resetByName: caller.name,
          }),
        },
        update: {
          body: JSON.stringify({
            passwordHash: hashedPassword,
            mustChangePassword: true,
            updatedAt: updatedAtIso,
            updatedAtMs,
            resetBy: caller.id,
            resetByName: caller.name,
          }),
        },
      })
    }

    // Update in-memory staff cache if applicable
    if (targetType === 'STAFF') {
      const localStaff = SEEDED_USERS.find((u) => u.id === target!.id)
      if (localStaff) {
        localStaff.passwordHash = hashedPassword
        localStaff.must_change_password = true
      }
    }

    // Immediately revoke every active session for the target user
    await revokeAllSessionsForUser(target.id, undefined, updatedAtMs)

    // Clear lockouts across all login identifier variants so user can log in immediately
    if (target.email) await clearAttempts(target.email.toLowerCase())
    if (target.phone) {
      await clearAttempts(target.phone.toLowerCase())
      const last10 = target.phone.replace(/\D/g, '').slice(-10)
      if (last10.length === 10) await clearAttempts(last10)
    }
    if (target.code) await clearAttempts(target.code.toLowerCase())
    if (target.name) await clearAttempts(target.name.toLowerCase().replace(/\s+/g, ' ').trim())

    logAuditEvent({
      actor: {
        id: caller.id,
        name: caller.name,
        email: caller.email || caller.phone,
        role: caller.role.name,
      },
      action: 'PASSWORD_CHANGED',
      entity: targetType === 'STAFF' ? 'StaffAuth' : 'MemberAuth',
      entityId: target.id,
      branchId: caller.branchId || 'pow',
      description: `${caller.name} (${caller.role.name}) issued a one-time password reset for ${target.name} (${target.code}). Mandatory change enforced & all sessions revoked.`,
    })

    return NextResponse.json({
      success: true,
      targetId: target.id,
      targetName: target.name,
      targetCode: target.code,
      targetEmail: target.email,
      targetPhone: target.phone,
      tempPassword,
      mustChangePassword: true,
    })
  } catch (err: any) {
    console.error('[Admin Reset Password Error]:', err)
    return NextResponse.json(
      { error: err?.message || 'Unable to reset user password right now.' },
      { status: 500 }
    )
  }
}
