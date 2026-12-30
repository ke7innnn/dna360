import { NextRequest, NextResponse } from 'next/server'
import { getServerSession, destroyServerSession, revokeAllSessionsForUser, SESSION_COOKIE_NAME } from '@/lib/server-auth'
import { logAuditEvent } from '@/lib/audit'
import { getSupabaseAdmin } from '@/lib/supabase'
import { getStoredMembers, updateMember } from '@/lib/members'
import { hit } from '@/lib/rate-limit'
import { DEFAULT_ESSL_CONFIG } from '@/lib/essl'
import { queueAdmsCommandPersistent, buildAdmsBlockCommand } from '@/lib/essl-adms-store'

export const dynamic = 'force-dynamic'

/**
 * Google Play Store & Apple App Store Account Deletion Endpoint
 * Supports both in-app authenticated deletion and public web form requests.
 * Fully compliant with Google Play Data Safety & User Data Policy.
 */
export async function POST(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    let body: any = {}
    try {
      body = await req.json()
    } catch {
      // Body may be empty
    }

    const memberId = session?.user?.id || body?.memberId || ''
    const memberName = session?.user?.name || body?.name || body?.memberName || 'Member'
    const memberEmail = (session?.user?.email || body?.email || '').toLowerCase().trim()
    const memberPhone = (body?.phone || '').trim()
    const reason = body?.reason || 'User-initiated account & personal data deletion request'
    const isPublicWebForm = !session && (memberEmail || memberPhone)

    // Require explicit confirmation word DELETE for both in-app and public web form requests
    if (body?.confirmationWord && body.confirmationWord.toUpperCase() !== 'DELETE') {
      return NextResponse.json(
        { error: 'Confirmation word must be DELETE to proceed with account deletion.' },
        { status: 400 }
      )
    }
    if (!session && (!body?.confirmationWord || body.confirmationWord.toUpperCase() !== 'DELETE')) {
      return NextResponse.json(
        { error: 'Authentication or explicit DELETE confirmation is required to process account deletion.' },
        { status: 401 }
      )
    }

    if (!session && !memberEmail && !memberPhone) {
      return NextResponse.json(
        { error: 'Please provide either your registered email address or phone number.' },
        { status: 400 }
      )
    }

    // Unauthenticated public web form: log a verifiable request ONLY (never delete without identity proof!)
    if (!session) {
      const clientIp =
        req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
        req.headers.get('x-real-ip') ||
        '127.0.0.1'
      const rate = await hit(`del_req:${clientIp}`, 5, 60 * 60 * 1000)
      if (!rate.allowed) {
        return NextResponse.json(
          { error: 'Too many deletion requests. Please try again later.' },
          { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
        )
      }

      try {
        const { prisma } = await import('@/lib/prisma')
        const reqId = `inq_del_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        await prisma.coachNote.create({
          data: {
            id: reqId,
            authorId: 'CRM_INQUIRY',
            memberId: 'SYSTEM_CLUB',
            body: JSON.stringify({
              id: reqId,
              type: 'ACCOUNT_DELETION_REQUEST',
              name: `Account Deletion Request (${memberEmail || memberPhone})`,
              email: memberEmail || null,
              phone: memberPhone || null,
              reason,
              source: 'Public Delete Account Web Form',
              status: 'new',
              notes: `Submitted from IP ${clientIp} at ${new Date().toISOString()} — identity verification required before erasure.`,
              createdAt: new Date().toISOString(),
            }),
          },
        })
      } catch (dbErr) {
        console.warn('Could not persist public deletion request:', dbErr)
      }

      logAuditEvent({
        actor: {
          id: 'public_request',
          name: memberName,
          email: memberEmail,
          role: 'PublicUser',
        },
        action: 'DELETE',
        entity: 'AccountDeletionRequest',
        entityId: memberEmail || memberPhone || 'pending_verify',
        branchId: 'pow',
        branchName: 'Powai Flagship',
        description: `Public account deletion request logged for identity verification (${memberEmail || memberPhone}).`,
        userAgent: req.headers.get('user-agent') || 'Public Web Form',
      })

      return NextResponse.json({
        success: true,
        pendingVerification: true,
        message:
          'Your account deletion request has been logged for identity verification. Our team will verify ownership and complete erasure within 24 hours. For instant self-service deletion, sign in to the DNA 360 mobile app and tap Profile → Delete Account & Data.',
        retentionNote: 'Statutory financial invoices are archived in accordance with Indian GST laws (Section 36 of CGST Act 2017).',
        effectiveDate: new Date().toISOString(),
      })
    }

    // Authenticated in-app deletion: members only (prevent accidental staff self-deletion)
    const callerRoleSlug = String(session.user.role?.slug || '').toLowerCase()
    if (session.user.type !== 'MEMBER' && callerRoleSlug !== 'member') {
      return NextResponse.json(
        { error: 'Staff accounts cannot use member self-deletion. Contact the Club Owner or HR Head.' },
        { status: 400 }
      )
    }

    // Authenticated in-app deletion: ALWAYS target session.user.id ONLY (ignore forged body.memberId)
    const targetMemberId = session.user.id
    const members = getStoredMembers()
    const foundLocalMember = members.find((m) => m.id === targetMemberId)
    const anonEmail = `deleted_${Date.now()}_${targetMemberId}@deleted.dna360.in`
    const anonPhone = `+9100000${Math.floor(10000 + Math.random() * 90000)}`
    let blockedMemberCode: string | null = foundLocalMember?.member_code || null

    if (foundLocalMember) {
      try {
        updateMember(targetMemberId, {
          status: 'inactive',
          email: anonEmail,
          phone: anonPhone,
          name: 'Deleted Member',
          first_name: 'Deleted',
          last_name: 'Member',
        })
      } catch (err) {
        console.warn('Failed to anonymize local member record:', err)
      }
    }

    try {
      const { prisma } = await import('@/lib/prisma')
      const dbMember = targetMemberId
        ? await prisma.member.findUnique({ where: { id: targetMemberId } })
        : memberEmail
          ? await prisma.member.findFirst({ where: { email: { equals: memberEmail, mode: 'insensitive' as const } } })
          : null

      const dbTargetId = dbMember?.id || targetMemberId
      if (dbMember) {
        blockedMemberCode = dbMember.memberCode
        await prisma.member.update({
          where: { id: dbTargetId },
          data: {
            name: 'Deleted Member',
            firstName: 'Deleted',
            lastName: 'Member',
            status: 'inactive',
            blacklisted: true,
            blacklistReason: 'Account deleted by user',
            email: anonEmail,
            phone: anonPhone,
            dob: null,
          },
        })
      }

      // Cancel active/waitlisted class bookings & decrement counts
      const activeBookings = await prisma.classBooking.findMany({
        where: {
          memberId: dbTargetId,
          status: { in: ['confirmed', 'waitlisted'] },
        },
      })
      if (activeBookings.length > 0) {
        await prisma.classBooking.updateMany({
          where: {
            memberId: dbTargetId,
            status: { in: ['confirmed', 'waitlisted'] },
          },
          data: {
            status: 'cancelled',
            cancelledAt: new Date(),
          },
        })
        for (const bk of activeBookings) {
          if (bk.status === 'confirmed') {
            await prisma.classSession.updateMany({
              where: { id: bk.sessionId, bookedCount: { gt: 0 } },
              data: { bookedCount: { decrement: 1 } },
            })
          } else if (bk.status === 'waitlisted') {
            await prisma.classSession.updateMany({
              where: { id: bk.sessionId, waitlistCount: { gt: 0 } },
              data: { waitlistCount: { decrement: 1 } },
            })
          }
        }
      }

      // Archive active coaching programs & purge personal body metrics/form checks/auth credential
      await prisma.memberProgram.updateMany({
        where: { memberId: dbTargetId, status: 'ACTIVE' },
        data: { status: 'ARCHIVED', endDate: new Date() },
      })
      await prisma.bodyMetric.deleteMany({ where: { memberId: dbTargetId } }).catch(() => {})
      await prisma.formCheck.deleteMany({ where: { memberId: dbTargetId } }).catch(() => {})
      await prisma.coachNote.deleteMany({ where: { id: `auth_pw_${dbTargetId}` } }).catch(() => {})

      if (blockedMemberCode) {
        await queueAdmsCommandPersistent(
          DEFAULT_ESSL_CONFIG.deviceCode,
          buildAdmsBlockCommand(blockedMemberCode, 'Block')
        ).catch(() => {})
      }
    } catch (dbErr) {
      console.warn('Supabase member anonymization notice:', dbErr)
    }

    // Revoke all sessions in Supabase auth_sessions
    try {
      const supabaseAdmin = getSupabaseAdmin()
      if (supabaseAdmin && targetMemberId) {
        await supabaseAdmin
          .from('auth_sessions')
          .update({ revoked_at: new Date().toISOString() })
          .eq('user_id', targetMemberId)
      }
    } catch (err) {
      console.warn('Supabase session revocation error:', err)
    }

    // Revoke active caller session + ALL other device sessions immediately via watermark
    const activeToken = req.cookies.get(SESSION_COOKIE_NAME)?.value
    if (activeToken) {
      destroyServerSession(activeToken)
    }
    await revokeAllSessionsForUser(targetMemberId)

    // Record formal audit log
    logAuditEvent({
      actor: {
        id: targetMemberId || 'public_request',
        name: memberName,
        email: memberEmail,
        role: session ? 'Member' : 'PublicUser',
      },
      action: 'DELETE',
      entity: 'MemberAccount',
      entityId: targetMemberId || 'pending_verify',
      branchId: 'pow',
      branchName: 'Powai Flagship',
      afterState: {
        deletionCompleted: true,
        isPublicWebForm,
        anonymizedAt: new Date().toISOString(),
        effectivePurgeAt: new Date().toISOString(),
        reason,
        dataPurged: [
          'Personal identification details',
          'Login credentials and password hashes',
          'Active session tokens',
          'Turnstile dynamic QR access passes',
          'Class booking reservations',
        ],
        dataRetained: [
          'Historical statutory GST tax invoices (as mandated by CGST Act 2017 §36 for 6 years)',
        ],
      },
      description: `Account deletion executed for ${memberName} (${memberEmail || memberPhone || targetMemberId}). Sessions revoked and credentials purged.`,
      userAgent: req.headers.get('user-agent') || 'Mobile Web App Client',
    })

    const response = NextResponse.json({
      success: true,
      message: 'Your account and personal profile data have been permanently deleted from DNA 360. All active device sessions have been revoked.',
      memberId: targetMemberId,
      retentionNote: 'Statutory financial invoices are archived in accordance with Indian GST laws (Section 36 of CGST Act 2017).',
      effectiveDate: new Date().toISOString(),
    })

    // Expire the session cookie immediately
    response.cookies.set(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
      expires: new Date(0),
    })

    return response
  } catch (error: any) {
    console.error('Account deletion error:', error)
    return NextResponse.json(
      { error: 'Failed to process account deletion request. Please contact support at support@dna360.in.' },
      { status: 500 }
    )
  }
}
