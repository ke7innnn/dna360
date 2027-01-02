'use client'

import React, { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  CreditCard, Receipt, Plus, Search, Filter,
  Download, CheckCircle, Clock, AlertTriangle,
  RotateCcw, Eye, FileText, ArrowUpDown, Building2,
  Sparkles, Layers, ShieldAlert, MessageSquare,
} from 'lucide-react'
import WhatsAppComposeModal from '@/components/app/whatsapp/WhatsAppComposeModal'
import Card from '@/components/app/ui/glass-card'
import StatTile from '@/components/app/ui/StatTile'
import DataTable, { type DataTableColumn } from '@/components/app/ui/data-table'
import Button from '@/components/app/ui/button'
import Badge, { StatusPill } from '@/components/app/ui/badge'
import PageHeader from '@/components/app/ui/PageHeader'
import InvoiceModal from '@/components/app/billing/InvoiceModal'
import CreateInvoiceModal from '@/components/app/billing/CreateInvoiceModal'
import CreditNoteModal from '@/components/app/billing/CreditNoteModal'
import { getInvoices, voidInvoice } from '@/lib/billing'
import { useAuth } from '@/context/AuthContext'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { toLocalDateStr } from '@/lib/dates'
import { formatINR } from '@/lib/gst'
import { formatDateTime } from '@/lib/utils'
import type { TaxInvoice, InvoiceStatus } from '@/types/billing'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

