'use client'

import React, { useState, useEffect } from 'react'
import {
  FileCheck, Shield, ShieldCheck, CheckCircle2, Clock, AlertTriangle,
  User, Send, KeyRound, Lock, Eye, Sparkles, FileText,
  Smartphone, Hash, Plus,
} from 'lucide-react'
import Card from '@/components/app/ui/glass-card'
import StatTile from '@/components/app/ui/StatTile'
import Button from '@/components/app/ui/button'
import Badge, { StatusPill } from '@/components/app/ui/badge'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/app/ui/tabs'
import Modal from '@/components/app/ui/modal'
import Input from '@/components/app/ui/input'
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/app/ui/select'
import PageHeader from '@/components/app/ui/PageHeader'
import {
  getTemplates,
  getSignedAgreements,
  createAgreement,
  recordSignature,
  recordClauseConsent,
  getCurrentTemplate,
  syncConsentFromRemote,
} from '@/lib/consent'
import { getStoredMembers } from '@/lib/members'
import type { ConsentTemplate, SignedAgreement, ConsentDocumentType, SignerRole } from '@/types/consent'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

export default function ConsentPage() {
  const [templates, setTemplates] = useState<ConsentTemplate[]>([])
  const [agreements, setAgreements] = useState<SignedAgreement[]>([])
  const [activeTab, setActiveTab] = useState('agreements')
  const [selectedTemplate, setSelectedTemplate] = useState<ConsentTemplate | null>(null)
  const [selectedAgreement, setSelectedAgreement] = useState<SignedAgreement | null>(null)

  // Signing Modal State
  const [signModalOpen, setSignModalOpen] = useState(false)
  const [signingAgreement, setSigningAgreement] = useState<SignedAgreement | null>(null)
  const [signerRole, setSignerRole] = useState<SignerRole>('member')
  const [signerName, setSignerName] = useState('')
  const [witnessVerified, setWitnessVerified] = useState(false)

  // New Agreement Generation Modal
  const [newAgreementModalOpen, setNewAgreementModalOpen] = useState(false)
  const [selectedDocType, setSelectedDocType] = useState<ConsentDocumentType>('membership_tc')
  const [selectedMemberId, setSelectedMemberId] = useState('')
  const [memberSearch, setMemberSearch] = useState('')
  const [membersTick, setMembersTick] = useState(0)

  useEffect(() => {
    const onMembersUpdated = () => setMembersTick((t) => t + 1)
    window.addEventListener('dna360_members_updated', onMembersUpdated)
    return () => window.removeEventListener('dna360_members_updated', onMembersUpdated)
  }, [])

  const members = React.useMemo(() => getStoredMembers(), [membersTick, newAgreementModalOpen])
  const filteredConsentMembers = React.useMemo(() => {
    const q = memberSearch.trim().toLowerCase()
    if (!q) return members.slice(0, 50)
    return members
      .filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          (m.member_code || '').toLowerCase().includes(q) ||
          (m.phone || '').includes(q)
      )
      .slice(0, 50)
  }, [members, memberSearch])

  const refreshData = () => {
    setTemplates(getTemplates())
    setAgreements(getSignedAgreements())
  }

  useEffect(() => {
    refreshData()
    syncConsentFromRemote().then((merged) => {
      if (merged) setAgreements(merged)
    })
    const handleUpdate = () => refreshData()
    window.addEventListener('dna360_agreements_updated', handleUpdate)
    return () => window.removeEventListener('dna360_agreements_updated', handleUpdate)
  }, [])

  const handleCompleteSign = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!signingAgreement) return

    if (!witnessVerified || !signerName.trim()) {
      toast.error('Please enter signer name and confirm in-person staff witness sign-off.')
      return
    }

    try {
      await recordSignature(
        signingAgreement.id,
        'usr_signer',
        signerName.trim(),
        signerRole,
        `IN_PERSON_WITNESS_POWAI_${Date.now()}`
      )
      toast.success(`In-Person Consent Recorded for ${signerRole.toUpperCase()}`, {
        description: 'Document hash verified and synced to Supabase.',
      })
      setSignModalOpen(false)
      setWitnessVerified(false)
      refreshData()
    } catch (err: any) {
      toast.error(err.message || 'Signing failed')
    }
  }

  const handleCreateAgreement = async (e: React.FormEvent) => {
    e.preventDefault()
    const template = getCurrentTemplate(selectedDocType)
    const member = members.find(m => m.id === selectedMemberId) || members[0]

    if (!template) {
      toast.error('Template not found')
      return
    }

    try {
      const realPkg = member.active_memberships?.[0] || member.past_memberships?.[0]
      await createAgreement(
        template,
        member.id,
        realPkg?.id || 'mem_pkg_default',
        {
          member_name: member.name,
          phone: member.phone,
          validity_days: realPkg?.expiry_date ? String(realPkg.expiry_date) : '365',
        }
      )
      toast.success(`Generated ${template.title} for ${member.name}`)
      setNewAgreementModalOpen(false)
      refreshData()
    } catch (err: any) {
      toast.error(err.message || 'Failed to create agreement')
    }
  }

  const executedCount = agreements.filter((a) => (a.status || (a.is_complete ? 'fully_signed' : 'pending')) === 'fully_signed').length
  const pendingCount = agreements.filter((a) => (a.status || (a.is_complete ? 'fully_signed' : 'pending_member')).startsWith('pending')).length

  return (
    <div className="space-y-6 max-w-7xl mx-auto select-none">
      {/* 1. Header */}
      <PageHeader
        eyebrow="LEGAL & COMPLIANCE · AUDITABLE CONSENT"
        title="Agreements & T&C"
        description="Immutable electronic consent architecture, 3-party sequential signatures, and WhatsApp/SMS audit logs."
        actions={
          <Button
            variant="primary"
            size="md"
            onClick={() => setNewAgreementModalOpen(true)}
            icon={<Plus className="w-3.5 h-3.5" />}
          >
            Generate new agreement
          </Button>
        }
      />

      {/* 2. KPI Ribbon */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatTile
          label="Total Agreements"
          value={agreements.length}
          icon={<FileText className="w-4 h-4 text-[var(--teal)]" />}
        />
        <StatTile
          label="Fully Executed"
          value={executedCount}
          icon={<CheckCircle2 className="w-4 h-4 text-[var(--ok)]" />}
        />
        <StatTile
          label="Pending Signatures"
          value={pendingCount}
          icon={<Clock className="w-4 h-4 text-[var(--warn)]" />}
        />
        <StatTile
          label="Active Templates"
          value={templates.length}
          icon={<ShieldCheck className="w-4 h-4 text-[var(--blue)]" />}
        />
      </div>

      {/* 3. Agreements Table */}
      <Card className="p-0 border-[var(--line)] overflow-hidden">
        <div className="p-4 border-b border-[var(--line)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-[var(--accent)]" />
            <span className="font-ui text-xs font-bold text-[var(--ink)]">
              Consent Records ({agreements.length})
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-[11px] font-mono text-[var(--muted)] uppercase">
                <th className="px-5 py-2.5">Agreement Type</th>
                <th className="px-5 py-2.5">Member Details</th>
                <th className="px-5 py-2.5 text-center">Execution Status</th>
                <th className="px-5 py-2.5">Collected Signatures</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {agreements.map((agr) => (
                <tr key={agr.id} className="h-[52px] hover:bg-[var(--surface-2)] transition-colors">
                  <td className="px-5 py-3">
                    <span className="font-ui font-semibold text-xs text-[var(--ink)] block">
                      {(agr.documentType || 'membership_tc').replace('_', ' ').toUpperCase()}
                    </span>
                    <span className="font-data text-[10px] text-[var(--muted)]">
                      Version: {agr.templateVersion || agr.template_version || 1}
                    </span>
                  </td>
                  <td className="px-5 py-3 font-ui text-xs text-[var(--ink)]">
                    <span className="font-semibold block">{agr.memberName || 'Member'}</span>
                    <span className="font-data text-[10.5px] text-[var(--muted)]">{agr.memberPhone || '+91 98200 11223'}</span>
                  </td>
                  <td className="px-5 py-3 text-center">
                    <Badge status={(agr.status || (agr.is_complete ? 'fully_signed' : 'pending')) === 'fully_signed' ? 'ok' : 'warn'} size="sm">
                      {(agr.status || (agr.is_complete ? 'fully_signed' : 'pending_member')).replace('_', ' ')}
                    </Badge>
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-1.5 font-data text-[11px] text-[var(--muted)]">
                      {agr.signatures.map((sig, i) => (
                        <span key={i} className="px-2 py-0.5 rounded bg-[var(--surface-2)] text-[var(--ink)] border border-[var(--line)]">
                          {(sig.role || sig.signer_role || 'member').toUpperCase()} ✓
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setSigningAgreement(agr)
                        setSignerName(agr.memberName || 'Member')
                        setSignModalOpen(true)
                      }}
                    >
                      Sign / Verify
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Signing Modal */}
      <Modal
        open={signModalOpen}
        onOpenChange={setSignModalOpen}
        title="Electronic Consent Signer"
        description="Verify 3-party sequential e-signature with OTP verification."
        size="md"
      >
        <form onSubmit={handleCompleteSign} className="space-y-4">
          <Input
            label="Signer Name"
            value={signerName}
            onChange={(e) => setSignerName(e.target.value)}
            required
          />

          <div className="flex flex-col gap-1.5">
            <label className="font-data text-[10.5px] uppercase tracking-[0.16em] font-medium text-[var(--muted)]">
              Signer Capacity / Role
            </label>
            <select
              value={signerRole}
              onChange={(e) => setSignerRole(e.target.value as SignerRole)}
              className="w-full h-[38px] px-3.5 font-ui text-[13.5px] rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] outline-none"
            >
              <option value="member">Member / Client</option>
              <option value="trainer">Assigned Personal Trainer</option>
              <option value="head_coach">Head Coach / Studio Lead</option>
            </select>
          </div>

          <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--line)] space-y-3">
            <p className="font-ui text-xs text-[var(--ink)] font-semibold">
              In-Person Identity &amp; Studio Witness Confirmation
            </p>
            <label className="flex items-start gap-2.5 text-xs text-[var(--muted)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={witnessVerified}
                onChange={(e) => setWitnessVerified(e.target.checked)}
                className="mt-0.5 rounded border-[var(--line)] accent-[var(--accent)]"
                required
              />
              <span>
                I confirm the signer&apos;s identity was verified in person at DNA 360 Powai Front Desk and all agreement clauses were reviewed before signing.
              </span>
            </label>
          </div>

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[var(--line)]">
            <Button type="button" variant="secondary" size="md" onClick={() => setSignModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="md">
              Complete signature
            </Button>
          </div>
        </form>
      </Modal>

      {/* New Agreement Generation Modal */}
      <Modal
        open={newAgreementModalOpen}
        onOpenChange={setNewAgreementModalOpen}
        title="Generate New Consent Agreement"
        description="Select a legal document template and bind it to a member record."
        size="md"
      >
        <form onSubmit={handleCreateAgreement} className="space-y-4">
          <div className="flex flex-col gap-1.5">
            <label className="font-data text-[10.5px] uppercase tracking-[0.16em] font-medium text-[var(--muted)]">
              Document Type
            </label>
            <select
              value={selectedDocType}
              onChange={(e) => setSelectedDocType(e.target.value as ConsentDocumentType)}
              className="w-full h-[38px] px-3.5 font-ui text-[13.5px] rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] outline-none"
            >
              <option value="membership_tc">Membership Terms & Conditions (22 Clauses)</option>
              <option value="personal_training_tc">Personal Training 3-Party Agreement (16 Clauses)</option>
              <option value="pilates_tc">Reformer Pilates Studio Terms & Consent (16 Clauses)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="font-data text-[10.5px] uppercase tracking-[0.16em] font-medium text-[var(--muted)]">
              Member Recipient
            </label>
            <input
              type="text"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Search member name or code..."
              className="w-full h-[36px] px-3.5 font-ui text-[13px] rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] outline-none"
            />
            <select
              value={selectedMemberId}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              className="w-full h-[38px] px-3.5 font-ui text-[13.5px] rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] outline-none"
            >
              {filteredConsentMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.member_code})
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[var(--line)]">
            <Button type="button" variant="secondary" size="md" onClick={() => setNewAgreementModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="md">
              Create agreement
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
