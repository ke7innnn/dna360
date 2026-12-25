import { NextRequest, NextResponse } from 'next/server'
import { hit } from '@/lib/rate-limit'
import { supabase } from '@/lib/supabase'
import { prisma } from '@/lib/prisma'
import { logAuditEvent } from '@/lib/audit'

export const dynamic = 'force-dynamic'

/**
 * POST /api/auth/forgot-password
 * Rate-limited real password reset request endpoint (zero user enumeration).
 * Triggers Supabase password reset email when applicable and logs a verified
 * reset assistance request in PostgreSQL for the Powai front desk.
 */
export async function POST(req: NextRequest) {
  try {
    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1'

    const rate = await hit(`forgot_pw:${clientIp}`, 5, 15 * 60 * 1000)
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many reset requests. Please try again in 15 minutes.' },
        {
          status: 429,
          headers: { 'Retry-After': String(rate.retryAfterSec) },
        }
      )
    }

    const body = await req.json().catch(() => ({}))
    const identifier = String(body?.identifier || '').trim()
    if (!identifier || identifier.length < 4 || identifier.length > 160) {
      return NextResponse.json(
        { error: 'Please enter a valid registered email address or mobile number.' },
        { status: 400 }
      )
    }

    const isEmail = identifier.includes('@')
    if (isEmail && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      try {
        await supabase.auth.resetPasswordForEmail(identifier.toLowerCase(), {
          redirectTo: `${process.env.NEXT_PUBLIC_APP_URL || 'https://dna360.in'}/change-password`,
        })
      } catch {
        // never leak whether email exists in Supabase Auth
      }
    }

    // Log request for Powai Front Desk assistance (stored in CRM_INQUIRY feed)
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
              name: `Password Reset: ${identifier}`,
              email: isEmail ? identifier.toLowerCase() : null,
              phone: !isEmail ? identifier : null,
              source: 'Forgot Password Portal',
              status: 'new',
              notes: `Requested from IP ${clientIp} at ${new Date().toISOString()}`,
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
      entityId: identifier,
      branchId: 'pow',
      ipAddress: clientIp,
      description: `Password reset request submitted for ${identifier}.`,
    })

    return NextResponse.json({
      success: true,
      message:
        'If an account matches those details, reset instructions have been triggered and logged with the Powai front desk.',
    })
  } catch (err: any) {
    console.error('[Forgot Password Error]:', err)
    return NextResponse.json(
      { error: 'Unable to submit password reset request right now. Please try again shortly.' },
      { status: 500 }
    )
  }
}
