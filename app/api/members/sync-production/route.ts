import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import {
  getProductionSyncStatus,
  syncProductionMembersToDb,
} from '@/lib/sync-production-members'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function isOwnerRole(user: any): boolean {
  const slug = String(user?.role?.slug || '').toLowerCase()
  return user?.type !== 'MEMBER' && (slug === 'owner' || slug === 'owner_admin')
}

export async function GET(req: NextRequest) {
  const { session } = await getServerSession(req)
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isOwnerRole(session.user)) {
    return NextResponse.json(
      { error: 'Forbidden: Only the Club Owner can inspect production member sync.' },
      { status: 403 }
    )
  }

  const status = await getProductionSyncStatus()
  return NextResponse.json({ success: true, ...status })
}

export async function POST(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isOwnerRole(session.user)) {
      return NextResponse.json(
        { error: 'Forbidden: Only the Club Owner can import production member data.' },
        { status: 403 }
      )
    }

    const body = await req.json().catch(() => ({}))
    const replaceDemoMembers = body?.replaceDemoMembers !== false
    const syncToDoor = body?.syncToDoor === true

    const result = await syncProductionMembersToDb({
      replaceDemoMembers,
      syncToDoor,
      actor: {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email || undefined,
        role: session.user.role.name,
      },
    })

    return NextResponse.json({ success: true, ...result })
  } catch (err: any) {
    console.error('[Production Members Sync Error]:', err)
    return NextResponse.json(
      { error: err?.message || 'Failed to sync production members.' },
      { status: 500 }
    )
  }
}
