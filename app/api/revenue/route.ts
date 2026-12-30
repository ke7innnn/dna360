import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import { getStoredInvoices } from '@/lib/billing'
import { getStoredMembers } from '@/lib/members'

export async function GET(req: NextRequest) {
  try {
    const { session, error } = await getServerSession(req)
    if (!session || !session.user) {
      return NextResponse.json(
        { error: error || 'Unauthorized: Authentication required.' },
        { status: 401 }
      )
    }

    const user = session.user
    const roleSlug = user.role.slug.toLowerCase()
    const isOwner = roleSlug === 'owner_admin' || roleSlug === 'owner'

    if (!isOwner) {
      return NextResponse.json(
        {
          error: `Forbidden: Role '${user.role.name}' is not authorized to view financial revenue data.`,
          code: 'FORBIDDEN',
        },
        { status: 403 }
      )
    }

    const { toLocalDateStr } = await import('@/lib/dates')
    const currentMonth = toLocalDateStr().slice(0, 7)

    let collectionsMinor = 0
    let taxableRevenueMinor = 0
    let cgstMinor = 0
    let sgstMinor = 0
    let gstLiabilityMinor = 0
    let memberCount = getStoredMembers().length
    let invoiceCount = 0

    let usedDb = false
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      try {
        const { prisma } = await import('@/lib/prisma')
        const [agg, dbMemberCount] = await Promise.all([
          prisma.invoice.aggregate({
            where: {
              status: { in: ['paid', 'partially_paid'] },
              issueDate: { startsWith: currentMonth },
            },
            _sum: {
              paidAmountMinor: true,
              taxableMinor: true,
              cgstMinor: true,
              sgstMinor: true,
            },
            _count: { id: true },
          }),
          prisma.member.count(),
        ])
        memberCount = dbMemberCount
        invoiceCount = agg._count.id || 0
        collectionsMinor = Number(agg._sum.paidAmountMinor || 0)
        cgstMinor = Number(agg._sum.cgstMinor || 0)
        sgstMinor = Number(agg._sum.sgstMinor || 0)
        gstLiabilityMinor = cgstMinor + sgstMinor
        taxableRevenueMinor = Number(agg._sum.taxableMinor || Math.max(0, collectionsMinor - gstLiabilityMinor))
        usedDb = true
      } catch {
        // fallback to in-memory
      }
    }

    if (!usedDb) {
      const mtdInvoices = getStoredInvoices().filter(
        (inv) => inv.status !== 'void' && String(inv.issueDate || '').startsWith(currentMonth)
      )
      invoiceCount = mtdInvoices.length
      collectionsMinor = mtdInvoices.reduce((sum, inv) => sum + (inv.paidAmountMinor || 0), 0)
      gstLiabilityMinor = Math.round((collectionsMinor * 5) / 105)
      taxableRevenueMinor = collectionsMinor - gstLiabilityMinor
      cgstMinor = Math.round(gstLiabilityMinor / 2)
      sgstMinor = gstLiabilityMinor - cgstMinor
    }

    // 3. Recognised vs Deferred Revenue:
    // Annual memberships are deferred across 12 months; 1 month recognised in current period
    const recognisedRevenueMinor = Math.round(collectionsMinor / 12)
    const deferredRevenueMinor = collectionsMinor - recognisedRevenueMinor

    return NextResponse.json({
      currency: 'INR',
      period: currentMonth,
      collectionsMinor,
      recognisedRevenueMinor,
      deferredRevenueMinor,
      gst: {
        totalGstMinor: gstLiabilityMinor,
        cgstMinor,
        sgstMinor,
        taxableMinor: taxableRevenueMinor,
        sacCode: '999723',
        ratePct: 5.0,
      },
      memberCount,
      invoiceCount,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Revenue calculation failed' }, { status: 500 })
  }
}
