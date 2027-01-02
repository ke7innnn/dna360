'use client'

import React, { useState, useEffect } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeft, ShieldCheck, HeartPulse, CreditCard,
  Flame, Activity, Clock, FileText, Send, Snowflake,
  RefreshCw, Building2, Dumbbell, Printer, Mail, Phone,
  Sparkles, Check, X, KeyRound, Copy, MessageCircle,
} from 'lucide-react'
import GlassCard from '@/components/app/ui/glass-card'
import StatCard from '@/components/app/ui/stat-card'
import { Button } from '@/components/app/ui/button'
import { StatusPill } from '@/components/app/ui/badge'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/app/ui/tabs'
import FreezeMemberModal from '@/components/app/members/FreezeMemberModal'
import RenewMemberModal from '@/components/app/members/RenewMemberModal'
import Modal from '@/components/app/ui/modal'
import { useAuth } from '@/context/AuthContext'
import { openExternalUrl } from '@/lib/mobile-links'
import { getMemberById, addStaffNote } from '@/lib/members'
import { useRealtimeSync } from '@/hooks/useRealtimeSync'
import { formatINR } from '@/lib/gst'
import { resolveEffectiveMembershipValueMinor } from '@/lib/plan-pricing'
import { formatDateTime, getInitials } from '@/lib/utils'
import type { Member, MemberStatus } from '@/types/member'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

import Breadcrumbs from '@/components/app/ui/Breadcrumbs'
import { formatDualDate } from '@/lib/date-format'
import WhatsAppComposeModal from '@/components/app/whatsapp/WhatsAppComposeModal'

