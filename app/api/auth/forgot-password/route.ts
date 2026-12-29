import { NextRequest, NextResponse } from 'next/server'
import { hit } from '@/lib/rate-limit'
import { supabase } from '@/lib/supabase'
import { prisma } from '@/lib/prisma'
import { logAuditEvent } from '@/lib/audit'
import {
  resolveAccountByIdentifier,
  generateAndStoreOtp,
  sendWhatsAppOtp,
} from '@/lib/auth-otp'

export const dynamic = 'force-dynamic'

/**
 * POST /api/auth/forgot-password
 * Zero-enumeration self-service password reset:
 * - Rate-limited by IP (5/15m) and identifier (3/15m)
 * - Generates a 6-digit OTP (hashed, 10-min expiry, 60s cooldown)
 * - Sends via Meta WhatsApp Cloud API to the user's registered personal phone
 * - Logs an assistance ticket for Powai Front Desk if phone is shared/missing
 */
export async function POST(req: NextRequest) {
  try {
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1'

    const ipRate = await hit(`forgot_pw_ip:${clientIp}`, 5, 15 * 60 * 1000)
    if (!ipRate.allowed) {
      return NextResponse.json(
        { error: 'Too many reset requests. Please try again in 15 minutes.' },
        {
          status: 429,
          headers: { 'Retry-After': String(ipRate.retryAfterSec) },
        }
      )
    }

    const body = await req.json().catch(() => ({}))
    const identifier = String(body?.identifier || '').trim()
    if (!identifier || identifier.length < 4 || identifier.length > 160) {
      return NextResponse.json(
        { error: 'Please enter a valid registered phone number, email, Member ID, or Employee Code.' },
        { status: 400 }
      )
    }

    const idKey = identifier.toLowerCase().replace(/\s+/g, ' ')
    const idRate = await hit(`forgot_pw_id:${idKey}`, 3, 15 * 60 * 1000)
    if (!idRate.allowed) {
      return NextResponse.json(
        { error: 'Too many reset requests for this account. Please wait 15 minutes before trying again.' },
        {
          status: 429,
          headers: { 'Retry-After': String(idRate.retryAfterSec) },
        }
      )
    }

    const isEmail = identifier.includes('@')
    let otpSentChannel = 'NONE'

    // Resolve account silently (never reveal whether account exists)
    const account = await resolveAccountByIdentifier(identifier)

    if (account?.canReceiveWhatsAppOtp) {
      const { otp, cooldownRemainingSec } = await generateAndStoreOtp(account)
      if (otp) {
        const dispatch = await sendWhatsAppOtp(account.phone, otp)
        otpSentChannel = dispatch.sent ? dispatch.channel : 'FAILED_FALLBACK_TO_DESK'
      } else if (cooldownRemainingSec) {
        otpSentChannel = 'COOLDOWN_ACTIVE'
      }
    }

    // Trigger Supabase email reset if email matches an external Supabase Auth user (non-blocking)
    if (isEmail && process.env.NODE_ENV !== 'test' && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      try {
        await supabase.auth.resetPasswordForEmail(identifier.toLowerCase(), {
          redirectTo: `${process.env.NEXT_PUBLIC_APP_URL || 'https://dna360.in'}/change-password`,
        })
      } catch {
        // never leak whether email exists
      }
    }

    // Always log a front-desk assist ticket so support can help if WhatsApp isn't reachable
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      const reqId = `inq_pwreset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      await prisma.coachNote
        .create({
          data: {
            id: reqId,
            authorId: 'CRM_INQUIRY',
            memberId: 'SYSTEM_CLUB',
            body: JSON.stringify({
              id: reqId,
              type: 'PASSWORD_RESET_REQUEST',
              name: `Password Reset: ${account ? `${account.name} (${account.code})` : identifier}`,
              email: isEmail ? identifier.toLowerCase() : account?.email || null,
              phone: !isEmail ? identifier : account?.phone || null,
              source: 'Forgot Password Portal',
              status: 'new',
              notes: `Channel: ${otpSentChannel} · Requested from IP ${clientIp} at ${new Date().toISOString()}`,
              createdAt: new Date().toISOString(),
            }),
          },
        })
        .catch(() => {})
    }

    logAuditEvent({
      actor: { id: 'anonymous', name: identifier, email: isEmail ? identifier : undefined, role: 'Public' },
      action: 'UPDATE',
      entity: 'PasswordResetRequest',
      entityId: account?.id || identifier,
      branchId: 'pow',
      ipAddress: clientIp,
      description: `Password reset requested for ${identifier} (channel: ${otpSentChannel}).`,
    })

    return NextResponse.json({
      success: true,
      otpDispatched: true,
      message:
        'If an account matches those details, a 6-digit verification code has been sent to the registered WhatsApp number and logged with the Powai front desk.',
    })
  } catch (err: any) {
    console.error('[Forgot Password Error]:', err)
    return NextResponse.json(
      { error: 'Unable to submit password reset request right now. Please try again shortly.' },
      { status: 500 }
    )
  }
}
