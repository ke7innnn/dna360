'use client'

import React, { useState, useEffect } from 'react'
import { Calendar, User, Users, CheckCircle, AlertTriangle, Clock } from 'lucide-react'
import { Modal } from '@/components/app/ui/modal'
import { Button } from '@/components/app/ui/button'
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/app/ui/select'
import { useAuth } from '@/context/AuthContext'
import { getStoredMembers } from '@/lib/members'
import type { ClassSession } from '@/types/class'
import { toast } from '@/components/app/ui/toast'
import { cn } from '@/lib/utils'

export default function BookClassModal({
  session,
  sessions = [],
  open,
  onOpenChange,
  onBookingCreated,
  onBooked,
}: {
  session: ClassSession | null
  sessions?: ClassSession[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onBookingCreated?: () => void
  onBooked?: () => void
}) {
  const { user } = useAuth()
  const [membersTick, setMembersTick] = useState(0)
  useEffect(() => {
    const onMembersUpdated = () => setMembersTick((t) => t + 1)
    window.addEventListener('dna360_members_updated', onMembersUpdated)
    return () => window.removeEventListener('dna360_members_updated', onMembersUpdated)
  }, [])
  const members = React.useMemo(
    () => getStoredMembers().filter((m) => !m.blacklisted),
    [membersTick, open]
  )
  const [selectedSessionId, setSelectedSessionId] = useState<string>(session?.id || sessions[0]?.id || '')
  const [selectedMemberId, setSelectedMemberId] = useState<string>(members[0]?.id || '')
  const [useAdjustmentCredit, setUseAdjustmentCredit] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (members.length > 0 && !members.some((m) => m.id === selectedMemberId)) {
      setSelectedMemberId(members[0].id)
    }
  }, [members, selectedMemberId])

  useEffect(() => {
    if (session?.id) {
      setSelectedSessionId(session.id)
    } else if (!selectedSessionId && sessions[0]?.id) {
      setSelectedSessionId(sessions[0].id)
    }
  }, [session?.id, open, sessions, selectedSessionId])

  const selectedSession = sessions.find((s) => s.id === selectedSessionId) || session
  const selectedMember = members.find((m) => m.id === selectedMemberId)
  const capacity = selectedSession?.capacity ?? 10
  const isFull = selectedSession ? selectedSession.bookedCount >= capacity : false

  const isPilates = selectedSession?.category === 'reformer_pilates' || selectedSession?.category === 'reformer_pilates_pt'

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedSession || !selectedMemberId) return

    setLoading(true)
    try {
      const apiRes = await fetch('/api/classes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'BOOK',
          sessionId: selectedSession.id,
          memberId: selectedMemberId,
          memberName: selectedMember?.name,
          memberCode: selectedMember?.member_code,
          memberPhone: selectedMember?.phone,
          isAdminOverride: true,
          useAdjustmentCredit,
        }),
      })
      const res = await apiRes.json().catch(() => ({}))
      if (apiRes.ok && res.success) {
        const isWaitlisted = Boolean(res.isWaitlisted || res.booking?.status === 'waitlisted')
        if (isWaitlisted) {
          toast.info(`Added to Waitlist (#${res.booking?.waitlistPosition || 1})`, {
            description: `${selectedMember?.name} will be auto-promoted if a spot opens.`,
          })
        } else {
          toast.success(`Booking Confirmed for ${selectedMember?.name}`, {
            description: `${selectedSession.title} (${selectedSession.date} at ${selectedSession.startTime})`,
          })
        }
        if (onBookingCreated) onBookingCreated()
        if (onBooked) onBooked()
        onOpenChange(false)
      } else {
        toast.error(res.error || 'Failed to book class')
      }
    } catch {
      toast.error('Network error while booking class.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Book Member into Class"
      description="Reserve a spot or add a member to the class waitlist."
      size="md"
    >
      <form onSubmit={handleBook} className="space-y-4">
        {/* Class Selection */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-[var(--app-text-secondary)]">Class Session</label>
          <Select value={selectedSessionId} onValueChange={setSelectedSessionId}>
            <SelectTrigger><SelectValue placeholder="Select class session" /></SelectTrigger>
            <SelectContent>
              {sessions.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.title} ({s.date} · {s.startTime}) — {s.bookedCount}/{s.capacity ?? 10} spots
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Member Selection */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-[var(--app-text-secondary)]">Active Member</label>
          <Select value={selectedMemberId} onValueChange={setSelectedMemberId}>
            <SelectTrigger><SelectValue placeholder="Select member" /></SelectTrigger>
            <SelectContent>
              {members.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name} ({m.member_code}) · {m.active_memberships[0]?.product_name || 'Active Plan'}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Pilates Adjustment Credit Toggle */}
        {isPilates && selectedMember && (
          <div className="p-3 rounded-xl glass-input flex items-center justify-between text-xs">
            <div>
              <span className="font-semibold text-teal-300 block">Missed Session Adjustment Credit</span>
              <span className="text-[var(--app-text-muted)]">
                {selectedMember.adjustment_credits_remaining} of 2 credits available on tenure
              </span>
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={useAdjustmentCredit}
                onChange={(e) => setUseAdjustmentCredit(e.target.checked)}
                disabled={selectedMember.adjustment_credits_remaining <= 0}
                className="rounded"
              />
              <span className="font-medium text-xs">Apply Credit</span>
            </label>
          </div>
        )}

        {/* Real-time Class Capacity Status Box */}
        {selectedSession && (
          <div
            className={cn(
              'p-4 rounded-xl text-xs space-y-1.5 border',
              isFull
                ? 'bg-[var(--app-warning)]/10 border-[var(--app-warning)]/20 text-[var(--app-warning)]'
                : 'glass-card border-[var(--aurora-1)]/20'
            )}
          >
            <div className="flex items-center justify-between font-semibold">
              <span className="flex items-center gap-1.5">
                {isFull ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle className="w-4 h-4 text-[var(--app-success)]" />}
                {isFull ? 'Class at Max Capacity' : 'Spots Available'}
              </span>
              <span className="font-sans tabular-nums font-bold">
                {selectedSession.bookedCount} / {capacity} booked
              </span>
            </div>
            <p className="text-[var(--app-text-muted)]">
              {isFull
                ? `Booking will place the member on waitlist position #${selectedSession.waitlistCount + 1}. Auto-promoted if a cancellation occurs 4h prior.`
                : `${capacity - selectedSession.bookedCount} spots remaining in ${selectedSession.studioName}.`}
            </p>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--app-glass-border)]">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={loading} icon={<Calendar className="w-4 h-4" />}>
            {isFull ? 'Add to Waitlist' : 'Confirm Class Booking'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
