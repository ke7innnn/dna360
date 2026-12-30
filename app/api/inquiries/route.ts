import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import { hit } from '@/lib/rate-limit'
import { localDateOffset } from '@/lib/dates'

const CRM_STAFF_ROLES = new Set([
  'OWNER',
  'OWNER_ADMIN',
  'FRONT_DESK',
  'SALES_HEAD',
  'SALES_CONSULTANT',
  'FITNESS_CONSULTANT',
  'MARKETING_HEAD',
  'SUPERVISOR',
  'MANAGER',
])

function isCrmStaff(user: any): boolean {
  if (!user) return false
  const roleSlug = String(user.role?.slug || '').toUpperCase()
  if (user.type === 'MEMBER' || roleSlug === 'MEMBER') return false
  return CRM_STAFF_ROLES.has(roleSlug)
}

export async function GET(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isCrmStaff(session.user)) {
      return NextResponse.json({ error: 'Forbidden: CRM staff access required.' }, { status: 403 })
    }

    const { prisma } = await import('@/lib/prisma')
    const rows = await prisma.coachNote.findMany({
      where: { authorId: 'CRM_INQUIRY' },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })

    const inquiries = rows
      .map((r) => {
        try {
          const parsed = JSON.parse(r.body)
          if (parsed?._deleted) return null
          return {
            id: parsed.id || r.id,
            ...parsed,
            createdAt: parsed.createdAt || r.createdAt.toISOString(),
          }
        } catch {
          return null
        }
      })
      .filter(Boolean)

    return NextResponse.json({ inquiries })
  } catch (err: any) {
    return NextResponse.json({ inquiries: [], warning: err.message })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const name = (body.name || body.prospectName || '').trim()
    const phone = (body.phone || '').trim()

    if (!name || !phone) {
      return NextResponse.json(
        { error: 'Name and phone number are required.' },
        { status: 400 }
      )
    }

    const { session: callerSession } = await getServerSession(req).catch(() => ({ session: null }))
    const callerIsCrmStaff = isCrmStaff(callerSession?.user)

    if (!callerIsCrmStaff) {
      const clientIp =
        req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
        req.headers.get('x-real-ip') ||
        '127.0.0.1'
      const rate = await hit(`inquiries_ip:${clientIp}`, 10, 15 * 60 * 1000)
      if (!rate.allowed) {
        return NextResponse.json(
          { error: 'Too many inquiries submitted. Please try again shortly.' },
          { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
        )
      }
    }

    let inquiryId = `lead_supa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    if (
      callerIsCrmStaff &&
      typeof body.id === 'string' &&
      (body.id.startsWith('lead_') || body.id.startsWith('crm_'))
    ) {
      try {
        const { prisma } = await import('@/lib/prisma')
        const existing = await prisma.coachNote.findUnique({ where: { id: body.id } }).catch(() => null)
        if (!existing || existing.authorId === 'CRM_INQUIRY') {
          inquiryId = body.id
        }
      } catch {
        inquiryId = body.id
      }
    }
    const nowIso = new Date().toISOString()
    const tomorrowDate = localDateOffset(1)

    const inquiryRecord = {
      id: inquiryId,
      name,
      phone,
      email: body.email || '',
      type: body.type || 'Website',
      source: body.source || 'Website',
      stage: body.stage || 'new',
      status: body.status || body.stage || 'new',
      goal: body.goal || body.interestType || body.interest || 'General Fitness',
      interestType: body.interestType || body.goal || body.interest || 'Annual Membership',
      expectedDealValueMinor: Number(body.expectedDealValueMinor || body.potentialValueMinor || 4350000),
      assignedRepId: body.assignedRepId || body.assignedTo || 'usr_fc_01',
      assignedRepName: body.assignedRepName || body.assignedToName || 'Front Desk',
      assignedTo: body.assignedRepId || body.assignedTo || 'usr_fc_01',
      assignedToName: body.assignedRepName || body.assignedToName || 'Front Desk',
      branchId: body.branchId || 'pow',
      branchName: body.branchName || 'Powai',
      notes: body.notes || (body.program ? `Interested in ${body.program}` : 'Submitted inquiry via portal'),
      nextFollowUpDate: body.nextFollowUpDate || tomorrowDate,
      activityLog: Array.isArray(body.activityLog)
        ? body.activityLog
        : [
            {
              id: `act_${Date.now()}`,
              timestamp: nowIso,
              type: 'note',
              text: body.notes || 'Initial inquiry recorded in Supabase CRM',
              actor: body.assignedRepName || body.assignedToName || 'System',
            },
          ],
      followUpHistory: Array.isArray(body.followUpHistory)
        ? body.followUpHistory
        : [
            {
              id: `fup_${Date.now()}`,
              date: nowIso,
              note: body.notes || 'Initial inquiry recorded in Supabase CRM',
              loggedBy: body.assignedRepName || body.assignedToName || 'System',
            },
          ],
      createdAt: body.createdAt || nowIso,
      updatedAt: nowIso,
    }

    try {
      const { prisma } = await import('@/lib/prisma')
      await prisma.coachNote.upsert({
        where: { id: inquiryId },
        update: {
          body: JSON.stringify(inquiryRecord),
        },
        create: {
          id: inquiryId,
          authorId: 'CRM_INQUIRY',
          memberId: body.memberId || phone,
          body: JSON.stringify(inquiryRecord),
        },
      })
    } catch (dbErr) {
      console.warn('POST /api/inquiries DB fallback:', dbErr)
    }

    return NextResponse.json(
      {
        success: true,
        message: 'Inquiry captured successfully.',
        inquiry: inquiryRecord,
      },
      { status: 201 }
    )
  } catch (error) {
    return NextResponse.json(
      { error: 'Invalid request payload.' },
      { status: 400 }
    )
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isCrmStaff(session.user)) {
      return NextResponse.json({ error: 'Forbidden: CRM staff access required.' }, { status: 403 })
    }

    const body = await req.json()
    const id = body.id || body.leadId
    if (!id) {
      return NextResponse.json({ error: 'id required' }, { status: 400 })
    }

    const { prisma } = await import('@/lib/prisma')
    const existing = await prisma.coachNote.findUnique({ where: { id } }).catch(() => null)
    if (existing && existing.authorId !== 'CRM_INQUIRY') {
      return NextResponse.json({ error: 'Forbidden: Cannot modify non-CRM record.' }, { status: 403 })
    }
    let merged: any = { id, ...body, updatedAt: new Date().toISOString() }
    if (existing) {
      try {
        const prev = JSON.parse(existing.body)
        merged = { ...prev, ...body, id, updatedAt: new Date().toISOString() }
      } catch {
        // ignore parse error
      }
      await prisma.coachNote.update({
        where: { id },
        data: { body: JSON.stringify(merged) },
      })
    } else if (body.name && body.phone && (String(id).startsWith('lead_') || String(id).startsWith('crm_'))) {
      await prisma.coachNote.create({
        data: {
          id,
          authorId: 'CRM_INQUIRY',
          memberId: body.phone,
          body: JSON.stringify(merged),
        },
      }).catch(() => null)
    }

    return NextResponse.json({ success: true, inquiry: merged })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update inquiry' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isCrmStaff(session.user)) {
      return NextResponse.json({ error: 'Forbidden: CRM staff access required.' }, { status: 403 })
    }

    const url = new URL(req.url)
    let id = url.searchParams.get('id')
    if (!id) {
      const body = await req.json().catch(() => ({}))
      id = body.id || body.leadId
    }
    if (!id) {
      return NextResponse.json({ error: 'id required' }, { status: 400 })
    }

    const { prisma } = await import('@/lib/prisma')
    const existing = await prisma.coachNote.findUnique({ where: { id } }).catch(() => null)
    if (existing && existing.authorId !== 'CRM_INQUIRY') {
      return NextResponse.json({ error: 'Forbidden: Cannot delete non-CRM record.' }, { status: 403 })
    }
    if (existing) {
      await prisma.coachNote.delete({ where: { id } }).catch(async () => {
        let prev: Record<string, any> = { id }
        try {
          prev = JSON.parse(existing.body)
        } catch {
          // ignore
        }
        await prisma.coachNote.update({
          where: { id },
          data: { body: JSON.stringify({ ...prev, id, _deleted: true, deletedAt: new Date().toISOString() }) },
        }).catch(() => null)
      })
    }

    return NextResponse.json({ success: true, id })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete inquiry' }, { status: 500 })
  }
}
