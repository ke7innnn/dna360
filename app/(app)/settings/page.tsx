'use client'

import React, { useState, useEffect } from 'react'
import {
  Building2, Radio, CreditCard, MessageSquare,
  ShieldCheck, Download, Save, Plus, Edit2,
  CheckCircle, RadioTower, Wifi, Server, Sparkles,
  Phone, Mail, Globe, MapPin, KeyRound, AlertTriangle,
  Upload, Clock, FileCheck, CheckCircle2, DoorOpen, RefreshCw, Copy, Lock,
} from 'lucide-react'
import Card from '@/components/app/ui/glass-card'
import StatTile from '@/components/app/ui/StatTile'
import Button from '@/components/app/ui/button'
import Input from '@/components/app/ui/input'
import Badge, { StatusPill } from '@/components/app/ui/badge'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/app/ui/tabs'
import PageHeader from '@/components/app/ui/PageHeader'
import {
  getProfile,
  saveProfile,
  getPendingConfig,
  savePendingConfig,
  getBankDetails,
  saveBankDetails,
  getNotificationsConfig,
  saveNotificationsConfig,
  getGoLiveBlockers,
  syncSettingsFromRemote,
} from '@/lib/settings'
import { executeGymexMigration, type GymexRawRow } from '@/lib/migration'
import { syncMembersFromRemote } from '@/lib/members'
import { openRazorpayCheckout } from '@/lib/razorpay'
import { getEsslConfig, saveEsslConfig, type EsslConfig } from '@/lib/essl'
import type {
  BusinessProfile,
  PendingConfig,
  BankDetails,
  NotificationGatewayConfig,
} from '@/types/settings'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

