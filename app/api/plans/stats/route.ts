import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import { toLocalDateStr } from '@/lib/dates'
import { computeLiveMemberStatusFromDates, isMembershipCurrentlyValid } from '@/lib/live-status'
import {
  resolveEffectiveMembershipValueMinor,
  computeMembershipMrrMinor,
} from '@/lib/plan-pricing'
import type { Product } from '@/types/product'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const { session, error } = await getServerSession(req)
    if (!session || !session.user) {
      return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 })
    }
    if (session.user.type === 'MEMBER') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const roleSlug = session.user.role.slug.toLowerCase()
    const isOwner = roleSlug === 'owner_admin' || roleSlug === 'owner'
    const todayStr = toLocalDateStr()

    if (!process.env.DATABASE_URL || process.env.NODE_ENV === 'test') {
      return NextResponse.json({
        totalMembers: 0,
        validMembers: 0,
        packages: [],
        canViewFinancials: isOwner,
      })
    }

    const { prisma } = await import('@/lib/prisma')
    const [dbMembers, cfgProductsRow] = await Promise.all([
      prisma.member.findMany({
        select: {
          id: true,
          status: true,
          blacklisted: true,
          memberships: {
            select: {
              productId: true,
              productName: true,
              category: true,
              status: true,
              activationDate: true,
              enrolmentDate: true,
              expiryDate: true,
              amountPaid: true,
            },
          },
        },
      }),
      prisma.coachNote.findUnique({ where: { id: 'cfg_products' } }).catch(() => null),
    ])

    let catalogProducts: Product[] | undefined
    if (cfgProductsRow?.body) {
      try {
        const parsed = JSON.parse(cfgProductsRow.body)
        if (Array.isArray(parsed) && parsed.length > 0) catalogProducts = parsed
      } catch {
        catalogProducts = undefined
      }
    }

    let validMembers = 0
    let activeBookValueMinor = 0
    let activeMrrMinor = 0

    const pkgMap = new Map<
      string,
      {
        canonicalProductId: string
        canonicalName: string
        category: string
        listPriceMinor: number
        activeMembers: number
        expiringMembers: number
        graceMembers: number
        totalMembers: number
        bookValueMinor: number
        mrrMinor: number
        hasEstimatedPricing: boolean
      }
    >()

    for (const m of dbMembers) {
      const liveStatus = computeLiveMemberStatusFromDates(
        {
          status: m.status,
          blacklisted: m.blacklisted,
          active_memberships: m.memberships.map((ms) => ({
            status: ms.status,
            expiry_date: ms.expiryDate,
            product_name: ms.productName,
            product_category: ms.category,
          })),
        },
        todayStr
      )

      const isValid = liveStatus === 'active' || liveStatus === 'expiring_soon'
      if (isValid) validMembers += 1

      const activePlans = m.memberships.filter((ms) =>
        isMembershipCurrentlyValid({ status: ms.status, expiry_date: ms.expiryDate }, false, todayStr)
      )
      const primaryMs =
        activePlans[0] ||
        [...m.memberships].sort((a, b) =>
          String(b.expiryDate || '').localeCompare(String(a.expiryDate || ''))
        )[0]
      if (!primaryMs) continue

      const eff = resolveEffectiveMembershipValueMinor(primaryMs, catalogProducts)
      const key = eff.canonical.canonicalProductId || eff.canonical.canonicalName
      const existing = pkgMap.get(key) || {
        canonicalProductId: eff.canonical.canonicalProductId,
        canonicalName: eff.canonical.canonicalName,
        category: String(eff.canonical.category),
        listPriceMinor: eff.canonical.listPriceMinor,
        activeMembers: 0,
        expiringMembers: 0,
        graceMembers: 0,
        totalMembers: 0,
        bookValueMinor: 0,
        mrrMinor: 0,
        hasEstimatedPricing: false,
      }

      existing.totalMembers += 1
      if (liveStatus === 'active') existing.activeMembers += 1
      if (liveStatus === 'expiring_soon') existing.expiringMembers += 1
      if (liveStatus === 'grace_period') existing.graceMembers += 1

      if (isValid) {
        const mrr = computeMembershipMrrMinor(primaryMs, catalogProducts)
        existing.bookValueMinor += eff.amountMinor
        existing.mrrMinor += mrr
        activeBookValueMinor += eff.amountMinor
        activeMrrMinor += mrr
        if (eff.isEstimated) existing.hasEstimatedPricing = true
      }

      pkgMap.set(key, existing)
    }

    const packages = Array.from(pkgMap.values())
      .map((p) => {
        if (isOwner) return p
        return {
          canonicalProductId: p.canonicalProductId,
          canonicalName: p.canonicalName,
          category: p.category,
          listPriceMinor: p.listPriceMinor,
          activeMembers: p.activeMembers,
          expiringMembers: p.expiringMembers,
          graceMembers: p.graceMembers,
          totalMembers: p.totalMembers,
        }
      })
      .sort((a, b) => b.totalMembers - a.totalMembers)

    return NextResponse.json({
      totalMembers: dbMembers.length,
      validMembers,
      packages,
      canViewFinancials: isOwner,
      ...(isOwner
        ? {
            activeBookValueMinor,
            activeMrrMinor,
          }
        : {}),
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to compute plan stats' }, { status: 500 })
  }
}
