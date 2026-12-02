import { NextRequest, NextResponse } from 'next/server'
import { validateTrainingSession, canAccessMemberTraining } from '@/lib/training/auth-guard'
import { shiftPlanSchedule } from '@/lib/training/revisions-service'
import { prisma } from '@/lib/prisma'

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await validateTrainingSession(req)
    if (!auth.ok) return auth.response!

    const body = await req.json()
    const daysForward = Math.max(1, Math.min(90, parseInt(body.days || '7', 10) || 7))

    // Verify ownership in Postgres first before mutating
    const existing = await prisma.memberProgram.findUnique({
      where: { id: params.id },
    }).catch(() => null)

    if (existing) {
      const access = canAccessMemberTraining(auth.user!, existing.memberId)
      if (!access.allowed) {
        return NextResponse.json({ error: access.reason || 'Forbidden' }, { status: 403 })
      }
      const shiftedStart = new Date(existing.startDate.getTime() + daysForward * 86400000)
      const shiftedEnd = existing.endDate
        ? new Date(existing.endDate.getTime() + daysForward * 86400000)
        : null
      await prisma.memberProgram.update({
        where: { id: existing.id },
        data: {
          startDate: shiftedStart,
          endDate: shiftedEnd,
        },
      })
    }

    let result: any = { shiftedCount: 0 }
    try {
      result = shiftPlanSchedule(params.id, daysForward, auth.user!)
    } catch (memErr: any) {
      if (!existing) throw memErr
    }

    return NextResponse.json(result)
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to shift plan' }, { status: 500 })
  }
}
