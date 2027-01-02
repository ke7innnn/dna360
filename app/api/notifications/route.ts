import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import { prisma } from '@/lib/prisma'
import { toLocalDateStr } from '@/lib/dates'

export const dynamic = 'force-dynamic'

/**
 * GET /api/notifications
 * Server-backed live operational notification feed aggregating:
 * - Recent inbound CRM inquiries
 * - Pending member freeze requests
 * - Memberships expiring today
 */
export async function GET(req: NextRequest) {
  try {
    const { session, error } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 })
    }
    if (session.user.type === 'MEMBER') {
      return NextResponse.json({ notifications: [], unreadCount: 0 })
    }
    if (!process.env.DATABASE_URL || process.env.NODE_ENV === 'test') {
      return NextResponse.json({ notifications: [], unreadCount: 0 })
    }

    const todayStr = toLocalDateStr()
    const [inquiryRows, freezeRows, expiringTodayCount] = await Promise.all([
      prisma.coachNote
        .findMany({
          where: { authorId: 'CRM_INQUIRY' },
          orderBy: { createdAt: 'desc' },
          take: 10,
        })
        .catch(() => []),
      prisma.coachNote
        .findMany({
          where: { authorId: 'FREEZE_REQUEST' },
          orderBy: { createdAt: 'desc' },
          take: 10,
        })
        .catch(() => []),
      prisma.membership
        .count({
          where: { status: 'active', expiryDate: todayStr },
        })
        .catch(() => 0),
    ])

    const notifications: Array<{
      id: string
      title: string
      message: string
      type: 'info' | 'warning' | 'success'
      href: string
      createdAt: string
    }> = []

    if (expiringTodayCount > 0) {
      notifications.push({
        id: `exp_today_${todayStr}`,
        title: `${expiringTodayCount} Membership${expiringTodayCount === 1 ? '' : 's'} Expiring Today`,
        message: 'Review renewals due today in Floor Overview or Member Directory.',
        type: 'warning',
        href: '/members?filter=expiring_soon',
        createdAt: new Date().toISOString(),
      })
    }

    for (const row of freezeRows) {
      try {
        const body = JSON.parse(row.body)
        if (String(body?.status || 'pending').toLowerCase() !== 'pending') continue
        notifications.push({
          id: `frz_${row.id}`,
          title: 'Pending Freeze Request',
          message: `${body?.memberName || 'Member'} requested ${body?.days || body?.durationDays || '—'} day hold`,
          type: 'info',
          href: `/members/${row.memberId}`,
          createdAt: row.createdAt.toISOString(),
        })
      } catch {
        // skip malformed
      }
    }

    for (const row of inquiryRows) {
      try {
        const body = JSON.parse(row.body)
        if (body?.stage === 'converted' || body?.stage === 'lost') continue
        notifications.push({
          id: `inq_${row.id}`,
          title: `Lead: ${body?.name || 'New Inquiry'}`,
          message: `${body?.source || 'Website'} · ${body?.goal || body?.interestType || 'Fitness Consultation'}`,
          type: 'success',
          href: '/leads',
          createdAt: row.createdAt.toISOString(),
        })
      } catch {
        // skip malformed
      }
    }

    return NextResponse.json({
      notifications: notifications.slice(0, 20),
      unreadCount: notifications.length,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to load notifications' }, { status: 500 })
  }
}
