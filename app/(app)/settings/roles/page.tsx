'use client'

import { useState, useMemo, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { motion } from 'framer-motion'
import {
  Shield, Plus, ArrowLeft, Trash2, KeyRound,
  CheckCircle, AlertCircle, Info, Sparkles, Lock,
  Search, Download, RefreshCw, Users, Copy, Check,
} from 'lucide-react'
import Card from '@/components/app/ui/glass-card'
import Button from '@/components/app/ui/button'
import Badge, { StatusPill } from '@/components/app/ui/badge'
import PageHeader from '@/components/app/ui/PageHeader'
import Modal from '@/components/app/ui/modal'
import PermissionMatrix from '@/components/app/settings/PermissionMatrix'
import RoleModal from '@/components/app/settings/RoleModal'
import { ConfirmDialog } from '@/components/app/ui/confirm-dialog'
import { useAuth } from '@/context/AuthContext'
import { toast } from '@/components/app/ui/toast'
import type { RoleDefinition } from '@/types/auth'

interface RosterStaffRow {
  id: string
  srNo?: number
  name: string
  designation?: string
  employeeCode?: string
  biometricPin?: string
  pfNumber?: string | null
  requires_login: boolean
  status: string
  email?: string | null
  role: { id: string; name: string; slug: string }
  hasCustomPassword?: boolean
}

import Breadcrumbs from '@/components/app/ui/Breadcrumbs'

export default function RolesSettingsPage() {
  const { roles, deleteCustomRole, can, user } = useAuth()
  const [modalOpen, setModalOpen] = useState(false)
  const [roleToDelete, setRoleToDelete] = useState<RoleDefinition | null>(null)
  const [staffQuery, setStaffQuery] = useState('')
  const [staffAccessFilter, setStaffAccessFilter] = useState<'all' | 'login' | 'biometric'>('all')
  const [syncingStaff, setSyncingStaff] = useState(false)
  const [productionStaff, setProductionStaff] = useState<RosterStaffRow[]>([])
  const [loadingStaff, setLoadingStaff] = useState(true)
  const [resettingStaffId, setResettingStaffId] = useState<string | null>(null)
  const [resetResult, setResetResult] = useState<{
    targetName: string
    targetCode: string
    targetEmail: string | null
    tempPassword: string
  } | null>(null)
  const [copiedTemp, setCopiedTemp] = useState(false)

  const roleSlug = (user?.role?.slug || '').toLowerCase()
  const isOwner = roleSlug === 'owner' || roleSlug === 'owner_admin' || can('roles.assign')
  const isHrHead = roleSlug === 'hr_head'
  const canSyncBiometrics = isOwner || isHrHead || can('staff.manage')

  const loadStaffRoster = useCallback(async () => {
    try {
      const res = await fetch('/api/settings?scope=staff', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        if (Array.isArray(data?.staff)) {
          setProductionStaff(data.staff)
        }
      }
    } catch {
      // ignore transient offline error
    } finally {
      setLoadingStaff(false)
    }
  }, [])

  useEffect(() => {
    loadStaffRoster()
  }, [loadStaffRoster])

  const loginCount = useMemo(() => productionStaff.filter((s) => s.requires_login).length, [productionStaff])
  const pendingPfCount = useMemo(() => productionStaff.filter((s) => !s.pfNumber).length, [productionStaff])

  const canResetStaffRow = (row: RosterStaffRow) => {
    if (!row.requires_login || row.status !== 'active' || row.id === user?.id) return false
    const targetSlug = (row.role?.slug || '').toLowerCase()
    if (isOwner) return true
    if (isHrHead && targetSlug !== 'owner' && targetSlug !== 'owner_admin') return true
    return false
  }

  const handleResetStaffPassword = async (row: RosterStaffRow) => {
    setResettingStaffId(row.id)
    try {
      const res = await fetch('/api/auth/admin-reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUserId: row.id, targetType: 'STAFF' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.tempPassword) {
        toast.error(data?.error || 'Could not reset employee password.')
        return
      }
      setCopiedTemp(false)
      setResetResult({
        targetName: data.targetName || row.name,
        targetCode: data.targetCode || row.employeeCode || row.id,
        targetEmail: data.targetEmail || row.email || null,
        tempPassword: data.tempPassword,
      })
      toast.success(`Password reset issued for ${row.name}`, {
        description: 'All previous sessions revoked. Temporary password shown once.',
      })
      loadStaffRoster()
    } catch {
      toast.error('Network error resetting staff password.')
    } finally {
      setResettingStaffId(null)
    }
  }

  const handleCopyTempPassword = async () => {
    if (!resetResult?.tempPassword) return
    try {
      await navigator.clipboard.writeText(resetResult.tempPassword)
      setCopiedTemp(true)
      toast.success('Temporary password copied')
      setTimeout(() => setCopiedTemp(false), 2500)
    } catch {
      toast.info(`Copy manually: ${resetResult.tempPassword}`)
    }
  }

  const filteredStaff = useMemo(() => {
    const q = staffQuery.trim().toLowerCase()
    return productionStaff.filter((s) => {
      if (staffAccessFilter === 'login' && !s.requires_login) return false
      if (staffAccessFilter === 'biometric' && s.requires_login) return false
      if (!q) return true
      return (
        s.name.toLowerCase().includes(q) ||
        String(s.designation || '').toLowerCase().includes(q) ||
        String(s.employeeCode || '').toLowerCase().includes(q) ||
        String(s.biometricPin || '').includes(q) ||
        String(s.pfNumber || '').includes(q) ||
        String(s.email || '').toLowerCase().includes(q)
      )
    })
  }, [productionStaff, staffQuery, staffAccessFilter])

  const handleSyncEmployeesToDoor = async () => {
    setSyncingStaff(true)
    try {
      const res = await fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SYNC_ALL_STAFF' }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        toast.success(`Queued ${data.syncedCount} Employees to eSSL Door`, {
          description: 'Biometric PINs 9001–9032 queued for SDE7261100390.',
        })
      } else {
        toast.error(data.error || 'Could not sync employees to door terminal.')
      }
    } catch {
      toast.error('Network error syncing biometric roster.')
    } finally {
      setSyncingStaff(false)
    }
  }

  const handleExportBiometricCsv = () => {
    const headers = ['SR NO', 'Employee Code', 'eSSL Biometric PIN', 'Name', 'Designation', 'PF No (UAN)', 'RBAC Role', 'Login Access', 'Login Email']
    const rows = productionStaff.map((s) => [
      s.srNo ?? '',
      s.employeeCode ?? '',
      s.biometricPin ?? '',
      `"${s.name.replace(/"/g, '""')}"`,
      `"${String(s.designation || '').replace(/"/g, '""')}"`,
      s.pfNumber || 'PENDING',
      s.role.slug,
      s.requires_login ? 'App + Biometric' : 'Biometric Only',
      s.email || '',
    ])
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'dna360_production_employees_biometric.csv'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    toast.success('Exported 32-employee biometric CSV')
  }

  const handleDeleteRole = () => {
    if (!roleToDelete) return
    if (!isOwner) {
      toast.error('Only the Club Owner can delete custom role definitions.')
      return
    }
    const ok = deleteCustomRole(roleToDelete.id)
    if (ok) {
      toast.success(`Role "${roleToDelete.name}" deleted`)
    } else {
      toast.error('Cannot delete a system role')
    }
    setRoleToDelete(null)
  }

  return (
    <div className="space-y-7 max-w-7xl mx-auto select-none">
      <Breadcrumbs
        items={[
          { label: 'Club Settings', href: '/settings' },
          { label: 'Staff Roles & Capabilities' },
        ]}
      />

      {/* Header */}
      <PageHeader
        eyebrow="ADMINISTRATION · STAFF ACCESS"
        title="Staff Roles & Capabilities"
        description="Fine-grained permissions, staff security tiers, and dynamic role capability matrix for front-desk, trainers, and accounting staff."
        actions={
          isOwner ? (
            <Button
              variant="primary"
              size="md"
              onClick={() => setModalOpen(true)}
              icon={<Plus className="w-3.5 h-3.5" />}
            >
              Create custom role
            </Button>
          ) : (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--surface-2)] border border-[var(--line)] text-xs text-[var(--muted)]">
              <Lock className="w-3.5 h-3.5 text-[var(--amber)]" />
              <span className="font-data text-[10.5px]">Role Assignment Restricted (Owner Only)</span>
            </div>
          )
        }
      />

      {/* Production Employee & Biometric Roster (32 Staff) */}
      <Card className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Users className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="font-display text-base font-semibold text-[var(--ink)]">
                Production Employee &amp; Biometric Roster ({productionStaff.length} Staff)
              </h2>
              <Badge status="ok" size="sm">{loginCount} App Logins</Badge>
              <Badge status="neutral" size="sm">{productionStaff.length - loginCount} Biometric Only</Badge>
              {pendingPfCount > 0 && (
                <Badge status="warn" size="sm">{pendingPfCount} Pending PF UAN</Badge>
              )}
            </div>
            <p className="font-ui text-xs text-[var(--muted)] mt-1">
              Canonical employee register mapped to eSSL x 2008 PINs <code className="font-mono text-[11px] text-[var(--ink-2)]">9001–9032</code> (collision-free from member IDs).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleExportBiometricCsv}
              icon={<Download className="w-3.5 h-3.5" />}
            >
              Export Biometric CSV
            </Button>
            {canSyncBiometrics && (
              <Button
                variant="primary"
                size="sm"
                loading={syncingStaff}
                onClick={handleSyncEmployeesToDoor}
                icon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Sync 32 Employees to Door
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--muted)]" />
            <input
              type="text"
              value={staffQuery}
              onChange={(e) => setStaffQuery(e.target.value)}
              placeholder="Search name, EMP code, PIN, PF No, role..."
              className="w-full h-9 pl-9 pr-3 text-xs rounded-lg bg-[var(--surface-2)] border border-[var(--line)] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="flex items-center gap-1.5">
            {([
              { id: 'all', label: `All (${productionStaff.length})` },
              { id: 'login', label: `App Login (${loginCount})` },
              { id: 'biometric', label: `Biometric Only (${productionStaff.length - loginCount})` },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStaffAccessFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                  staffAccessFilter === tab.id
                    ? 'bg-[var(--accent-soft)] text-white border border-[rgba(59,130,246,0.35)]'
                    : 'bg-[var(--surface-2)] text-[var(--muted)] border border-[var(--line)] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto border border-[var(--line)] rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--line)] bg-[var(--surface-2)]/60">
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)]">SR</th>
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)]">Employee</th>
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)]">Designation</th>
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)]">Emp Code / eSSL PIN</th>
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)]">PF No (UAN)</th>
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)]">Role &amp; Access</th>
                <th className="py-2.5 px-3 font-data text-[10px] uppercase tracking-wider text-[var(--muted)] text-right">Security</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {loadingStaff && filteredStaff.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-xs text-[var(--muted)]">
                    Loading employee roster...
                  </td>
                </tr>
              ) : filteredStaff.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-xs text-[var(--muted)]">
                    No employees match your filter.
                  </td>
                </tr>
              ) : filteredStaff.map((s) => (
                <tr key={s.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--muted)]">{s.srNo}</td>
                  <td className="py-2.5 px-3 font-semibold text-[var(--ink)]">{s.name}</td>
                  <td className="py-2.5 px-3 text-[var(--ink-2)]">{s.designation}</td>
                  <td className="py-2.5 px-3 font-mono text-[11px]">
                    <span className="text-[var(--ink)]">{s.employeeCode}</span>
                    <span className="text-[var(--muted)] mx-1.5">/</span>
                    <span className="text-[var(--accent)] font-semibold">{s.biometricPin}</span>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px]">
                    {s.pfNumber ? (
                      <span className="text-[var(--ink-2)]">{s.pfNumber}</span>
                    ) : (
                      <Badge status="warn" size="sm">Pending UAN</Badge>
                    )}
                  </td>
                  <td className="py-2.5 px-3">
                    {s.requires_login ? (
                      <div className="flex flex-col gap-0.5">
                        <span className="font-semibold text-[11px] text-[#34D399]">{s.role.name}</span>
                        <span className="font-mono text-[10px] text-[var(--muted)]">{s.email}</span>
                      </div>
                    ) : (
                      <Badge status="neutral" size="sm">Biometric Only</Badge>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    {canResetStaffRow(s) ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={resettingStaffId === s.id}
                        onClick={() => handleResetStaffPassword(s)}
                        icon={<KeyRound className="w-3 h-3 text-[#38BDF8]" />}
                      >
                        Reset Password
                      </Button>
                    ) : s.requires_login ? (
                      <span className="text-[10.5px] text-[var(--muted)]">
                        {s.hasCustomPassword ? 'Custom PW' : 'Temp PW'}
                      </span>
                    ) : (
                      <span className="text-[10.5px] text-[var(--muted)]">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Role Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {roles.map((role) => (
          <Card key={role.id} className="p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-1 mb-2">
                <span className="font-display font-semibold text-sm text-[var(--ink)]">
                  {role.name}
                </span>
                {!role.isSystem && isOwner ? (
                  <button
                    onClick={() => setRoleToDelete(role)}
                    className="text-[var(--accent)] hover:opacity-80 p-1 transition-opacity cursor-pointer"
                    title="Delete role"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ) : null}
              </div>
              <p className="font-ui text-xs text-[var(--muted)] line-clamp-2 leading-relaxed">
                {role.description}
              </p>
            </div>

            <div className="mt-3.5 pt-2.5 border-t border-[var(--line)] flex items-center justify-between text-xs font-ui text-[var(--muted)]">
              <span>Capabilities:</span>
              <span className="font-bold text-[var(--accent)] font-data tabular-nums">
                {role.slug.toUpperCase() === 'OWNER' ? 'All (Unrestricted)' : `${role.capabilities.length} active`}
              </span>
            </div>
          </Card>
        ))}
      </div>

      {/* Permission Matrix */}
      <PermissionMatrix />

      {/* Role Modal */}
      <RoleModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        onCreated={() => {
          setModalOpen(false)
          toast.success('New role definition added')
        }}
      />

      {/* Confirm Dialog */}
      <ConfirmDialog
        open={!!roleToDelete}
        onOpenChange={(op) => !op && setRoleToDelete(null)}
        title="Delete Role Definition"
        description={`Are you sure you want to permanently delete "${roleToDelete?.name}"? Staff assigned to this role will lose their custom capabilities.`}
        confirmLabel="Delete Role"
        variant="danger"
        onConfirm={handleDeleteRole}
      />

      {/* One-Time Temporary Password Modal */}
      <Modal
        open={!!resetResult}
        onOpenChange={(op) => !op && setResetResult(null)}
        title="Temporary Password Issued"
        description="Share this one-time password securely. It will not be shown again."
        size="sm"
      >
        {resetResult && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/10 space-y-1 text-xs">
              <p className="font-semibold text-white">{resetResult.targetName}</p>
              <p className="font-mono text-[var(--muted)]">
                {resetResult.targetCode}
                {resetResult.targetEmail ? ` · ${resetResult.targetEmail}` : ''}
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[#0B1224] border border-[#38BDF8]/35 text-center space-y-2">
              <span className="text-[10px] uppercase tracking-wider text-[#38BDF8] font-semibold block">
                One-Time Temporary Password
              </span>
              <p className="font-mono text-lg font-bold text-white tracking-wide select-all">
                {resetResult.tempPassword}
              </p>
            </div>

            <p className="text-[11px] text-[var(--ink-2)] leading-relaxed">
              All previous sessions for this employee have been immediately signed out. They will be forced to set a private strong password upon next login.
            </p>

            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                onClick={handleCopyTempPassword}
                icon={copiedTemp ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              >
                {copiedTemp ? 'Copied!' : 'Copy Password'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setResetResult(null)}
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