export default function MemberDetailPage() {
  const params = useParams()
  const router = useRouter()
  const { user, can } = useAuth()
  const memberId = params?.id as string

  const [member, setMember] = useState<Member | null>(null)
  const [loadingRemote, setLoadingRemote] = useState(true)
  const [activeTab, setActiveTab] = useState('overview')
  const [newNoteContent, setNewNoteContent] = useState('')
  const [newNoteType, setNewNoteType] = useState<'general' | 'call' | 'followup' | 'warning'>('general')
  const [freezeModalOpen, setFreezeModalOpen] = useState(false)
  const [renewModalOpen, setRenewModalOpen] = useState(false)
  const [waModalOpen, setWaModalOpen] = useState(false)
  const [resettingPw, setResettingPw] = useState(false)
  const [resetTempPw, setResetTempPw] = useState<string | null>(null)
  const [copiedResetPw, setCopiedResetPw] = useState(false)

  const callerRoleSlug = (user?.role?.slug || '').toLowerCase()
  const canResetMemberPw =
    callerRoleSlug === 'owner' ||
    callerRoleSlug === 'owner_admin' ||
    callerRoleSlug === 'front_desk' ||
    callerRoleSlug === 'sales_head' ||
    callerRoleSlug === 'sales_consultant' ||
    callerRoleSlug === 'fitness_consultant' ||
    callerRoleSlug === 'supervisor' ||
    callerRoleSlug === 'manager' ||
    can('members.edit')

  const loadMember = React.useCallback(() => {
    if (!memberId) return
    const found = getMemberById(memberId)
    if (found) setMember(found)
    fetch(`/api/member/profile?memberId=${encodeURIComponent(memberId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.profile) {
          const p = data.profile
          const mappedPlans = Array.isArray(p.activePlans)
            ? p.activePlans.map((ap: any) => ({
                id: ap.id,
                product_id: ap.productId || 'prod_001',
                product_name: ap.productName,
                product_category: ap.category || 'gym_membership',
                enrolment_date: ap.activationDate || p.joinedDate || '',
                activation_date: ap.activationDate || null,
                expiry_date: ap.expiryDate || null,
                amount_paid: ap.amountPaid || 0,
                discount_amount: 0,
                discount_reason: null,
                discount_approved_by: null,
                tax_rate: 0.05,
                status: 'active',
                invoice_id: '',
                invoice_number: '',
                sales_rep_id: '',
                sales_rep_name: 'Front Desk',
                sessions_total: ap.sessionsTotal ?? null,
                sessions_consumed: null,
                sessions_remaining: ap.sessionsRemaining ?? null,
                access_window: null,
                void_reason: null,
                voided_by: null,
                voided_at: null,
                transferred_from: null,
                transferred_to: null,
                transfer_fee_invoice_id: null,
              }))
            : null

          setMember((prev) => {
            const base: Member = prev || found || ({
              id: p.memberId || memberId,
              member_code: p.memberCode || '',
              first_name: (p.memberName || '').split(' ')[0] || 'Member',
              last_name: (p.memberName || '').split(' ').slice(1).join(' '),
              name: p.memberName || 'Member',
              email: p.email || null,
              phone: p.phone || '',
              gender: p.gender || 'other',
              dob: p.dob || null,
              joined_date: p.joinedDate || new Date().toISOString().slice(0, 10),
              status: (p.status as MemberStatus) || 'active',
              active_memberships: mappedPlans || [],
              past_memberships: [],
              kyc: { id_type: null, id_last_four: null, id_verified: false, id_verifier: null, id_verified_at: null, blood_group: null, emergency_contact_name: null, emergency_contact_phone: null, emergency_contact_relation: null, medical_notes: null, injuries: null },
              consent: { sms: true, email: Boolean(p.email), whatsapp: false, updated_at: new Date().toISOString() },
              fitness_metrics: [],
              staff_notes: [],
              tags: [],
              attendance_streak: 0,
              total_check_ins: 0,
              last_visit_at: null,
              blacklisted: Boolean(p.blacklisted),
              blacklist_reason: p.blacklistReason || null,
              blacklisted_by: null,
              blacklisted_at: null,
              complimentary: false,
              special_inclusions: p.specialInclusions || null,
              referred_by: null,
              referral_code: p.referralCode || null,
              lifetime_value: 0,
              media_consent: null,
              adjustment_credits_remaining: 0,
              assigned_trainer_id: p.assignedTrainerId || null,
              assigned_trainer_name: p.assignedTrainer || null,
            } as unknown as Member)

            return {
              ...base,
              name: p.memberName || base.name,
              phone: p.phone || base.phone,
              email: p.email ?? base.email,
              status: (p.status as MemberStatus) || base.status,
              blacklisted: p.blacklisted ?? base.blacklisted,
              blacklist_reason: p.blacklistReason ?? base.blacklist_reason,
              attendance_streak: typeof p.attendanceStreak === 'number' ? p.attendanceStreak : base.attendance_streak,
              total_check_ins: typeof p.totalVisits === 'number' ? p.totalVisits : base.total_check_ins,
              adjustment_credits_remaining:
                typeof p.adjustmentCreditsRemaining === 'number'
                  ? p.adjustmentCreditsRemaining
                  : base.adjustment_credits_remaining,
              lifetime_value: typeof p.lifetimeValue === 'number' ? p.lifetimeValue : base.lifetime_value,
              special_inclusions: p.specialInclusions ?? base.special_inclusions,
              active_memberships: mappedPlans && mappedPlans.length > 0 ? mappedPlans : base.active_memberships,
            }
          })
        }
      })
      .catch(() => null)
      .finally(() => setLoadingRemote(false))
  }, [memberId])

  useEffect(() => {
    loadMember()
  }, [loadMember])

  useRealtimeSync({
    tables: ['Member', 'Membership', 'BodyMetric', 'PTSessionLog'],
    onSync: loadMember,
    localEvents: ['dna360_members_updated'],
    channelKey: `member_detail_${memberId}`,
  })

  if (!member) {
    if (loadingRemote) {
      return (
        <div className="space-y-4 max-w-4xl py-12 text-center text-xs text-[var(--app-text-muted)]">
          Loading member record from Supabase...
        </div>
      )
    }
    return (
      <div className="space-y-4 max-w-4xl py-12 text-center">
        <h2 className="font-display text-xl font-semibold text-[var(--app-text-primary)]">
          Member Not Found
        </h2>
        <p className="text-xs text-[var(--app-text-muted)]">
          The requested member record does not exist or has been removed.
        </p>
        <Link href="/members">
          <Button variant="secondary" icon={<ArrowLeft className="w-4 h-4" />}>
            Back to Directory
          </Button>
        </Link>
      </div>
    )
  }

  const statusMap: Record<MemberStatus, { status: 'success' | 'warning' | 'danger' | 'info' | 'neutral'; label: string }> = {
    active: { status: 'success', label: 'Active' },
    expiring_soon: { status: 'warning', label: 'Expiring Soon' },
    grace_period: { status: 'warning', label: 'Grace Period (7 Days)' },
    inactive: { status: 'neutral', label: 'Inactive' },
    blacklisted: { status: 'danger', label: 'Blacklisted' },
  }

  const currentStatus = statusMap[member.status] || { status: 'neutral', label: member.status }

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newNoteContent.trim()) return
    const content = newNoteContent.trim()
    addStaffNote(member.id, {
      authorId: user?.id || 'usr_staff',
      authorName: user?.name || 'Staff',
      authorRole: user?.role?.name || 'Staff',
      content,
      type: newNoteType,
    })
    await fetch('/api/member/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: member.id,
        action: 'ADD_STAFF_NOTE',
        content,
        type: newNoteType,
      }),
    }).catch(() => null)

    setNewNoteContent('')
    toast.success('Staff note recorded')
    loadMember()
  }

  const handleResetMemberPassword = async () => {
    if (!member) return
    setResettingPw(true)
    try {
      const res = await fetch('/api/auth/admin-reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUserId: member.id, targetType: 'MEMBER' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.tempPassword) {
        toast.error(data?.error || 'Could not reset member password.')
        return
      }
      setCopiedResetPw(false)
      setResetTempPw(data.tempPassword)
      toast.success(`Temporary password issued for ${member.name}`, {
        description: 'All previous sessions revoked.',
      })
    } catch {
      toast.error('Network error while resetting password.')
    } finally {
      setResettingPw(false)
    }
  }

  return (
    <div className="space-y-8 max-w-6xl">
      <Breadcrumbs
        items={[
          { label: 'Member Directory', href: '/members' },
          { label: member.name },
        ]}
      />

      {/* Back link & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <Link
            href="/members"
            className="inline-flex items-center gap-1.5 text-xs text-[var(--app-text-muted)] hover:text-[var(--app-text-secondary)] transition-colors mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Members Directory
          </Link>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--app-text-primary)] tracking-tight">
              {member.name}
            </h1>
            <StatusPill status={currentStatus.status} dot>
              {currentStatus.label}
            </StatusPill>
            {member.complimentary && (
              <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">
                COMPLIMENTARY
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--app-text-muted)] font-mono mt-1">
            {member.member_code} · Powai Flagship · Joined {member.joined_date}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setWaModalOpen(true)}
            icon={<Send className="w-3.5 h-3.5 text-[#25D366]" />}
          >
            WhatsApp
          </Button>
          {canResetMemberPw && (
            <Button
              variant="secondary"
              size="sm"
              loading={resettingPw}
              onClick={handleResetMemberPassword}
              icon={<KeyRound className="w-3.5 h-3.5 text-[#FBBF24]" />}
            >
              Reset Password
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setFreezeModalOpen(true)}
            icon={<Snowflake className="w-3.5 h-3.5 text-[#38BDF8]" />}
          >
            Freeze Override
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setRenewModalOpen(true)}
            icon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Renew Plan
          </Button>
        </div>
      </div>

      {/* Special Inclusions Alert Banner */}
      {member.special_inclusions && (
        <div className="p-4 rounded-2xl bg-teal-500/10 border border-teal-500/30 text-xs text-teal-300 flex items-start gap-3 shadow-sm">
          <Sparkles className="w-5 h-5 mt-0.5 text-teal-400 flex-shrink-0" />
          <div>
            <strong className="font-semibold block text-sm text-teal-200">Special Inclusions / Custom Privileges:</strong>
            <p className="mt-0.5 text-xs">{member.special_inclusions}</p>
          </div>
        </div>
      )}

      {/* Profile KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Attendance Streak"
          value={`${member.attendance_streak} days`}
          icon={<Activity className="w-4 h-4 text-[var(--teal)]" />}
        />
        <StatCard
          label="Total Studio Visits"
          value={member.total_check_ins}
          icon={<Activity className="w-4 h-4 text-[var(--teal)]" />}
        />
        <StatCard
          label="Pilates Adjustment Credits"
          value={`${member.adjustment_credits_remaining} / 2`}
          icon={<Clock className="w-4 h-4 text-[var(--teal)]" />}
        />
        <StatCard
          label="Lifetime Value (GST Inc)"
          value={formatINR(member.lifetime_value)}
          icon={<CreditCard className="w-4 h-4 text-[var(--blue)]" />}
        />
      </div>

      {/* Tabs Layout */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex w-full max-w-md overflow-x-auto h-auto min-h-10">
          <TabsTrigger value="overview" className="shrink-0">Overview</TabsTrigger>
          <TabsTrigger value="memberships" className="shrink-0">Packages ({member.active_memberships.length})</TabsTrigger>
          <TabsTrigger value="kyc" className="shrink-0">KYC & Bio</TabsTrigger>
          <TabsTrigger value="timeline" className="shrink-0">Timeline</TabsTrigger>
        </TabsList>

        {/* TAB 1: Overview */}
        <TabsContent value="overview" className="space-y-6 pt-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              {/* Active Packages */}
              <GlassCard>
                <h3 className="font-semibold text-sm text-[var(--app-text-primary)] mb-4">Active Memberships & Packages</h3>
                <div className="space-y-4">
                  {member.active_memberships.map((ms) => (
                    <div key={ms.id} className="p-4 rounded-xl glass-input space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="font-semibold text-sm text-[var(--app-text-primary)]">
                          {ms.product_name}
                        </h4>
                        <StatusPill status={ms.status === 'active' ? 'success' : 'info'}>
                          {ms.status}
                        </StatusPill>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <span className="text-[var(--app-text-muted)] block">Enrolment:</span>
                          <span>{ms.enrolment_date}</span>
                        </div>
                        <div>
                          <span className="text-[var(--app-text-muted)] block">Activation:</span>
                          <span>{ms.activation_date || 'Pending'}</span>
                        </div>
                        <div>
                          <span className="text-[var(--app-text-muted)] block">Expiry:</span>
                          <span className="font-semibold text-emerald-400">{ms.expiry_date || 'N/A'}</span>
                        </div>
                        <div>
                          <span className="text-[var(--app-text-muted)] block">Amount (GST Inc):</span>
                          <span className="font-mono font-bold">
                            {(() => {
                              const eff = resolveEffectiveMembershipValueMinor(ms)
                              return eff.isEstimated ? `Est. ${formatINR(eff.amountMinor)}` : formatINR(eff.amountMinor)
                            })()}
                          </span>
                        </div>
                      </div>
                      {ms.sessions_total !== null && (
                        <div className="pt-2 border-t border-[var(--app-glass-border)] flex items-center justify-between text-xs">
                          <span className="text-[var(--app-text-muted)]">Session Balance:</span>
                          <span className="font-bold text-[var(--aurora-1)]">
                            {ms.sessions_remaining} of {ms.sessions_total} remaining
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </GlassCard>
            </div>

            {/* Quick Details Sidebar */}
            <div className="space-y-6">
              <GlassCard>
                <h3 className="font-semibold text-sm text-[var(--app-text-primary)] mb-4">Contact & Channels</h3>
                <div className="space-y-3 text-xs">
                  <div>
                    <span className="text-[var(--app-text-muted)] block">Phone:</span>
                    <span className="font-mono font-semibold">{member.phone}</span>
                  </div>
                  <div>
                    <span className="text-[var(--app-text-muted)] block">Email:</span>
                    <span>{member.email || <span className="text-[var(--app-text-muted)] italic">Not registered</span>}</span>
                  </div>
                  <div className="pt-2 border-t border-[var(--app-glass-border)] space-y-1">
                    <span className="text-[var(--app-text-muted)] block">Marketing Consent:</span>
                    <div className="flex items-center gap-3">
                      <span className={cn('flex items-center gap-1 font-medium', member.consent.sms ? 'text-emerald-400' : 'text-zinc-500')}>
                        {member.consent.sms ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} SMS
                      </span>
                      <span className={cn('flex items-center gap-1 font-medium', member.consent.email ? 'text-emerald-400' : 'text-zinc-500')}>
                        {member.consent.email ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} Email
                      </span>
                      <span className={cn('flex items-center gap-1 font-medium', member.consent.whatsapp ? 'text-emerald-400' : 'text-zinc-500')}>
                        {member.consent.whatsapp ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} WhatsApp
                      </span>
                    </div>
                  </div>
                </div>
              </GlassCard>
            </div>
          </div>
        </TabsContent>

        {/* TAB 2: Packages */}
        <TabsContent value="memberships" className="space-y-4 pt-4">
          <GlassCard>
            <h3 className="font-semibold text-sm text-[var(--app-text-primary)] mb-4">All Membership Tenures</h3>
            <div className="space-y-4">
              {member.active_memberships.map((ms) => (
                <div key={ms.id} className="p-4 rounded-xl glass-card space-y-2 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-sm text-[var(--app-text-primary)]">{ms.product_name}</span>
                    <span className="font-mono text-[var(--aurora-1)]">{ms.invoice_number}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                    <div><span className="text-[var(--app-text-muted)]">Enrolment:</span> {ms.enrolment_date}</div>
                    <div><span className="text-[var(--app-text-muted)]">Activation:</span> {ms.activation_date || '—'}</div>
                    <div><span className="text-[var(--app-text-muted)]">Expiry:</span> {ms.expiry_date || '—'}</div>
                    <div><span className="text-[var(--app-text-muted)]">Sales Rep:</span> {ms.sales_rep_name}</div>
                  </div>
                </div>
              ))}
            </div>
          </GlassCard>
        </TabsContent>

        {/* TAB 3: KYC */}
        <TabsContent value="kyc" className="space-y-4 pt-4">
          <GlassCard>
            <h3 className="font-semibold text-sm text-[var(--app-text-primary)] mb-4">KYC Verification & Emergency Information</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <span className="text-[var(--app-text-muted)] block">ID Document:</span>
                <span className="font-semibold">{member.kyc.id_type || 'Govt ID'}</span>
              </div>
              <div>
                <span className="text-[var(--app-text-muted)] block">ID Number (Last 4):</span>
                <span className="font-mono font-bold">{member.kyc.id_last_four ? `•••• •••• ${member.kyc.id_last_four}` : '—'}</span>
              </div>
              <div>
                <span className="text-[var(--app-text-muted)] block">Verification Status:</span>
                <span className="text-emerald-400 font-semibold">{member.kyc.id_verified ? 'Verified' : 'Unverified'}</span>
              </div>
              <div>
                <span className="text-[var(--app-text-muted)] block">Blood Group:</span>
                <span className="font-semibold">{member.kyc.blood_group || '—'}</span>
              </div>
              <div>
                <span className="text-[var(--app-text-muted)] block">Emergency Contact:</span>
                <span>{member.kyc.emergency_contact_name || '—'} ({member.kyc.emergency_contact_phone || '—'})</span>
              </div>
              <div>
                <span className="text-[var(--app-text-muted)] block">Relationship:</span>
                <span>{member.kyc.emergency_contact_relation || '—'}</span>
              </div>
            </div>
          </GlassCard>
        </TabsContent>

        {/* TAB 4: Timeline */}
        <TabsContent value="timeline" className="space-y-4 pt-4">
          <GlassCard>
            <h3 className="font-semibold text-sm text-[var(--app-text-primary)] mb-4">Staff Notes & Interactions</h3>
            <form onSubmit={handleAddNote} className="space-y-3 mb-6">
              <input
                type="text"
                placeholder="Log a call, check-in note, or follow-up..."
                value={newNoteContent}
                onChange={(e) => setNewNoteContent(e.target.value)}
                className="w-full h-10 px-4 text-xs glass-input text-[var(--app-text-primary)] placeholder:text-[var(--app-text-muted)]"
              />
              <div className="flex justify-end">
                <Button type="submit" size="sm" variant="primary" icon={<Send className="w-3.5 h-3.5" />}>
                  Record Note
                </Button>
              </div>
            </form>

            <div className="space-y-3">
              {member.staff_notes.map((n) => (
                <div key={n.id} className="p-3.5 rounded-xl glass-input space-y-1 text-xs">
                  <div className="flex justify-between text-[0.6875rem] text-[var(--app-text-muted)]">
                    <span className="font-semibold text-[var(--aurora-1)]">{n.authorName} ({n.authorRole})</span>
                    <span>{formatDateTime(n.timestamp)}</span>
                  </div>
                  <p>{n.content}</p>
                </div>
              ))}
            </div>
          </GlassCard>
        </TabsContent>
      </Tabs>

      <RenewMemberModal
        member={member}
        open={renewModalOpen}
        onOpenChange={setRenewModalOpen}
        onUpdated={loadMember}
        onRenewed={loadMember}
      />

      <FreezeMemberModal
        member={member}
        open={freezeModalOpen}
        onOpenChange={setFreezeModalOpen}
        onUpdated={loadMember}
        onFrozen={loadMember}
      />

      <WhatsAppComposeModal
        isOpen={waModalOpen}
        onClose={() => setWaModalOpen(false)}
        recipient={{
          memberId: member.id,
          memberName: member.name,
          phone: member.phone,
          memberCode: member.member_code,
          planName: member.active_memberships[0]?.product_name,
          expiryDate: member.active_memberships[0]?.expiry_date || undefined,
        }}
      />

      <Modal
        open={!!resetTempPw}
        onOpenChange={(op) => !op && setResetTempPw(null)}
        title="Member Password Reset"
        description="One-time password generated. Share it directly with the member — they must change it on next login."
        size="sm"
      >
        {resetTempPw && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-xs">
              <p className="font-semibold text-white">{member.name}</p>
              <p className="font-mono text-[var(--muted)] mt-0.5">{member.member_code}</p>
            </div>
            <div className="p-4 rounded-xl bg-[#0B1224] border border-[#38BDF8]/35 text-center space-y-1.5">
              <span className="text-[10px] uppercase tracking-wider text-[#38BDF8] font-semibold block">
                One-Time Temporary Password
              </span>
              <p className="font-mono text-lg font-bold text-white tracking-wide select-all">
                {resetTempPw}
              </p>
            </div>
            <p className="text-[11px] text-[var(--ink-2)] leading-relaxed">
              All previous app sessions for {member.name} have been signed out. This temporary password stops working once they set their new password.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(resetTempPw)
                    setCopiedResetPw(true)
                    toast.success('Temporary password copied')
                    setTimeout(() => setCopiedResetPw(false), 2500)
                  } catch {
                    toast.info(`Copy manually: ${resetTempPw}`)
                  }
                }}
                icon={copiedResetPw ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              >
                {copiedResetPw ? 'Copied!' : 'Copy'}
              </Button>
              {member.phone && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="flex-1"
                  onClick={() => {
                    const digits = member.phone.replace(/\D/g, '')
                    const waDigits = digits.length === 10 ? `91${digits}` : digits
                    const msg = encodeURIComponent(
                      `Hi ${member.name}, your DNA 360 app password has been reset.\n\nLogin ID: ${member.member_code || member.email || member.phone}\nTemporary Password: ${resetTempPw}\n\nPlease sign in at https://dna360.in/login and set your new personal password.`
                    )
                    openExternalUrl(`https://wa.me/${waDigits}?text=${msg}`)
                  }}
                  icon={<MessageCircle className="w-3.5 h-3.5 text-[#25D366]" />}
                >
                  Send WhatsApp
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
