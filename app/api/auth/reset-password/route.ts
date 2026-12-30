import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { hit, clearAttempts } from '@/lib/rate-limit'
import {
  validatePasswordComplexity,
  revokeAllSessionsForUser,
} from '@/lib/server-auth'
import { SEEDED_USERS } from '@/lib/auth'
import { getSupabaseAdmin } from '@/lib/supabase'
import { prisma } from '@/lib/prisma'
import { logAuditEvent } from '@/lib/audit'
import {
  resolveAccountByIdentifier,
  verifyAndConsumeOtp,
} from '@/lib/auth-otp'

export const dynamic = 'force-dynamic'

const GENERIC_OTP_ERROR = 'Invalid or expired verification code. Please check the code or request a new one.'

/**
 * POST /api/auth/reset-password
 * Verifies a 6-digit WhatsApp OTP (constant-time, single-use, 10-min expiry),
 * sets a new cost-12 bcrypt password, revokes ALL active sessions across every device,
 * and clears login lockouts.
 */
export async function POST(req: NextRequest) {
  try {
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1'

    const rate = await hit(`reset_pw_ip:${clientIp}`, 10, 15 * 60 * 1000)
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many reset attempts. Please try again in 15 minutes.' },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSec) },
        }
      )
    }

    const body = await req.json().catch(() => ({}))
    const identifier = String(body?.identifier || '').trim()
    const otp = String(body?.otp || '').trim()
    const newPassword = String(body?.newPassword || '')
    const confirmPassword = String(body?.confirmPassword || '')

    if (!identifier || !otp) {
      return NextResponse.json(
        { error: 'Account identifier and 6-digit verification code are required.' },
        { status: 400 }
      )
    }

    if (!/^\d{6}$/.test(otp)) {
      return NextResponse.json(
        { error: GENERIC_OTP_ERROR },
        { status: 400 }
      )
    }

    if (!newPassword || newPassword !== confirmPassword) {
      return NextResponse.json(
        { error: 'New password and confirmation password do not match.' },
        { status: 400 }
      )
    }

    const complexity = validatePasswordComplexity(newPassword)
    if (!complexity.valid) {
      return NextResponse.json({ error: complexity.error }, { status: 400 })
    }

    const account = await resolveAccountByIdentifier(identifier)
    if (!account) {
      return NextResponse.json({ error: GENERIC_OTP_ERROR }, { status: 400 })
    }

    const check = await verifyAndConsumeOtp(account.id, otp)
    if (!check.valid) {
      return NextResponse.json({ error: GENERIC_OTP_ERROR }, { status: 400 })
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12)
    const updatedAtMs = Date.now()
    const updatedAtIso = new Date(updatedAtMs).toISOString()

    // Persist password hash to PostgreSQL so change survives serverless cold starts
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      await prisma.coachNote.upsert({
        where: { id: `auth_pw_${account.id}` },
        create: {
          id: `auth_pw_${account.id}`,
          authorId: 'AUTH_CREDENTIAL',
          memberId: account.id,
          body: JSON.stringify({
            passwordHash: hashedPassword,
            mustChangePassword: false,
            updatedAt: updatedAtIso,
            updatedAtMs,
            resetMethod: 'WHATSAPP_OTP',
          }),
        },
        update: {
          body: JSON.stringify({
            passwordHash: hashedPassword,
            mustChangePassword: false,
            updatedAt: updatedAtIso,
            updatedAtMs,
            resetMethod: 'WHATSAPP_OTP',
          }),
        },
      })
    }

    // Update in-memory staff cache if applicable
    const localUser = SEEDED_USERS.find((u) => u.id === account.id)
    if (localUser) {
      localUser.passwordHash = hashedPassword
      localUser.must_change_password = false
    }

    // Sync Supabase Auth password if configured
    if (process.env.NODE_ENV !== 'test') {
      const supabaseAdmin = getSupabaseAdmin()
      if (supabaseAdmin && account.email) {
        try {
          await supabaseAdmin.auth.admin.updateUserById(account.id, {
            password: newPassword,
            user_metadata: { must_change_password: false },
          })
        } catch {
          // non-fatal if account only lives in Prisma/SEEDED_USERS
        }
      }
    }

    // Immediately revoke every existing session across all devices
    await revokeAllSessionsForUser(account.id, undefined, updatedAtMs)

    // Clear lockouts across all login identifier variants so user can immediately sign in
    await clearAttempts(identifier.toLowerCase(), clientIp)
    if (account.email) await clearAttempts(account.email.toLowerCase(), clientIp)
    if (account.phone) {
      await clearAttempts(account.phone.toLowerCase(), clientIp)
      const last10 = account.phone.replace(/\D/g, '').slice(-10)
      if (last10.length === 10) await clearAttempts(last10, clientIp)
    }
    if (account.code) await clearAttempts(account.code.toLowerCase(), clientIp)

    logAuditEvent({
      actor: {
        id: account.id,
        name: account.name,
        email: account.email || account.phone,
        role: account.roleSlug,
      },
      action: 'PASSWORD_CHANGED',
      entity: 'Auth',
      entityId: account.id,
      branchId: 'pow',
      ipAddress: clientIp,
      description: `Password reset via verified WhatsApp OTP for ${account.name} (${account.code}). All active sessions revoked.`,
    })

    return NextResponse.json({
      success: true,
      message: 'Password updated! All previous sessions have been signed out. You can now sign in.',
    })
  } catch (err: any) {
    console.error('[Reset Password Error]:', err)
    return NextResponse.json(
      { error: 'Unable to reset password right now. Please try again shortly.' },
      { status: 500 }
    )
  }
}
