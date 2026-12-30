import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import {
  getServerSession,
  createServerSession,
  destroyServerSession,
  revokeAllSessionsForUser,
  validatePasswordComplexity,
  SESSION_COOKIE_NAME,
} from '@/lib/server-auth'
import { SEEDED_USERS, getRoleDefaultRedirect } from '@/lib/auth'
import { logAuditEvent } from '@/lib/audit'
import { getSupabaseAdmin } from '@/lib/supabase'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  try {
    const { session, error: sessionErr } = await getServerSession(req)
    if (!session || !session.user) {
      return NextResponse.json(
        { error: sessionErr || 'Unauthorized: Active session required to change password.' },
        { status: 401 }
      )
    }

    const body = await req.json()
    const { currentPassword, newPassword, confirmPassword } = body

    if (!newPassword || !confirmPassword) {
      return NextResponse.json(
        { error: 'Both new password and confirm password are required.' },
        { status: 400 }
      )
    }

    if (newPassword !== confirmPassword) {
      return NextResponse.json(
        { error: 'New password and confirmation password do not match.' },
        { status: 400 }
      )
    }

    // Enforce password complexity rules (§1, §3)
    const complexity = validatePasswordComplexity(newPassword)
    if (!complexity.valid) {
      return NextResponse.json({ error: complexity.error }, { status: 400 })
    }

    const user = session.user

    // Load any persisted custom password hash from PostgreSQL
    let effectiveHash = user.passwordHash || ''
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      try {
        const credRow = await prisma.coachNote.findUnique({
          where: { id: `auth_pw_${user.id}` },
        })
        if (credRow?.body) {
          const parsed = JSON.parse(credRow.body)
          if (parsed?.passwordHash) {
            effectiveHash = String(parsed.passwordHash)
          }
        }
      } catch {
        // ignore lookup issue
      }
    }

    // Require currentPassword when user is NOT in mandatory first-login reset flow
    if (!user.must_change_password && !currentPassword) {
      return NextResponse.json(
        { error: 'Current password is required.' },
        { status: 400 }
      )
    }

    // Verify current password if provided and user has a recorded hash; fail closed for Supabase-only voluntary changes
    if (effectiveHash && currentPassword) {
      const isCurrentValid = effectiveHash.startsWith('$2')
        ? await bcrypt.compare(currentPassword, effectiveHash)
        : currentPassword === effectiveHash

      if (!isCurrentValid) {
        return NextResponse.json({ error: 'Current password is incorrect.' }, { status: 400 })
      }
    } else if (!user.must_change_password && !effectiveHash && process.env.NODE_ENV !== 'test') {
      if (!user.email) {
        return NextResponse.json({ error: 'Unable to verify current password.' }, { status: 400 })
      }
      const { supabase } = await import('@/lib/supabase')
      const { error: sbErr } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      })
      if (sbErr) {
        return NextResponse.json({ error: 'Current password is incorrect.' }, { status: 400 })
      }
    }

    // Reject reuse of current password (§3.2)
    if (effectiveHash) {
      const isReused = effectiveHash.startsWith('$2')
        ? await bcrypt.compare(newPassword, effectiveHash)
        : newPassword === effectiveHash

      if (isReused) {
        return NextResponse.json(
          { error: 'New password cannot be the same as your current password.' },
          { status: 400 }
        )
      }
    }

    // Hash password with cost factor 12 before storing (§3.2)
    const hashedPassword = await bcrypt.hash(newPassword, 12)
    const updatedAtMs = Date.now()
    const updatedAtIso = new Date(updatedAtMs).toISOString()

    // 0. Persist password hash to PostgreSQL so changes survive Vercel cold starts for staff & members
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      await prisma.coachNote.upsert({
        where: { id: `auth_pw_${user.id}` },
        create: {
          id: `auth_pw_${user.id}`,
          authorId: 'AUTH_CREDENTIAL',
          memberId: user.id,
          body: JSON.stringify({
            passwordHash: hashedPassword,
            mustChangePassword: false,
            updatedAt: updatedAtIso,
            updatedAtMs,
          }),
        },
        update: {
          body: JSON.stringify({
            passwordHash: hashedPassword,
            mustChangePassword: false,
            updatedAt: updatedAtIso,
            updatedAtMs,
          }),
        },
      })
    }

    // 1. Update in Supabase Auth if admin client is available
    const supabaseAdmin = getSupabaseAdmin()
    if (supabaseAdmin && user.email) {
      try {
        await supabaseAdmin.auth.admin.updateUserById(user.id, {
          password: newPassword,
          user_metadata: {
            must_change_password: false,
          },
        })
      } catch (err: any) {
        console.warn('Supabase password update notice:', err.message)
      }
    }

    // 2. Update user in local seeded / in-memory store
    const localUser = SEEDED_USERS.find((u) => u.id === user.id)
    if (localUser) {
      localUser.passwordHash = hashedPassword
      localUser.must_change_password = false
    }

    // 3. Clear flag and update hash on user session object
    user.must_change_password = false
    user.passwordHash = hashedPassword

    // 4. Session rotation: Revoke ALL active sessions for this user across every device,
    // then issue one clean session token for the current device.
    const oldToken = req.cookies.get(SESSION_COOKIE_NAME)?.value
    if (oldToken) {
      destroyServerSession(oldToken)
    }
    await revokeAllSessionsForUser(user.id, undefined, updatedAtMs)
    const newToken = await createServerSession(user, session.tenantId)
    const redirectUrl = getRoleDefaultRedirect(user.role.slug, user)

    // 5. Audit Log
    logAuditEvent({
      actor: { id: user.id, name: user.name, email: user.email || user.phone, role: user.role.name },
      action: 'PASSWORD_CHANGED',
      entity: 'Auth',
      entityId: user.id,
      branchId: user.branchId,
      description: `User ${user.name} (${user.role.name}) successfully updated their password and cleared must_change_password flag.`,
    })

    const response = NextResponse.json({
      success: true,
      message: 'Password updated successfully.',
      redirectUrl,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        must_change_password: false,
      },
    })

    // Set updated cookie
    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: newToken,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 12 * 60 * 60,
    })

    return response
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update password' }, { status: 500 })
  }
}