export default function SettingsPage() {
  const [activeTab, setActiveTab] = useState('profile')
  const [profile, setProfile] = useState<BusinessProfile>(getProfile())
  const [pendingConfig, setPendingConfig] = useState<PendingConfig>(getPendingConfig())
  const [bankDetails, setBankDetails] = useState<BankDetails>(getBankDetails())
  const [notifications, setNotifications] = useState<NotificationGatewayConfig>(getNotificationsConfig())
  const [esslConfig, setEsslConfig] = useState<EsslConfig>(getEsslConfig())
  const [esslTestingDoor, setEsslTestingDoor] = useState(false)
  const [esslSyncingMembers, setEsslSyncingMembers] = useState(false)
  const [esslSyncingStaff, setEsslSyncingStaff] = useState(false)
  const [esslCheckingStatus, setEsslCheckingStatus] = useState(false)
  const [admsStatus, setAdmsStatus] = useState<{
    online: boolean
    lastSeenAt: string | null
    secondsAgo: number | null
    ip: string | null
    totalPings: number
    pendingCommandsCount: number
  } | null>(null)
  const [whatsappChecking, setWhatsappChecking] = useState(false)
  const [whatsappStatus, setWhatsappStatus] = useState<{
    configured: boolean
    phoneNumberIdConfigured: boolean
    phoneNumberIdMasked: string | null
    accessTokenConfigured: boolean
    wabaIdConfigured: boolean
    webhookConfigured: boolean
    catalogCount: number
    liveCheck?: {
      ok: boolean
      errorCode?: number | string
      error?: string
      displayPhoneNumber?: string | null
      verifiedName?: string | null
      qualityRating?: string | null
      approvedCount?: number
      issueCount?: number
      templateCheckError?: string
      templateAudit?: Array<{
        id: string
        name: string
        metaTemplateName: string
        expectedLanguage: string
        expectedCategory: string
        expectedParams: number
        status: string
        metaLanguage?: string
        metaCategory?: string
      }>
    }
  } | null>(null)
  const [blockers, setBlockers] = useState<string[]>([])

  // Migration state
  const [migrationJson, setMigrationJson] = useState('')
  const [migrationReport, setMigrationReport] = useState<any>(null)
  const [isDryRun, setIsDryRun] = useState(true)
  const [testPaymentLoading, setTestPaymentLoading] = useState(false)
  const [prodSyncStatus, setProdSyncStatus] = useState<{
    csvCount: number
    totalDbMembers: number
    prodSyncedCount: number
    demoRemainingCount: number
    warnings: Array<{ srNo: number; name: string; field: string; value: string; issue: string }>
  } | null>(null)
  const [prodSyncing, setProdSyncing] = useState(false)
  const [replaceDemoOnSync, setReplaceDemoOnSync] = useState(true)
  const [queueDoorOnSync, setQueueDoorOnSync] = useState(true)
  const [prodSyncReport, setProdSyncReport] = useState<any>(null)

  const fetchProdSyncStatus = async () => {
    try {
      const res = await fetch('/api/members/sync-production', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        setProdSyncStatus(data)
      }
    } catch {
      // ignore non-owner / offline
    }
  }

  const handleSyncProductionMembers = async () => {
    setProdSyncing(true)
    try {
      const res = await fetch('/api/members/sync-production', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          replaceDemoMembers: replaceDemoOnSync,
          syncToDoor: queueDoorOnSync,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) {
        toast.error('Production Sync Failed', {
          description: data?.error || 'Could not import 678 members into database.',
        })
        return
      }
      setProdSyncReport(data)
      syncMembersFromRemote(true).catch(() => {})
      toast.success(`Imported ${data.upsertedMembers} Official Powai Members!`, {
        description: `${data.activeCount} active · ${data.expiringCount} expiring · ${data.graceCount} grace · ${data.inactiveCount} inactive${data.removedDemoMembers ? ` · Removed ${data.removedDemoMembers} demo rows` : ''}`,
      })
      fetchProdSyncStatus()
    } catch (err: any) {
      toast.error('Production sync error', { description: err?.message })
    } finally {
      setProdSyncing(false)
    }
  }

  const refreshData = () => {
    setProfile(getProfile())
    setPendingConfig(getPendingConfig())
    setBankDetails(getBankDetails())
    setNotifications(getNotificationsConfig())
    setEsslConfig(getEsslConfig())
    setBlockers(getGoLiveBlockers())
  }

  const fetchLiveAdmsStatus = async (showToast = false) => {
    setEsslCheckingStatus(true)
    try {
      const res = await fetch('/api/essl', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        if (data?.admsStatus) {
          setAdmsStatus(data.admsStatus)
          if (showToast) {
            if (data.admsStatus.online) {
              toast.success(`eSSL Door Online (${data.admsStatus.serialNumber})`, {
                description: `Last ping ${data.admsStatus.secondsAgo ?? 0}s ago · ${data.admsStatus.totalPings} total heartbeats`,
              })
            } else {
              toast.info(`Awaiting Door Ping (${data.admsStatus.serialNumber})`, {
                description: data.admsStatus.lastSeenAt
                  ? `Last seen ${new Date(data.admsStatus.lastSeenAt).toLocaleString('en-IN')}`
                  : 'Ensure Enable Domain Name = ON, Server Address = dna360.in, Enable Proxy Server = OFF on the door terminal.',
              })
            }
          }
        }
      }
    } catch {
      // ignore network error on background poll
    } finally {
      setEsslCheckingStatus(false)
    }
  }

  const fetchWhatsAppStatus = async (live = false, showToast = false) => {
    setWhatsappChecking(true)
    try {
      const res = await fetch(live ? '/api/whatsapp/status?live=1' : '/api/whatsapp/status', {
        cache: 'no-store',
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data) {
        setWhatsappStatus(data)
        if (showToast) {
          if (!data.configured) {
            toast.info('WhatsApp Not Configured on Server', {
              description: 'Set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN on Vercel.',
            })
          } else if (data.liveCheck?.ok) {
            toast.success('Meta WhatsApp API Verified', {
              description: `${data.liveCheck.displayPhoneNumber || 'Phone connected'} · ${
                typeof data.liveCheck.approvedCount === 'number'
                  ? `${data.liveCheck.approvedCount}/${data.catalogCount} templates approved`
                  : 'Credentials valid'
              }`,
            })
          } else if (data.liveCheck && !data.liveCheck.ok) {
            toast.error('Meta Token / Credential Error', {
              description: data.liveCheck.error || 'Meta Graph API rejected credentials.',
            })
          }
        }
      } else if (showToast) {
        toast.error('Unable to Check WhatsApp Status', {
          description: data?.error || `HTTP ${res.status}`,
        })
      }
    } catch (err: any) {
      if (showToast) {
        toast.error('WhatsApp Status Check Failed', {
          description: err?.message || 'Network error reaching /api/whatsapp/status',
        })
      }
    } finally {
      setWhatsappChecking(false)
    }
  }

  useEffect(() => {
    refreshData()
    syncSettingsFromRemote().then(() => refreshData())
    fetchLiveAdmsStatus(false)
    fetchWhatsAppStatus(false, false)
    const handleUpdate = () => refreshData()
    window.addEventListener('dna360_settings_updated', handleUpdate)
    return () => window.removeEventListener('dna360_settings_updated', handleUpdate)
  }, [])

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault()
    saveProfile(profile)
    toast.success('Business Profile & GSTIN Saved')
    refreshData()
  }

  const handleSavePendingConfig = (e: React.FormEvent) => {
    e.preventDefault()
    savePendingConfig(pendingConfig)
    toast.success('Club Policy & Lifecycle Configuration Saved')
    refreshData()
  }

  const handleSaveBankDetails = (e: React.FormEvent) => {
    e.preventDefault()
    saveBankDetails(bankDetails)
    toast.success('Bank Details for Invoice Footer Saved')
    refreshData()
  }

  const handleSaveEsslConfig = (e: React.FormEvent) => {
    e.preventDefault()
    saveEsslConfig(esslConfig)
    toast.success('eSSL x 2008 Door Configuration Saved', {
      description: `Primary Device: ${esslConfig.deviceCode} (${esslConfig.locationCode})`,
    })
    refreshData()
  }

  const handleTestEsslDoorUnlock = async () => {
    setEsslTestingDoor(true)
    try {
      saveEsslConfig(esslConfig)
      const res = await fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'UNLOCK_DOOR',
          deviceCode: esslConfig.deviceCode,
          configOverride: esslConfig,
        }),
      })
      const data = await res.json()
      if (res.ok && data.doorOnline && data.admsCommandId) {
        toast.success(`Door Unlock Pulse Sent (${esslConfig.deviceCode})`, {
          description: `ADMS Command #${data.admsCommandId} queued — door unlocks on next 2s heartbeat.`,
        })
      } else if (res.ok && data.doorOnline && data.mode === 'LIVE_SOAP') {
        toast.success(`Door Unlock Pulse Sent (${esslConfig.deviceCode})`, {
          description: data.soap?.resultText || 'Live SOAP unlock dispatched.',
        })
      } else if (!data.doorOnline) {
        toast.error(`eSSL Door Offline (${esslConfig.deviceCode})`, {
          description: 'No recent ADMS heartbeat (>90s). Command was not queued to prevent delayed unattended unlock.',
        })
      } else {
        toast.error('Door Unlock Command Returned Warning', {
          description: data.soap?.error || data.error || 'Verify door connection & settings.',
        })
      }
    } catch (err: any) {
      toast.error('Failed to contact eSSL controller', {
        description: err?.message,
      })
    } finally {
      setEsslTestingDoor(false)
    }
  }

  const handleSyncAllMembersToEssl = async () => {
    setEsslSyncingMembers(true)
    try {
      saveEsslConfig(esslConfig)
      const res = await fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SYNC_ALL_MEMBERS',
          configOverride: esslConfig,
        }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        const updated = { ...esslConfig, lastSyncAt: data.lastSyncAt }
        saveEsslConfig(updated)
        setEsslConfig(updated)
        toast.success(`Synced ${data.syncedCount} Active Members${data.syncedStaffCount ? ` + ${data.syncedStaffCount} Staff` : ''} to eSSL Door`, {
          description: 'Active members & production employees queued for Powai eSSL x 2008 terminal.',
        })
      } else {
        toast.error('Member Sync Error', {
          description: data.error || 'Could not sync member expiry dates.',
        })
      }
    } catch (err: any) {
      toast.error('Sync request failed', { description: err?.message })
    } finally {
      setEsslSyncingMembers(false)
    }
  }

  const handleSyncAllStaffToEssl = async () => {
    setEsslSyncingStaff(true)
    try {
      saveEsslConfig(esslConfig)
      const res = await fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SYNC_ALL_STAFF',
          configOverride: esslConfig,
        }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        toast.success(`Queued ${data.syncedCount} Employees to eSSL Door`, {
          description: `PINs 9001–9032 synced to ${esslConfig.deviceCode}.`,
        })
      } else {
        toast.error('Employee Sync Error', {
          description: data.error || 'Could not sync production employee roster.',
        })
      }
    } catch (err: any) {
      toast.error('Employee sync failed', { description: err?.message })
    } finally {
      setEsslSyncingStaff(false)
    }
  }

  const handleRunMigration = (dryRunMode: boolean = isDryRun) => {
    if (!migrationJson.trim()) {
      toast.error('Please paste valid Gymex JSON rows before running migration.')
      return
    }
    try {
      const parsed: GymexRawRow[] = JSON.parse(migrationJson)
      if (!Array.isArray(parsed) || parsed.length === 0) {
        toast.error('Migration payload must be a non-empty JSON array.')
        return
      }

      const rep = executeGymexMigration(parsed, dryRunMode)
      setMigrationReport(rep)
      if (dryRunMode) {
        toast.info(`Dry Run Completed: ${rep.validRows} valid rows evaluated.`)
      } else {
        toast.success(`Migration Committed: ${rep.membersCreated} members imported.`)
      }
    } catch (err: any) {
      toast.error(`Invalid JSON data: ${err.message}`)
    }
  }

  const handleTestRazorpayPayment = async () => {
    setTestPaymentLoading(true)
    try {
      // 1. Create a ₹1 live verification test order (100 paise)
      const res = await fetch('/api/razorpay/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isTest: true,
          receipt: `rcpt_live_test_${Date.now()}`,
          notes: {
            description: 'Live Gateway ₹1 Verification Test',
            tester: profile.legalEntityName,
          },
        }),
      })

      const data = await res.json()
      if (!res.ok || !data.orderId) {
        throw new Error(data.error || 'Failed to initialize test payment order.')
      }

      // 2. Launch Razorpay live checkout modal (using server-returned keyId)
      await openRazorpayCheckout({
        orderId: data.orderId,
        keyId: data.keyId,
        amountMinor: 100,
        name: 'DNA 360 Fitness',
        description: 'Gateway Live ₹1 Connectivity Verification',
        prefill: {
          name: profile.legalEntityName,
          email: profile.email,
          contact: profile.phone,
        },
        onSuccess: async (paymentData) => {
          try {
            const vRes = await fetch('/api/razorpay/verify-payment', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                orderId: paymentData.razorpay_order_id,
                paymentId: paymentData.razorpay_payment_id,
                signature: paymentData.razorpay_signature,
              }),
            })
            const vData = await vRes.json().catch(() => ({}))
            if (!vRes.ok || !vData.verified) {
              toast.error('Gateway Verification Failed', {
                description: vData?.error || 'Signature could not be verified server-side.',
              })
              return
            }
            toast.success('Live Payment Completed & Verified!', {
              description: `Razorpay Payment ID: ${paymentData.razorpay_payment_id}. Signature verified server-side.`,
            })
          } catch (vErr: any) {
            toast.error('Verification Error', {
              description: vErr?.message || 'Unable to verify payment signature.',
            })
          } finally {
            setTestPaymentLoading(false)
          }
        },
        onDismiss: () => {
          setTestPaymentLoading(false)
          toast.info('Test checkout modal dismissed')
        },
      })
    } catch (err: any) {
      console.error('Test payment failed:', err)
      setTestPaymentLoading(false)
      toast.error('Payment Test Error', {
        description: err.message || 'Unable to launch Razorpay checkout modal.',
      })
    }
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto select-none">
      {/* 1. Header */}
      <PageHeader
        eyebrow="ADMINISTRATION · MASTER CONFIG"
        title="Club Settings"
        description="Business legal entity, GSTIN registration, bank accounts, turnstile device endpoints, WhatsApp API, and data migration."
      />

      {blockers.length > 0 && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3 text-xs font-ui text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-300">
              {blockers.length} Go-Live Configuration Item{blockers.length > 1 ? 's' : ''} Pending
            </p>
            <ul className="list-disc list-inside text-amber-200/80 space-y-0.5">
              {blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* 2. Settings Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex flex-wrap sm:flex-nowrap w-full overflow-x-auto h-auto min-h-10 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--r-sm)] p-1">
          <TabsTrigger value="profile" className="shrink-0">Business & GSTIN</TabsTrigger>
          <TabsTrigger value="policies" className="shrink-0">Rules & Lifecycles</TabsTrigger>
          <TabsTrigger value="bank" className="shrink-0">Bank Accounts</TabsTrigger>
          <TabsTrigger value="gateways" className="shrink-0">API & Gateways</TabsTrigger>
          <TabsTrigger value="migration" className="shrink-0">Data Migration</TabsTrigger>
        </TabsList>

        {/* TAB 1: Business Profile & GSTIN */}
        <TabsContent value="profile" className="pt-4">
          <Card className="p-6">
            <form onSubmit={handleSaveProfile} className="space-y-5">
              <div className="border-b border-[var(--line)] pb-4">
                <h3 className="font-display text-base font-semibold text-[var(--ink)]">
                  Business Legal Entity & Tax Information
                </h3>
                <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                  Appears on all member tax invoices, receipts, and GSTR-1 filings.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label="Legal Business / Entity Name"
                  value={profile.legalEntityName || profile.legalName || ''}
                  onChange={(e) =>
                    setProfile({ ...profile, legalEntityName: e.target.value, legalName: e.target.value })
                  }
                  required
                />
                <Input
                  label="Brand / Trading Name"
                  value={profile.clubName || profile.brandName || ''}
                  onChange={(e) =>
                    setProfile({ ...profile, clubName: e.target.value, brandName: e.target.value })
                  }
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Input
                  label="GSTIN (15-Character Pan-India)"
                  value={profile.gstin}
                  onChange={(e) => setProfile({ ...profile, gstin: e.target.value })}
                  required
                />
                <Input
                  label="State & State Code"
                  value={profile.stateCode}
                  onChange={(e) => setProfile({ ...profile, stateCode: e.target.value })}
                  required
                />
                <Input
                  label="PAN Number"
                  value={profile.pan}
                  onChange={(e) => setProfile({ ...profile, pan: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label="Club Location Address"
                  value={profile.address}
                  onChange={(e) => setProfile({ ...profile, address: e.target.value })}
                  required
                />
                <Input
                  label="Support Email / Invoicing Desk"
                  value={profile.email}
                  onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                  required
                />
              </div>

              <div className="flex justify-end pt-3 border-t border-[var(--line)]">
                <Button type="submit" variant="primary" size="md" icon={<Save className="w-3.5 h-3.5" />}>
                  Save business profile
                </Button>
              </div>
            </form>
          </Card>
        </TabsContent>

        {/* TAB 2: Rules & Lifecycle */}
        <TabsContent value="policies" className="pt-4">
          <Card className="p-6">
            <form onSubmit={handleSavePendingConfig} className="space-y-5">
              <div className="border-b border-[var(--line)] pb-4">
                <h3 className="font-display text-base font-semibold text-[var(--ink)]">
                  Membership Lifecycle & Grace Periods
                </h3>
                <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                  Configure turnstile grace window, freeze allowances, and session carryover policies.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Input
                  label="Turnstile Grace Period (Days)"
                  type="number"
                  value={pendingConfig.grace_period_days ?? pendingConfig.gracePeriodDays ?? 7}
                  onChange={(e) => {
                    const val = parseInt(e.target.value, 10) || 0
                    setPendingConfig({ ...pendingConfig, grace_period_days: val, gracePeriodDays: val })
                  }}
                  hint="Members can scan for X days after expiry before being blocked."
                />
                <Input
                  label="Max Freeze Days Allowed / Year"
                  type="number"
                  value={pendingConfig.maxFreezeDaysPerYear ?? 30}
                  onChange={(e) => setPendingConfig({ ...pendingConfig, maxFreezeDaysPerYear: parseInt(e.target.value, 10) || 30 })}
                  hint="Maximum cumulative hold per annual plan."
                />
                <Input
                  label="Complimentary Assessment Window"
                  type="number"
                  value={pendingConfig.complimentaryWindowDays ?? 60}
                  onChange={(e) => setPendingConfig({ ...pendingConfig, complimentaryWindowDays: parseInt(e.target.value, 10) || 60 })}
                  hint="Validity for initial fitness assessment & massage."
                />
              </div>

              <div className="pt-3 border-t border-[var(--line)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <Input
                  label="Starting Invoice Number"
                  type="number"
                  placeholder="e.g. 1001"
                  value={pendingConfig.starting_invoice_number ?? ''}
                  onChange={(e) =>
                    setPendingConfig({
                      ...pendingConfig,
                      starting_invoice_number: e.target.value ? parseInt(e.target.value, 10) : null,
                    })
                  }
                  hint="DNA/YYYY-YY/XXXX sequence start"
                />
                <Input
                  label="Reformer Pilates Bed Capacity"
                  type="number"
                  placeholder="e.g. 6"
                  value={pendingConfig.reformer_capacity ?? ''}
                  onChange={(e) =>
                    setPendingConfig({
                      ...pendingConfig,
                      reformer_capacity: e.target.value ? parseInt(e.target.value, 10) : null,
                    })
                  }
                  hint="Max beds per Pilates studio slot"
                />
                <div className="space-y-1.5">
                  <label className="text-xs font-ui font-semibold text-[var(--ink-2)] block">
                    PT Commission Basis
                  </label>
                  <select
                    value={pendingConfig.pt_commission_basis || ''}
                    onChange={(e) =>
                      setPendingConfig({
                        ...pendingConfig,
                        pt_commission_basis: (e.target.value || null) as PendingConfig['pt_commission_basis'],
                      })
                    }
                    className="w-full h-10 bg-[var(--surface-2)] border border-[var(--line)] text-[var(--ink)] text-xs rounded-lg px-3 focus:outline-none"
                  >
                    <option value="">Select basis...</option>
                    <option value="gross">Gross (List Price)</option>
                    <option value="net_of_gst">Net of GST</option>
                    <option value="post_discount">Post Discount</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-ui font-semibold text-[var(--ink-2)] block">
                    PT Commission Trigger
                  </label>
                  <select
                    value={pendingConfig.pt_commission_trigger || ''}
                    onChange={(e) =>
                      setPendingConfig({
                        ...pendingConfig,
                        pt_commission_trigger: (e.target.value || null) as PendingConfig['pt_commission_trigger'],
                      })
                    }
                    className="w-full h-10 bg-[var(--surface-2)] border border-[var(--line)] text-[var(--ink)] text-xs rounded-lg px-3 focus:outline-none"
                  >
                    <option value="">Select trigger...</option>
                    <option value="on_sale">On Package Sale</option>
                    <option value="on_delivery">On Session Delivery</option>
                  </select>
                </div>

                <Input
                  label="PT Commission Percentage (%)"
                  type="number"
                  min={0}
                  max={100}
                  value={String(pendingConfig.pt_commission_pct ?? 40)}
                  onChange={(e) =>
                    setPendingConfig({
                      ...pendingConfig,
                      pt_commission_pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                    })
                  }
                  hint="Applied by PT Commission Ledger server-side"
                />
              </div>

              <div className="flex justify-end pt-3 border-t border-[var(--line)]">
                <Button type="submit" variant="primary" size="md" icon={<Save className="w-3.5 h-3.5" />}>
                  Save lifecycle policies
                </Button>
              </div>
            </form>
          </Card>
        </TabsContent>

        {/* TAB 3: Bank Details */}
        <TabsContent value="bank" className="pt-4">
          <Card className="p-6">
            <form onSubmit={handleSaveBankDetails} className="space-y-5">
              <div className="border-b border-[var(--line)] pb-4">
                <h3 className="font-display text-base font-semibold text-[var(--ink)]">
                  Designated Bank Account for Invoices
                </h3>
                <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                  Printed on tax invoice PDFs for NEFT/RTGS wire transfers.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label="Beneficiary Account Name"
                  value={bankDetails.beneficiaryName || profile.legalEntityName || ''}
                  onChange={(e) => setBankDetails({ ...bankDetails, beneficiaryName: e.target.value })}
                  required
                />
                <Input
                  label="Bank Name"
                  value={bankDetails.bankName || ''}
                  onChange={(e) => setBankDetails({ ...bankDetails, bankName: e.target.value })}
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Input
                  label="Current Account Number"
                  value={bankDetails.accountNumber || ''}
                  onChange={(e) => setBankDetails({ ...bankDetails, accountNumber: e.target.value })}
                  required
                />
                <Input
                  label="IFSC Code"
                  value={bankDetails.ifscCode || bankDetails.ifsc || ''}
                  onChange={(e) =>
                    setBankDetails({ ...bankDetails, ifscCode: e.target.value, ifsc: e.target.value })
                  }
                  required
                />
                <Input
                  label="Branch Name"
                  value={bankDetails.branchName || ''}
                  onChange={(e) => setBankDetails({ ...bankDetails, branchName: e.target.value })}
                  placeholder="e.g. Hiranandani Gardens, Powai"
                />
              </div>

              <div className="flex justify-end pt-3 border-t border-[var(--line)]">
                <Button type="submit" variant="primary" size="md" icon={<Save className="w-3.5 h-3.5" />}>
                  Save bank details
                </Button>
              </div>
            </form>
          </Card>
        </TabsContent>

        {/* TAB 4: Gateways */}
        <TabsContent value="gateways" className="pt-4">
          <Card className="p-6 space-y-4">
            <div className="border-b border-[var(--line)] pb-4">
              <h3 className="font-display text-base font-semibold text-[var(--ink)]">
                Notification Gateways & Turnstile Devices
              </h3>
              <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                Status of connected hardware devices and communication APIs.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--aurora-1)]/40 space-y-2 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="font-ui font-semibold text-xs text-[var(--ink)]">Razorpay Payment Gateway</span>
                  <Badge status="ok" size="sm">Live Mode</Badge>
                </div>
                <p className="font-ui text-xs text-[var(--muted)]">Key: <code className="text-[10px] font-mono text-[var(--aurora-1)]">rzp_live_TYHC...</code>. Real-time UPI QR, Cards, and NetBanking.</p>
                <div className="pt-2">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={testPaymentLoading}
                    onClick={handleTestRazorpayPayment}
                    icon={<CreditCard className="w-3.5 h-3.5" />}
                  >
                    Test ₹1 Live Checkout
                  </Button>
                </div>
              </div>

              <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--line)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-ui font-semibold text-xs text-[var(--ink)]">WhatsApp Business API</span>
                  {whatsappStatus?.liveCheck?.ok ? (
                    <Badge status="ok" size="sm">Meta API Verified</Badge>
                  ) : whatsappStatus?.liveCheck && !whatsappStatus.liveCheck.ok ? (
                    <Badge status="bad" size="sm">Token Error</Badge>
                  ) : whatsappStatus?.configured ? (
                    <Badge status="pending" size="sm">Env Configured</Badge>
                  ) : (
                    <Badge status="warn" size="sm">Not Configured</Badge>
                  )}
                </div>
                <p className="font-ui text-xs text-[var(--muted)]">
                  {whatsappStatus?.liveCheck?.ok
                    ? `${whatsappStatus.liveCheck.verifiedName || 'DNA 360'} · ${whatsappStatus.liveCheck.displayPhoneNumber || ''}${
                        typeof whatsappStatus.liveCheck.approvedCount === 'number'
                          ? ` · ${whatsappStatus.liveCheck.approvedCount}/${whatsappStatus.catalogCount} Templates Approved`
                          : ''
                      }`
                    : whatsappStatus?.liveCheck && !whatsappStatus.liveCheck.ok
                    ? whatsappStatus.liveCheck.error
                    : whatsappStatus?.configured
                    ? `Phone ID ${whatsappStatus.phoneNumberIdMasked || 'set'} · Run live check to verify token & templates.`
                    : 'Missing WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN on server (simulation mode).'}
                </p>
                {whatsappStatus?.liveCheck?.templateCheckError && (
                  <p className="font-ui text-[11px] text-amber-300">
                    Template check warning: {whatsappStatus.liveCheck.templateCheckError}
                  </p>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={whatsappChecking}
                  onClick={() => fetchWhatsAppStatus(true, true)}
                  icon={<RefreshCw className="w-3.5 h-3.5" />}
                >
                  Verify Live Meta &amp; 11 Templates
                </Button>
                {whatsappStatus?.liveCheck?.templateAudit && whatsappStatus.liveCheck.templateAudit.length > 0 && (
                  <div className="pt-2 border-t border-[var(--line)] grid grid-cols-1 gap-1.5 max-h-60 overflow-y-auto">
                    {whatsappStatus.liveCheck.templateAudit.map((tpl) => {
                      const statusType =
                        tpl.status === 'APPROVED'
                          ? 'ok'
                          : tpl.status === 'PENDING' || tpl.status === 'LANGUAGE_MISMATCH' || tpl.status === 'IN_APPEAL'
                          ? 'warn'
                          : 'bad'
                      return (
                        <div
                          key={tpl.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--surface)] border border-[var(--line)] text-[11px]"
                        >
                          <div className="min-w-0">
                            <p className="font-mono text-[10.5px] text-[var(--ink)] truncate">
                              {tpl.metaTemplateName}
                            </p>
                            <p className="font-ui text-[10px] text-[var(--muted)]">
                              lang: {tpl.expectedLanguage}
                              {tpl.metaLanguage && tpl.metaLanguage !== tpl.expectedLanguage
                                ? ` (Meta: ${tpl.metaLanguage})`
                                : ''}
                            </p>
                          </div>
                          <Badge status={statusType} size="sm">
                            {tpl.status}
                          </Badge>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--line)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-ui font-semibold text-xs text-[var(--ink)]">SMS Gateway (DLT)</span>
                  <Badge status={notifications.dltEntityId && notifications.dltSenderId ? 'pending' : 'warn'} size="sm">
                    {notifications.dltEntityId && notifications.dltSenderId ? 'ID Saved' : 'Not Configured'}
                  </Badge>
                </div>
                <p className="font-ui text-xs text-[var(--muted)]">
                  {notifications.dltEntityId && notifications.dltSenderId
                    ? `DLT Entity ${notifications.dltEntityId} · Adapter awaiting live SMS provider wiring.`
                    : 'TRAI DLT entity & sender ID pending — SMS adapter is currently disabled.'}
                </p>
              </div>

              <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--aurora-1)]/40 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-ui font-semibold text-xs text-[var(--ink)]">eSSL x 2008 ADMS Door</span>
                  <Badge status={admsStatus?.online ? 'ok' : 'warn'} size="sm">
                    {admsStatus?.online ? 'Live Online' : 'Awaiting Ping'}
                  </Badge>
                </div>
                <p className="font-ui text-xs text-[var(--muted)]">
                  SN: <code className="text-[10px] font-mono text-[var(--aurora-1)]">{esslConfig.deviceCode}</code>
                  {admsStatus?.lastSeenAt
                    ? ` · Last ping ${admsStatus.secondsAgo ?? 0}s ago (${admsStatus.pendingCommandsCount} queued)`
                    : ' · Direct Cloud ADMS (dna360.in) · Turn Proxy OFF on terminal.'}
                </p>
              </div>
            </div>

            {/* Dedicated eSSL eBioServer-New Configuration & Live Control Panel */}
            <form onSubmit={handleSaveEsslConfig} className="mt-6 pt-6 border-t border-[var(--line)] space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-display text-sm font-semibold text-[var(--ink)]">
                      eSSL x 2008 Direct Cloud ADMS &amp; eBioServer Door Controller
                    </h4>
                    <Badge status={admsStatus?.online ? 'ok' : 'warn'} size="sm">
                      {admsStatus?.online ? `ADMS Online (${admsStatus.secondsAgo ?? 0}s ago)` : 'ADMS Ready'}
                    </Badge>
                  </div>
                  <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                    Zero-PC Cloud ADMS (<code className="text-[11px] font-mono text-[var(--ink-2)]">dna360.in/iclock/*</code>) + SOAP fallback. Door commands persist in PostgreSQL for guaranteed delivery.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={esslCheckingStatus}
                    onClick={() => fetchLiveAdmsStatus(true)}
                    icon={<RefreshCw className="w-3.5 h-3.5" />}
                  >
                    Check Door Ping
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={esslTestingDoor}
                    onClick={handleTestEsslDoorUnlock}
                    icon={<DoorOpen className="w-3.5 h-3.5" />}
                  >
                    Test Door Unlock Pulse
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={esslSyncingMembers}
                    onClick={handleSyncAllMembersToEssl}
                    icon={<RefreshCw className="w-3.5 h-3.5" />}
                  >
                    Sync Active Members to Door
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={esslSyncingStaff}
                    onClick={handleSyncAllStaffToEssl}
                    icon={<RefreshCw className="w-3.5 h-3.5" />}
                  >
                    Sync 32 Employees to Door
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <Input
                  label="eBioServer Webservice.asmx URL"
                  value={esslConfig.serverUrl}
                  onChange={(e) => setEsslConfig({ ...esslConfig, serverUrl: e.target.value })}
                  placeholder="http://203.192.x.x:80/eBioserverNew/Webservice.asmx"
                  hint="Public IP/Domain of Windows IIS running eSSL eBioServer-New"
                />
                <Input
                  label="eBioServer API UserName"
                  value={esslConfig.username}
                  onChange={(e) => setEsslConfig({ ...esslConfig, username: e.target.value })}
                  placeholder="admin"
                />
                <Input
                  label="eBioServer API Password"
                  type="password"
                  value={esslConfig.password}
                  onChange={(e) => setEsslConfig({ ...esslConfig, password: e.target.value })}
                  placeholder="Enter eBioServer Webservice Password"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Input
                  label="Main Door Device Serial (eSSL x 2008)"
                  value={esslConfig.deviceCode}
                  onChange={(e) => setEsslConfig({ ...esslConfig, deviceCode: e.target.value })}
                  placeholder="SDE7261100390"
                  hint="eSSL x 2008 · Push Ver 3.1.6S · MAC 00:17:61:06:e0:56"
                />
                <Input
                  label="Secondary Gate Serial (Optional)"
                  value={esslConfig.secondaryDeviceCode || ''}
                  onChange={(e) => setEsslConfig({ ...esslConfig, secondaryDeviceCode: e.target.value })}
                  placeholder="ESSL_POWAI_STEAM_02"
                  hint="Steam / Locker room controller serial"
                />
                <Input
                  label="eBioServer Location Code"
                  value={esslConfig.locationCode}
                  onChange={(e) => setEsslConfig({ ...esslConfig, locationCode: e.target.value })}
                  placeholder="POWAI"
                  hint="Matches EmployeeLocation in eBioServer"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-[var(--r-md)] bg-[var(--bg-elev)] border border-[var(--line)]">
                <div>
                  <label className="font-data text-[10.5px] uppercase tracking-[0.16em] font-medium text-[var(--muted)] block mb-1.5">
                    Inbound Real-Time Webhook URL (Give this to eSSL Engineer)
                  </label>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded-[var(--r-sm)] bg-[var(--surface)] border border-[var(--line)] font-mono text-xs text-[var(--aurora-1)] select-all overflow-x-auto">
                      https://www.dna360.in/api/webhooks/essl
                    </code>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        navigator.clipboard?.writeText('https://www.dna360.in/api/webhooks/essl')
                        toast.success('eSSL Webhook URL copied to clipboard')
                      }}
                      icon={<Copy className="w-3.5 h-3.5" />}
                    >
                      Copy
                    </Button>
                  </div>
                  <p className="font-ui text-[11px] text-[var(--muted)] mt-1.5">
                    Paste this URL in eBioServer-New → Webhook Settings. Every door scan pushes here in real time, verifies the member, logs attendance, and fires <code className="font-mono">DeviceCommand_UnlockDoor</code>.
                  </p>
                </div>

                <div>
                  <Input
                    label="Webhook Shared Secret / AES-256 Key"
                    value={esslConfig.webhookSecret}
                    onChange={(e) => setEsslConfig({ ...esslConfig, webhookSecret: e.target.value })}
                    hint="Pass via header x-essl-secret, ?secret= query param, or AES-256 encryption key."
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="font-data text-[11px] text-[var(--muted)]">
                  {esslConfig.lastSyncAt
                    ? `Last Member Roster Sync: ${new Date(esslConfig.lastSyncAt).toLocaleString('en-IN')}`
                    : 'Auto-Sync enabled on Member Onboarding, Renewal, Freeze & QR Check-In'}
                </span>
                <Button type="submit" variant="primary" size="md" icon={<Save className="w-3.5 h-3.5" />}>
                  Save eSSL Door Config
                </Button>
              </div>
            </form>
          </Card>
        </TabsContent>

        {/* TAB 5: Migration */}
        <TabsContent value="migration" className="pt-4 space-y-5">
          {/* Official 678 Powai Production Members Sync */}
          <Card className="p-6 space-y-4 border border-[var(--aurora-1)]/35">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-display text-base font-semibold text-[var(--ink)]">
                    Official Powai Members Import (678 Real Members)
                  </h3>
                  <Badge status="ok" size="sm">Members data.csv</Badge>
                </div>
                <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                  Imports all 678 verified members (<code className="font-mono">DNA-POW-0001</code> to <code className="font-mono">0678</code>, eSSL PINs <code className="font-mono">1–678</code>, 48 corporate GSTINs, zero overlap with staff PINs <code className="font-mono">9001–9032</code>). Re-running is safe and never overwrites check-ins, streaks, or saved passwords.
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={fetchProdSyncStatus}
                icon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Check DB Status
              </Button>
            </div>

            {prodSyncStatus && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-[var(--r-sm)] bg-[var(--surface-2)] border border-[var(--line)]">
                  <span className="text-[var(--muted)] block text-[10px] uppercase tracking-wider">CSV Ready</span>
                  <span className="font-mono font-bold text-base text-white">{prodSyncStatus.csvCount}</span>
                </div>
                <div className="p-3 rounded-[var(--r-sm)] bg-[var(--surface-2)] border border-[var(--line)]">
                  <span className="text-[var(--muted)] block text-[10px] uppercase tracking-wider">Total in DB</span>
                  <span className="font-mono font-bold text-base text-white">{prodSyncStatus.totalDbMembers}</span>
                </div>
                <div className="p-3 rounded-[var(--r-sm)] bg-[var(--surface-2)] border border-[var(--line)]">
                  <span className="text-[var(--muted)] block text-[10px] uppercase tracking-wider">Real Synced</span>
                  <span className="font-mono font-bold text-base text-[#34D399]">{prodSyncStatus.prodSyncedCount}</span>
                </div>
                <div className="p-3 rounded-[var(--r-sm)] bg-[var(--surface-2)] border border-[var(--line)]">
                  <span className="text-[var(--muted)] block text-[10px] uppercase tracking-wider">Demo Rows Left</span>
                  <span className="font-mono font-bold text-base text-[#FBBF24]">{prodSyncStatus.demoRemainingCount}</span>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center gap-4 text-xs text-[var(--ink-2)]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceDemoOnSync}
                  onChange={(e) => setReplaceDemoOnSync(e.target.checked)}
                  className="accent-[#3B82F6]"
                />
                <span>Remove untouched demo seed members (keeps any member with real invoices)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={queueDoorOnSync}
                  onChange={(e) => setQueueDoorOnSync(e.target.checked)}
                  className="accent-[#3B82F6]"
                />
                <span>Also queue all 678 members + 32 employees to eSSL door</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="primary"
                size="md"
                loading={prodSyncing}
                onClick={handleSyncProductionMembers}
                icon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Import 678 Real Members into Database
              </Button>
            </div>

            {prodSyncReport && (
              <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-emerald-500/30 font-data text-xs space-y-1">
                <span className="font-bold text-[#34D399]">Official Sync Completed:</span>
                <p>Upserted: {prodSyncReport.upsertedMembers} members &amp; {prodSyncReport.upsertedMemberships} memberships</p>
                <p>Status: {prodSyncReport.activeCount} active · {prodSyncReport.expiringCount} expiring soon · {prodSyncReport.graceCount} grace · {prodSyncReport.inactiveCount} expired</p>
                <p>Demo Seed Rows Removed: {prodSyncReport.removedDemoMembers}</p>
                {prodSyncReport.doorQueuedCount > 0 && (
                  <p>Queued to eSSL Door: {prodSyncReport.doorQueuedCount} members + {prodSyncReport.staffDoorQueuedCount} staff</p>
                )}
              </div>
            )}

            <div className="p-3.5 rounded-[var(--r-sm)] bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 space-y-1">
              <p className="font-semibold">3 phone numbers in CSV to verify with front desk (imported safely, flagged for WhatsApp/OTP):</p>
              <p>• SR 72 — PHYSIOCELL Corporate (<code>1234567810</code> placeholder)</p>
              <p>• SR 568 — Jasmeher Arora (<code>97695 0605</code> — only 9 digits)</p>
              <p>• SR 604 — Catherine (<code>982130052</code> — only 9 digits)</p>
              <p className="text-amber-300/80 pt-0.5">13 placeholder/2026 DOB typos were also cleaned to blank so birthday reminders stay accurate.</p>
            </div>
          </Card>

          <Card className="p-6 space-y-4">
            <div className="border-b border-[var(--line)] pb-4">
              <h3 className="font-display text-base font-semibold text-[var(--ink)]">
                Gymex Legacy Data Migration Engine
              </h3>
              <p className="font-ui text-xs text-[var(--muted)] mt-0.5">
                Bulk importer with schema transformation, tax back-calculation, and duplicate resolution.
              </p>
            </div>

            <div className="space-y-3">
              <label className="font-data text-[10.5px] uppercase tracking-[0.16em] font-medium text-[var(--muted)]">
                Paste Gymex CSV/JSON Export Dump
              </label>
              <textarea
                value={migrationJson}
                onChange={(e) => setMigrationJson(e.target.value)}
                placeholder='[{"first_name": "Rohit", "last_name": "Verma", "mobile": "9820088111", "package_name": "Annual Gym", "base_cost": 41428.57}]'
                rows={5}
                className="w-full p-3 font-data text-xs rounded-[var(--r-sm)] bg-[var(--bg-elev)] border border-[var(--line)] text-[var(--ink)] placeholder:text-[var(--muted-2)] outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setIsDryRun(true)
                  handleRunMigration(true)
                }}
              >
                Run dry-run simulation
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  setIsDryRun(false)
                  handleRunMigration(false)
                }}
              >
                Commit data migration
              </Button>
            </div>

            {migrationReport && (
              <div className="p-4 rounded-[var(--r-md)] bg-[var(--surface-2)] border border-[var(--line)] font-data text-xs space-y-1">
                <span className="font-bold text-[var(--green)]">Migration Report Summary:</span>
                <p>Valid Rows Evaluated: {migrationReport.validRows}</p>
                <p>Members Created: {migrationReport.membersCreated}</p>
                <p>Errors / Skipped: {migrationReport.errors?.length || 0}</p>
              </div>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
