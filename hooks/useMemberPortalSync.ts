'use client'

import { useState, useEffect, useCallback } from 'react'
import { useAuth } from '@/context/AuthContext'
import { useRealtimeSync } from './useRealtimeSync'

export interface LiveMemberPlan {
  id: string
  productId: string
  productName: string
  category: string
  activationDate?: string | null
  expiryDate?: string | null
  daysRemaining: number
  amountPaid?: number
  sessionsRemaining?: number | null
  sessionsTotal?: number | null
}

export interface LiveMemberProfile {
  memberId: string
  memberName: string
  memberCode: string
  phone: string
  email: string
  gender?: string
  dob?: string | null
  joinedDate?: string
  status: string
  blacklisted: boolean
  blacklistReason?: string | null
  referralCode?: string
  lifetimeValue?: number
  planName: string
  planTier: string
  branchName: string
  expiryDate: string | null
  daysRemaining: number
  activePlans: LiveMemberPlan[]
  attendanceStreak: number
  totalVisits: number
  lastVisitAt: string | null
  ptSessionsRemaining: number
  ptSessionsTotal: number
  assignedTrainer: string | null
  assignedTrainerId: string | null
  specialInclusions: string | null
  adjustmentCreditsRemaining: number
  activeProgram: any | null
  freezeRequests?: any[]
  recentWorkouts?: any[]
  recentBookings: any[]
  recentPtLogs: any[]
  biometrics: {
    recordedAt: string
    weightKg: number | null
    bodyFatPct: number | null
    measurements: any
  } | null
  fitnessMetrics: Array<{
    id: string
    recordedAt: string
    weightKg: number | null
    bodyFatPct: number | null
    muscleMassKg: number | null
    measurements: any
  }>
}

/**
 * Authoritative Supabase-backed Member Portal profile hook with real-time cross-device sync.
 * Works identically for seeded members and newly onboarded members without relying on localStorage.
 */
export function useMemberPortalSync() {
  const { user, isLoading: authLoading } = useAuth()
  const [profile, setProfile] = useState<LiveMemberProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!user?.id) {
      if (!authLoading) setLoading(false)
      return
    }
    try {
      const res = await fetch('/api/member/profile', { cache: 'no-store' })
      if (!res.ok) {
        if (res.status === 404) {
          setError('Member record not found')
        }
        return
      }
      const data = await res.json()
      if (data?.profile) {
        setProfile(data.profile)
        setError(null)
      }
    } catch {
      // keep last known profile if offline
    } finally {
      setLoading(false)
    }
  }, [user?.id, authLoading])

  useEffect(() => {
    refresh()
  }, [refresh])

  useRealtimeSync({
    tables: [
      'Member',
      'Membership',
      'ClassBooking',
      'PTSessionLog',
      'MemberProgram',
      'WorkoutSession',
      'BodyMetric',
    ],
    localEvents: [
      'dna360_memberportal_updated',
      'dna360_pt_sessions_updated',
      'dna360_sessions_updated',
    ],
    onSync: refresh,
    enabled: Boolean(user?.id),
    channelKey: `member_${user?.id || 'anon'}`,
  })

  return { profile, loading: loading || authLoading, error, refresh }
}
