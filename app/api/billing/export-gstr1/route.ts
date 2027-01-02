import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from '@/lib/server-auth'
import { hit } from '@/lib/rate-limit'
import { getStoredInvoices } from '@/lib/billing'
import { logAuditEvent } from '@/lib/audit'
import { toLocalDateStr } from '@/lib/dates'

function sanitizeCsvField(value: any): string {
  if (value === null || value === undefined) return '""'
  let str = String(value).trim()
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'` + str
  }
  return `"${str.replace(/"/g, '""')}"`
}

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
    const userCaps = user.role.capabilities || []
    const isOwner = roleSlug === 'owner_admin' || roleSlug === 'owner'
    const canExport = isOwner || userCaps.includes('billing.export')

    if (!canExport) {
      return NextResponse.json(
        {
          error: `Forbidden: Role '${user.role.name}' does not hold 'billing.export' permission.`,
          code: 'FORBIDDEN',
        },
        { status: 403 }
      )
    }

    const clientIp =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1'

    // Rate limit check: Max 3 GSTR-1 exports per hour per user (§5.4)
    const rateLimit = await hit(`export:${user.id}`, 3, 60 * 60 * 1000)
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: 'Rate limit exceeded: Maximum 3 GSTR-1 exports per hour.',
          code: 'RATE_LIMIT_EXCEEDED',
        },
        {
          status: 429,
          headers: { 'Retry-After': String(rateLimit.retryAfterSec) },
        }
      )
    }

    const url = new URL(req.url)
    const monthFilter = url.searchParams.get('month')?.trim() || ''

    let invoices = getStoredInvoices().filter((inv) => inv.status === 'paid' || inv.status === 'partially_paid')
    if (monthFilter) {
      invoices = invoices.filter((inv) => String(inv.issueDate || '').startsWith(monthFilter))
    }

    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
      try {
        const { prisma } = await import('@/lib/prisma')
        const dbInvoices = await prisma.invoice.findMany({
          where: {
            status: { in: ['paid', 'partially_paid'] },
            ...(monthFilter ? { issueDate: { startsWith: monthFilter } } : {}),
          },
          include: {
            member: { select: { specialInclusions: true } },
          },
          orderBy: { issueDate: 'desc' },
          take: 10000,
        })
        invoices = dbInvoices.map(i => {
          const gstinMatch = String(i.member?.specialInclusions || '').match(/GSTIN:\s*([0-9A-Z]{15})/i)
          return {
            invoiceNumber: i.invoiceNumber,
            issueDate: i.issueDate,
            memberName: i.memberName,
            memberGstin: gstinMatch ? gstinMatch[1].toUpperCase() : 'URP',
            grandTotalMinor: Number(i.grandTotalMinor || 0),
            taxableMinor: Number(i.taxableMinor || 0),
            cgstMinor: Number(i.cgstMinor || 0),
            sgstMinor: Number(i.sgstMinor || 0),
            status: i.status,
          }
        }) as any
      } catch {
        // fallback
      }
    }

    // Write mandatory audit log with actor, role, IP, row count (§5.4)
    logAuditEvent({
      actor: { id: user.id, name: user.name, email: user.email || undefined, role: user.role.name },
      action: 'EXPORT',
      entity: 'GSTR1',
      entityId: `exp_gstr1_${Date.now()}`,
      branchId: user.branchId || 'pow',
      ipAddress: clientIp,
      description: `${user.name} (${user.role.name}) exported official GSTR-1 return data (${invoices.length} invoices) from ${clientIp}.`,
      afterState: { rowCount: invoices.length, ip: clientIp, role: user.role.name },
    })

    // GSTR-1 B2C / B2B Export Format
    const headers = [
      'Invoice Number',
      'Invoice Date',
      'Customer Name',
      'Customer GSTIN',
      'Place Of Supply',
      'SAC Code',
      'Applicable % of Tax Rate',
      'Invoice Value (INR)',
      'Taxable Value (INR)',
      'CGST Amount (INR)',
      'SGST Amount (INR)',
      'Status',
    ]

    const rows = invoices.map((inv) => {
      const totalRupees = (inv.grandTotalMinor / 100).toFixed(2)
      const taxableRupees = (inv.taxableMinor / 100).toFixed(2)
      const cgstRupees = (inv.cgstMinor / 100).toFixed(2)
      const sgstRupees = (inv.sgstMinor / 100).toFixed(2)
      const totalTaxMinor = (inv.cgstMinor || 0) + (inv.sgstMinor || 0)
      const derivedRate = inv.taxableMinor > 0 ? Math.round((totalTaxMinor / inv.taxableMinor) * 100) : 5
      const is18 = derivedRate >= 15

      return [
        sanitizeCsvField(inv.invoiceNumber),
        sanitizeCsvField(inv.issueDate),
        sanitizeCsvField(inv.memberName || 'Cash Customer'),
        sanitizeCsvField((inv as any).memberGstin || 'URP'),
        sanitizeCsvField('27-Maharashtra'),
        sanitizeCsvField(is18 ? '998361' : '999723'),
        sanitizeCsvField(is18 ? '18.0%' : '5.0%'),
        sanitizeCsvField(totalRupees),
        sanitizeCsvField(taxableRupees),
        sanitizeCsvField(cgstRupees),
        sanitizeCsvField(sgstRupees),
        sanitizeCsvField(inv.status.toUpperCase()),
      ]
    })

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n')

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="DNA360_GSTR1_Export_${monthFilter || toLocalDateStr().slice(0, 7)}.csv"`,
        'X-RateLimit-Remaining': String(rateLimit.remaining),
      },
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'GSTR-1 export failed' }, { status: 500 })
  }
}