function BillingPageContent() {
  const searchParams = useSearchParams()
  const { user, can, canRevenue } = useAuth()
  const [allInvoices, setAllInvoices] = useState<TaxInvoice[]>([])
  const [invoices, setInvoices] = useState<TaxInvoice[]>([])
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [paymentModeFilter, setPaymentModeFilter] = useState('all')

  const [selectedInvoice, setSelectedInvoice] = useState<TaxInvoice | null>(null)
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false)
  const [createInvoiceOpen, setCreateInvoiceOpen] = useState(false)
  const [initialMemberId, setInitialMemberId] = useState<string | undefined>(undefined)
  const [initialProductId, setInitialProductId] = useState<string | undefined>(undefined)
  const [initialSearchQuery, setInitialSearchQuery] = useState<string | undefined>(undefined)
  const [creditNoteInvoice, setCreditNoteInvoice] = useState<TaxInvoice | null>(null)
  const [whatsAppTargetInvoice, setWhatsAppTargetInvoice] = useState<TaxInvoice | null>(null)

  useEffect(() => {
    const pName = searchParams?.get('prospectName') || searchParams?.get('q') || ''
    const pPhone = searchParams?.get('prospectPhone') || ''
    const prodId = searchParams?.get('preselectProductId') || searchParams?.get('productId') || ''
    const memId = searchParams?.get('memberId') || ''
    if (pName || pPhone || prodId || memId) {
      if (memId) setInitialMemberId(memId)
      if (prodId) setInitialProductId(prodId)
      if (pName || pPhone) setInitialSearchQuery(pName || pPhone)
      setCreateInvoiceOpen(true)
    }
  }, [searchParams])

  const [page, setPage] = useState(1)
  const pageSize = 12

  const refreshInvoices = React.useCallback(() => {
    const applyFilter = (source: TaxInvoice[]) => {
      const q = search.toLowerCase().trim()
      return source.filter((inv) => {
        if (statusFilter !== 'all' && inv.status !== statusFilter) return false
        if (paymentModeFilter !== 'all') {
          const hasMode = (inv.payments || []).some(
            (p) => String(p.mode || '').toLowerCase() === paymentModeFilter.toLowerCase()
          )
          if (!hasMode) return false
        }
        if (q) {
          const ok =
            String(inv.invoiceNumber || '').toLowerCase().includes(q) ||
            String(inv.memberName || '').toLowerCase().includes(q) ||
            String(inv.memberPhone || '').toLowerCase().includes(q)
          if (!ok) return false
        }
        return true
      })
    }

    fetch('/api/members?includeInvoices=true', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data?.invoices)) {
          const existingLocal = new Map<string, TaxInvoice>()
          for (const inv of getInvoices({})) existingLocal.set(inv.id, inv)

          const normalized: TaxInvoice[] = data.invoices
            .filter((r: any) => r?.id && r?.invoiceNumber)
            .map((remote: any) => {
              const existing = existingLocal.get(remote.id)
              const taxTotal = Number(remote.cgstMinor || 0) + Number(remote.sgstMinor || 0)
              const derivedRate =
                Number(remote.taxableMinor || 0) > 0 && Math.round((taxTotal / Number(remote.taxableMinor)) * 100) >= 15
                  ? 0.18
                  : 0.05
              return {
                ...existing,
                ...remote,
                items: existing?.items || [
                  {
                    id: `li_${remote.id}`,
                    productId: 'prod_membership',
                    description: remote.notes || 'Gym Membership / Package',
                    sacCode: derivedRate >= 0.18 ? '998361' : '999723',
                    quantity: 1,
                    unitPriceInclusiveMinor: remote.grandTotalMinor,
                    discountMinor: 0,
                    taxableMinor: remote.taxableMinor,
                    taxRate: derivedRate,
                    cgstMinor: remote.cgstMinor,
                    sgstMinor: remote.sgstMinor,
                    totalMinor: remote.grandTotalMinor,
                  },
                ],
                totalDiscountMinor: existing?.totalDiscountMinor || 0,
                salesRepId: existing?.salesRepId || 'usr_fc_01',
                createdBy: existing?.createdBy || { id: 'system', name: remote.salesRepName || 'System', role: 'Staff' },
              }
            })
          if (typeof window !== 'undefined') {
            localStorage.setItem('dna360_invoices_v2', JSON.stringify(normalized))
          }
          setAllInvoices(normalized)
          setInvoices(applyFilter(normalized))
        } else {
          const local = getInvoices({})
          setAllInvoices(local)
          setInvoices(applyFilter(local))
        }
      })
      .catch(() => null)
  }, [search, statusFilter, paymentModeFilter])

  useEffect(() => {
    refreshInvoices()
  }, [refreshInvoices])

  useRealtimeSync({
    tables: ['Invoice', 'Payment'],
    onSync: refreshInvoices,
    localEvents: ['dna360_invoices_updated'],
    channelKey: 'billing_invoices',
  })

  const statusMap: Record<InvoiceStatus, { status: string; label: string }> = {
    paid: { status: 'ok', label: 'Paid' },
    pending: { status: 'warn', label: 'Pending' },
    overdue: { status: 'danger', label: 'Overdue' },
    partially_paid: { status: 'warn', label: 'Partial' },
    void: { status: 'danger', label: 'Void' },
  }

  const columns: DataTableColumn<TaxInvoice>[] = [
    {
      id: 'invoice',
      header: 'Invoice # / Date',
      sortable: true,
      cell: (_, row) => (
        <div>
          <p className="font-data text-xs font-bold text-[var(--ink)] hover:text-[var(--accent)] transition-colors">
            {row.invoiceNumber}
          </p>
          <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--muted)] mt-0.5 font-data">
            <span>{row.issueDate}</span>
            <span>·</span>
            <span>Rep: {row.salesRepName || 'Rajesh Poojary'}</span>
          </div>
        </div>
      ),
    },
    {
      id: 'member',
      header: 'Billed To',
      sortable: true,
      cell: (_, row) => (
        <div>
          <p className="font-ui font-semibold text-xs text-[var(--ink)]">{row.memberName}</p>
          <p className="font-data text-[10.5px] text-[var(--muted)]">{row.memberPhone}</p>
        </div>
      ),
    },
    {
      id: 'plan',
      header: 'Item Description',
      cell: (_, row) => (
        <div>
          <span className="font-ui text-xs font-medium text-[var(--ink-2)] truncate max-w-[220px] block">
            {row.items[0]?.description || 'Studio Fitness Plan'}
          </span>
          <span className="font-data text-[10px] text-[var(--muted-2)]">
            SAC: {row.items[0]?.sacCode || '999723'} · {(row.items[0]?.taxRate ? Math.round(row.items[0].taxRate * 100) : 5)}% GST
          </span>
        </div>
      ),
    },
    {
      id: 'amount',
      header: 'Gross Total',
      align: 'right',
      sortable: true,
      cell: (_, row) => (
        <div>
          <p className="font-data font-bold text-xs text-[var(--ink)] tabular-nums">
            {formatINR(row.grandTotalMinor)}
          </p>
          <p className="font-data text-[10px] text-[var(--muted)] tabular-nums">
            GST: {formatINR((row.cgstMinor || 0) + (row.sgstMinor || 0))}
          </p>
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Payment Status',
      cell: (_, row) => {
        const st = row.status as InvoiceStatus
        const item = statusMap[st] || { status: 'neutral', label: String(st || 'pending').toUpperCase() }
        return <Badge status={item.status} size="sm">{item.label}</Badge>
      },
    },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      cell: (_, row) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              setWhatsAppTargetInvoice(row)
            }}
            className="hover:text-[#25D366] hover:border-[#25D366]/40"
            icon={<MessageSquare className="w-3.5 h-3.5 text-[#25D366]" />}
          >
            WhatsApp
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              setSelectedInvoice(row)
              setInvoiceModalOpen(true)
            }}
          >
            PDF / View
          </Button>
        </div>
      ),
    },
  ]

  // KPIs ALWAYS computed over unfiltered `allInvoices` (aligned with /api/revenue!)
  const currentMonthPrefix = toLocalDateStr().slice(0, 7)
  const kpiSource = allInvoices.length > 0 ? allInvoices : invoices
  const totalBilled = kpiSource.reduce(
    (acc, inv) =>
      (inv.status === 'paid' || inv.status === 'partially_paid') &&
      String(inv.issueDate || '').startsWith(currentMonthPrefix)
        ? acc + Number(inv.paidAmountMinor ?? inv.grandTotalMinor ?? 0)
        : acc,
    0
  )
  const totalTax = kpiSource.reduce(
    (acc, inv) =>
      (inv.status === 'paid' || inv.status === 'partially_paid') &&
      String(inv.issueDate || '').startsWith(currentMonthPrefix)
        ? acc + (Number(inv.cgstMinor || 0) + Number(inv.sgstMinor || 0))
        : acc,
    0
  )

  const handleExportGstr1 = async () => {
    try {
      const res = await fetch(`/api/billing/export-gstr1?month=${currentMonthPrefix}`)
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(err.error || 'Failed to export GSTR-1')
        return
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `DNA360_GSTR1_${currentMonthPrefix}.csv`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      toast.success('GSTR-1 CSV exported')
    } catch {
      toast.error('Network error exporting GSTR-1')
    }
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto select-none">
      {/* 1. Header */}
      <PageHeader
        eyebrow="FINANCE & COMPLIANCE · TAX INVOICES"
        title="Invoices & Billing"
        description="Back-calculated GST tax invoice engine, SAC 999723/998361 tariffs, automated credit notes, and audit-ready GSTR-1 exports."
        actions={
          <div className="flex items-center gap-2">
            {(canRevenue || can('billing.export')) && (
              <Button
                variant="secondary"
                size="md"
                onClick={handleExportGstr1}
                icon={<Download className="w-3.5 h-3.5" />}
              >
                Export GSTR-1
              </Button>
            )}
            <Button
              variant="primary"
              size="md"
              onClick={() => setCreateInvoiceOpen(true)}
              icon={<Plus className="w-3.5 h-3.5" />}
            >
              Raise tax invoice
            </Button>
          </div>
        }
      />

      {/* 2. Stat Tiles ("The Wall": Revenue & GST tiles strictly gated behind canRevenue) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {canRevenue && (
          <>
            <StatTile
              label="COLLECTED REVENUE (MTD)"
              value={formatINR(totalBilled)}
              unit="PAID"
              icon={<Receipt className="w-4 h-4 text-[var(--green)]" />}
            />
            <StatTile
              label="GST BILLED (MTD)"
              value={formatINR(totalTax)}
              unit="TAX"
              icon={<CreditCard className="w-4 h-4 text-[var(--accent)]" />}
            />
          </>
        )}
        <StatTile
          label="PAID INVOICES"
          value={kpiSource.filter((i) => i.status === 'paid').length}
          unit="INVOICES"
          icon={<CheckCircle className="w-4 h-4 text-[var(--green)]" />}
        />
        <StatTile
          label="PENDING COLLECTION"
          value={kpiSource.filter((i) => i.status === 'pending' || i.status === 'partially_paid' || i.status === 'overdue').length}
          unit="RECEIVABLES"
          icon={<Clock className="w-4 h-4 text-[var(--amber)]" />}
          delta={{ text: 'Follow up required', type: 'warn' }}
        />
      </div>

      {/* 3. Search and Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--muted)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by invoice #, member name, or phone..."
            className="w-full h-[36px] pl-9 pr-3.5 font-ui text-xs rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-[36px] px-3 font-ui text-xs rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="paid">Paid</option>
            <option value="partially_paid">Partially Paid</option>
            <option value="pending">Pending</option>
            <option value="overdue">Overdue</option>
            <option value="void">Void</option>
          </select>
          <select
            value={paymentModeFilter}
            onChange={(e) => setPaymentModeFilter(e.target.value)}
            className="h-[36px] px-3 font-ui text-xs rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] outline-none"
          >
            <option value="all">All Modes</option>
            <option value="UPI">UPI</option>
            <option value="Card">Card</option>
            <option value="Cash">Cash</option>
            <option value="Net Banking">Net Banking</option>
            <option value="Razorpay Live">Razorpay</option>
          </select>
        </div>
      </div>

      {/* 4. Invoices Table */}
      <DataTable
        columns={columns}
        data={invoices}
        status="success"
        pageSize={pageSize}
        total={invoices.length}
        page={page}
        onPageChange={setPage}
        onRowClick={(row) => {
          setSelectedInvoice(row)
          setInvoiceModalOpen(true)
        }}
      />

      {/* Modals */}
      <InvoiceModal
        open={invoiceModalOpen}
        onOpenChange={setInvoiceModalOpen}
        invoice={selectedInvoice}
        onVoid={(inv: TaxInvoice) => {
          voidInvoice({
            invoiceId: inv.id,
            voidReason: 'Voided by administrative supervisor',
            voidedBy: {
              id: user?.id || 'usr_staff',
              name: user?.name || 'Staff',
              role: user?.role?.name || 'Staff',
            },
            issueCreditNote: false,
          })
          toast.success('Invoice marked VOID')
          refreshInvoices()
        }}
        onCreditNote={(inv: TaxInvoice) => {
          setInvoiceModalOpen(false)
          setCreditNoteInvoice(inv)
        }}
      />

      <CreateInvoiceModal
        open={createInvoiceOpen}
        onOpenChange={setCreateInvoiceOpen}
        onInvoiceCreated={refreshInvoices}
        initialMemberId={initialMemberId}
        initialProductId={initialProductId}
        initialSearchQuery={initialSearchQuery}
      />

      <CreditNoteModal
        open={!!creditNoteInvoice}
        onOpenChange={(op) => { if (!op) setCreditNoteInvoice(null) }}
        invoice={creditNoteInvoice}
        onIssued={refreshInvoices}
      />

      {whatsAppTargetInvoice && (
        <WhatsAppComposeModal
          isOpen={!!whatsAppTargetInvoice}
          onClose={() => setWhatsAppTargetInvoice(null)}
          defaultTemplateCategory="BILLING"
          recipient={{
            memberId: whatsAppTargetInvoice.memberId || 'mem_billing',
            memberName: whatsAppTargetInvoice.memberName || 'Customer',
            phone: whatsAppTargetInvoice.memberPhone || '',
            dueAmount: formatINR(whatsAppTargetInvoice.grandTotalMinor || 0),
            memberCode: whatsAppTargetInvoice.invoiceNumber,
          }}
        />
      )}
    </div>
  )
}

export default function BillingPage() {
  return (
    <Suspense fallback={<div className="p-8 text-xs text-[var(--muted)]">Loading billing console...</div>}>
      <BillingPageContent />
    </Suspense>
  )
}
