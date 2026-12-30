'use client'

import React, { useState, useEffect } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeft, Printer, Download, Building2,
  CheckCircle, Clock, AlertTriangle, FileText,
} from 'lucide-react'
import GlassCard from '@/components/app/ui/glass-card'
import { Button } from '@/components/app/ui/button'
import { StatusPill } from '@/components/app/ui/badge'
import { getInvoiceById } from '@/lib/billing'
import { formatINR, numberToWordsINR } from '@/lib/gst'
import { formatDateTime } from '@/lib/utils'
import { getProfile, getBankDetails } from '@/lib/settings'
import type { TaxInvoice } from '@/types/billing'

import Breadcrumbs from '@/components/app/ui/Breadcrumbs'

export default function InvoiceDetailPage() {
  const params = useParams()
  const invoiceId = params?.id as string

  const [invoice, setInvoice] = useState<TaxInvoice | null>(() => {
    if (typeof invoiceId === 'string') {
      return getInvoiceById(invoiceId)
    }
    return null
  })
  const [loadingRemote, setLoadingRemote] = useState(false)

  useEffect(() => {
    if (!invoiceId) return
    const localInv = getInvoiceById(invoiceId)
    if (localInv) {
      setInvoice(localInv)
      return
    }
    setLoadingRemote(true)
    fetch(`/api/members?includeInvoices=true&invoiceId=${encodeURIComponent(invoiceId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const list = Array.isArray(data?.invoices) ? data.invoices : []
        const remote = list.find((inv: any) => inv.id === invoiceId || inv.invoiceNumber === invoiceId)
        if (remote) {
          const totalTax = Number(remote.cgstMinor || 0) + Number(remote.sgstMinor || 0)
          const derivedTaxRate =
            remote.taxableMinor > 0 && Math.round((totalTax / remote.taxableMinor) * 100) >= 15
              ? 0.18
              : 0.05
          setInvoice({
            ...remote,
            items: remote.items || [
              {
                id: `li_${remote.id}`,
                productId: 'prod_membership',
                description: remote.notes || 'Gym Membership / Package',
                sacCode: derivedTaxRate === 0.18 ? '998361' : '999723',
                quantity: 1,
                unitPriceInclusiveMinor: remote.grandTotalMinor,
                discountMinor: 0,
                taxableMinor: remote.taxableMinor,
                taxRate: derivedTaxRate,
                cgstMinor: remote.cgstMinor,
                sgstMinor: remote.sgstMinor,
                totalMinor: remote.grandTotalMinor,
              },
            ],
            payments: remote.payments || [],
            totalDiscountMinor: remote.totalDiscountMinor || 0,
            salesRepId: remote.salesRepId || 'usr_fc_01',
            createdBy: remote.createdBy || { id: 'system', name: remote.salesRepName || 'System', role: 'Staff' },
          })
        }
      })
      .catch(() => null)
      .finally(() => setLoadingRemote(false))
  }, [invoiceId])

  const [profile, setProfile] = useState(() => getProfile())
  const [bank, setBank] = useState(() => getBankDetails())

  useEffect(() => {
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.configs?.profile || data?.configs?.club_profile) {
          setProfile((prev) => ({ ...prev, ...(data.configs.profile || data.configs.club_profile) }))
        }
        if (data?.configs?.bank || data?.configs?.bank_details) {
          setBank((prev) => ({ ...prev, ...(data.configs.bank || data.configs.bank_details) }))
        }
      })
      .catch(() => {})
  }, [])
  const effectiveTaxRate = invoice?.items?.[0]?.taxRate ?? 0.05
  const halfRatePct = ((effectiveTaxRate * 100) / 2).toFixed(1).replace(/\.0$/, '')

  if (!invoice) {
    if (loadingRemote) {
      return (
        <div className="space-y-4 max-w-4xl py-12 text-center text-xs text-[var(--app-text-muted)]">
          Loading GST tax invoice from Supabase...
        </div>
      )
    }
    return (
      <div className="space-y-4 max-w-4xl py-12 text-center">
        <h2 className="font-display text-xl font-semibold text-[var(--app-text-primary)]">
          Invoice Not Found
        </h2>
        <p className="text-xs text-[var(--app-text-muted)]">
          The requested invoice does not exist or has been removed.
        </p>
        <Link href="/billing">
          <Button variant="secondary" icon={<ArrowLeft className="w-4 h-4" />}>
            Back to Invoices
          </Button>
        </Link>
      </div>
    )
  }

  const statusMap: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
    paid: 'success',
    pending: 'warning',
    overdue: 'danger',
    partially_paid: 'warning',
    void: 'danger',
  }

  const handlePrint = () => {
    window.print()
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <Breadcrumbs
        items={[
          { label: 'Invoices & Billing', href: '/billing' },
          { label: invoice.invoiceNumber },
        ]}
      />

      {/* Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-[var(--app-text-primary)]">
              Tax Invoice {invoice.invoiceNumber}
            </h1>
            <StatusPill status={statusMap[invoice.status] || 'neutral'} dot>
              {invoice.status.toUpperCase()}
            </StatusPill>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={handlePrint} icon={<Printer className="w-4 h-4" />}>
            Print / Export PDF
          </Button>
        </div>
      </div>

      {/* Printable Sheet */}
      <div id="printable-gst-invoice" className="p-4 sm:p-8 rounded-2xl glass-input space-y-6 border border-[var(--app-glass-border)] text-xs text-[var(--app-text-primary)]">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start gap-4 pb-6 border-b border-[var(--app-glass-border)]">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[var(--aurora-1)] to-[var(--aurora-2)] flex items-center justify-center text-white font-bold text-sm">
                D
              </div>
              <h3 className="font-display text-xl font-bold tracking-tight text-[var(--app-text-primary)]">
                {profile.legalEntityName}
              </h3>
            </div>
            <p className="text-[var(--app-text-muted)] text-xs leading-relaxed">
              Trading as <strong>{profile.clubName}</strong><br />
              {profile.address}<br />
              State: Maharashtra · State Code: <strong>{profile.stateCode}</strong>
            </p>
            <p className="mt-1 font-mono text-[var(--aurora-1)] font-semibold text-xs">
              GSTIN: {profile.gstin} · PAN: {profile.pan}
            </p>
          </div>

          <div className="text-right sm:text-right space-y-1">
            <span className="text-xs uppercase font-bold tracking-wider px-2.5 py-1 rounded bg-[var(--app-glass-bg)] border border-[var(--app-glass-border)] text-[var(--app-text-muted)]">
              Tax Invoice (Original)
            </span>
            <p className="font-mono text-base font-bold text-[var(--app-text-primary)] mt-2">
              {invoice.invoiceNumber}
            </p>
            <p className="text-[var(--app-text-muted)] text-xs">
              Date: <strong className="text-[var(--app-text-secondary)]">{invoice.issueDate}</strong>
            </p>
            <p className="text-[var(--app-text-muted)] text-xs">
              Place of Supply: <strong>27-Maharashtra</strong>
            </p>
          </div>
        </div>

        {/* Billed To */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-[var(--app-glass-bg)] border border-[var(--app-glass-border)]">
          <div>
            <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--app-text-muted)] block mb-1">
              Billed To (Customer Details)
            </span>
            <p className="font-bold text-sm text-[var(--app-text-primary)]">{invoice.memberName}</p>
            <p className="text-[var(--app-text-secondary)] text-xs">{invoice.memberPhone} {invoice.memberEmail ? `· ${invoice.memberEmail}` : ''}</p>
          </div>

          <div className="sm:text-right space-y-1 text-xs">
            <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--app-text-muted)] block mb-1">
              Commercial Details
            </span>
            <p>Sales Consultant: <strong>{invoice.salesRepName || 'Front Desk'}</strong></p>
            <p>Reverse Charge Applicable: <strong>No</strong></p>
          </div>
        </div>

        {/* Table */}
        <div className="border border-[var(--app-glass-border)] rounded-xl overflow-hidden overflow-x-auto">
          <table className="min-w-[600px] w-full text-xs text-left">
            <thead className="bg-[var(--app-glass-bg)] text-[var(--app-text-muted)] uppercase text-[0.625rem] font-semibold tracking-wider">
              <tr>
                <th className="p-3">#</th>
                <th className="p-3">Service Description</th>
                <th className="p-3">SAC</th>
                <th className="p-3 text-right">Taxable Val</th>
                <th className="p-3 text-right">CGST ({halfRatePct}%)</th>
                <th className="p-3 text-right">SGST ({halfRatePct}%)</th>
                <th className="p-3 text-right">Total (Inc)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--app-glass-border)]">
              {invoice.items.map((it, idx) => (
                <tr key={it.id || idx}>
                  <td className="p-3 font-mono">{idx + 1}</td>
                  <td className="p-3">
                    <span className="font-medium text-[var(--app-text-primary)] block">{it.description}</span>
                    {it.discountMinor > 0 && (
                      <span className="text-[0.6875rem] text-[var(--app-success)]">
                        Discount Applied: -{formatINR(it.discountMinor)}
                      </span>
                    )}
                  </td>
                  <td className="p-3 font-mono">{it.sacCode}</td>
                  <td className="p-3 text-right font-mono">{formatINR(it.taxableMinor)}</td>
                  <td className="p-3 text-right font-mono">{formatINR(it.cgstMinor)}</td>
                  <td className="p-3 text-right font-mono">{formatINR(it.sgstMinor)}</td>
                  <td className="p-3 text-right font-mono font-bold">{formatINR(it.totalMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Totals & Bank Details */}
        <div className="flex flex-col sm:flex-row justify-between items-start gap-6 pt-2">
          <div className="space-y-2 text-xs text-[var(--app-text-muted)] max-w-sm">
            <p><strong>Bank Details for Direct Settlement:</strong></p>
            {bank.accountNumber ? (
              <div className="font-mono text-xs bg-[var(--app-glass-bg)] p-3 rounded-lg border border-[var(--app-glass-border)] space-y-0.5">
                <p>Bank: {bank.bankName || '—'}</p>
                <p>A/C: {bank.accountNumber}</p>
                <p>IFSC: {bank.ifscCode || '—'}</p>
                <p>Branch: {bank.branchName || 'Powai Branch'}</p>
              </div>
            ) : (
              <div className="text-xs bg-[var(--app-glass-bg)] p-3 rounded-lg border border-[var(--app-glass-border)] text-[var(--app-text-muted)]">
                Bank remittance details not yet configured in Settings → Bank Details.
              </div>
            )}
            <p className="text-[0.6875rem] italic pt-1">
              Amount in words: <strong className="text-[var(--app-text-secondary)]">{numberToWordsINR(invoice.grandTotalMinor)}</strong>
            </p>
          </div>

          <div className="w-full sm:w-72 space-y-1.5 text-xs font-mono text-right">
            <div className="flex justify-between text-[var(--app-text-muted)]">
              <span>Taxable Base (Ex-Tax):</span>
              <span>{formatINR(invoice.taxableMinor)}</span>
            </div>
            <div className="flex justify-between text-[var(--app-text-muted)]">
              <span>CGST ({halfRatePct}%):</span>
              <span>{formatINR(invoice.cgstMinor)}</span>
            </div>
            <div className="flex justify-between text-[var(--app-text-muted)]">
              <span>SGST ({halfRatePct}%):</span>
              <span>{formatINR(invoice.sgstMinor)}</span>
            </div>
            <div className="flex justify-between font-bold text-sm text-[var(--app-text-primary)] pt-2 border-t border-[var(--app-glass-border)]">
              <span>Grand Total (GST Inclusive):</span>
              <span className="text-[var(--aurora-1)]">{formatINR(invoice.grandTotalMinor)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
