'use client'

import React, { useState, useEffect } from 'react'
import Link from 'next/link'
import { ArrowLeft, UserPlus, DoorOpen, CheckCircle2, ShieldAlert } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { toast } from '@/components/app/ui/toast'
import { QRCodeSVG } from 'qrcode.react'
import { useMemberPortalSync } from '@/hooks/useMemberPortalSync'
import { localDateOffset } from '@/lib/dates'

export default function MemberCheckinPage() {
  const { user } = useAuth()
  const { profile, loading, refresh } = useMemberPortalSync()

  const userName = profile?.memberName || user?.name || 'Member'
  const memberCode = profile?.memberCode || (user as any)?.member_code || ''
  const planName = profile?.planName || 'No Active Plan'
  const memberStatus = profile?.status || 'active'
  const graceCutoffIso = localDateOffset(-7)
  const isExpiredOrBlocked = Boolean(
    profile &&
      (profile.blacklisted ||
        memberStatus === 'inactive' ||
        memberStatus === 'blacklisted' ||
        memberStatus === 'frozen' ||
        (profile.activePlans.length === 0 && !profile.expiryDate) ||
        (profile.expiryDate && profile.expiryDate < graceCutoffIso))
  )

  const [secondsRemaining, setSecondsRemaining] = useState(30)
  const [tokenSeed, setTokenSeed] = useState(0)
  const [isUnlockingDoor, setIsUnlockingDoor] = useState(false)
  const [doorUnlockStatus, setDoorUnlockStatus] = useState<'idle' | 'granted' | 'denied'>('idle')

  useEffect(() => {
    setTokenSeed(Date.now())
    const interval = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          setTokenSeed(Date.now())
          return 30
        }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(interval)
  }, [])

  const handleSelfVerifyAndUnlockDoor = async () => {
    if (isUnlockingDoor || isExpiredOrBlocked || !memberCode) return
    setIsUnlockingDoor(true)
    try {
      const esslRes = await fetch('/api/essl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'UNLOCK_DOOR',
          memberId: profile?.memberId || user?.id,
          gateId: 'gate_pow_01',
        }),
      })
      const esslData = await esslRes.json().catch(() => ({}))

      if (esslRes.ok && esslData.success && esslData.doorOnline === true) {
        await fetch('/api/member/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'GATE_CHECKIN' }),
        }).catch(() => {})

        setDoorUnlockStatus('granted')
        toast.success('Door Unlocked · Check-In Verified', {
          description: 'eSSL Gate 1 Relay Activated. Welcome to DNA 360!',
        })
        setTokenSeed(Date.now())
        setSecondsRemaining(30)
        refresh()
        setTimeout(() => setDoorUnlockStatus('idle'), 5000)
      } else if (esslRes.ok && esslData.success && esslData.doorOnline === false) {
        setDoorUnlockStatus('idle')
        toast.info('Turnstile Offline — Show QR Pass at Front Desk', {
          description: 'Your membership is active, but the door terminal is not currently online. Show your QR code at reception.',
        })
      } else {
        setDoorUnlockStatus('denied')
        toast.error('Access Denied at Turnstile', {
          description: esslData?.error || 'Door controller could not verify active entry.',
        })
        setTimeout(() => setDoorUnlockStatus('idle'), 5000)
      }
    } catch {
      toast.error('Unable to reach door controller')
    } finally {
      setIsUnlockingDoor(false)
    }
  }

  const handleGuestReferral = async () => {
    const shareText = `Join me at DNA 360 Powai! Referral code: ${profile?.referralCode || memberCode || 'DNA360'} — https://dna360.in/contact`
    try {
      await navigator.clipboard.writeText(shareText)
      toast.success('Guest invite link & referral code copied', {
        description: 'Share with a friend to book a front-desk guest visit.',
      })
    } catch {
      toast.info(`Referral Code: ${profile?.referralCode || memberCode}`)
    }
  }

  const qrPayload = memberCode && tokenSeed ? `DNA360:${memberCode}:${tokenSeed}` : ''

  return (
    <div className="w-full max-w-md mx-auto pt-2 pb-28 px-4 select-none">
      {/* Top Bar */}
      <div className="flex items-center justify-between py-2 mb-2">
        <Link href="/m" className="member-icbtn" style={{ width: '36px', height: '36px' }}>
          <ArrowLeft className="w-4 h-4 text-white" />
        </Link>
        <span className="font-ui font-bold text-[15px] text-white">Check in</span>
        <div style={{ width: '36px' }} />
      </div>

      <div className="member-qrwrap">
        <p className="text-[13px] text-[var(--ink-2)] max-w-[240px] leading-relaxed">
          Scan at the front desk or the optical entry turnstile
        </p>

        {/* Optical QR Code Box (Locked when Membership Expired / Frozen / Blacklisted) */}
        {isExpiredOrBlocked ? (
          <div className="w-[232px] h-[232px] rounded-3xl bg-rose-500/10 border-2 border-rose-500/40 flex flex-col items-center justify-center p-5 text-center space-y-2 my-3">
            <ShieldAlert className="w-10 h-10 text-rose-400" />
            <p className="text-sm font-bold text-rose-200">
              {memberStatus === 'blacklisted'
                ? 'Account Restricted'
                : memberStatus === 'frozen'
                  ? 'Membership Frozen'
                  : 'Membership Expired'}
            </p>
            <p className="text-[11px] text-rose-300/80 leading-relaxed">
              Entry QR generation and door access are disabled until your package is active.
            </p>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('dna:open-upgrade'))
                }
              }}
              className="mt-1 px-4 py-1.5 rounded-full bg-rose-500 text-white text-[11px] font-bold cursor-pointer"
            >
              Renew Membership
            </button>
          </div>
        ) : loading || !qrPayload ? (
          <div className="member-qrbox flex items-center justify-center bg-white/10 animate-pulse">
            <span className="text-xs text-white/60">Loading QR Pass...</span>
          </div>
        ) : (
          <div className="member-qrbox flex items-center justify-center overflow-hidden bg-white">
            <QRCodeSVG
              value={qrPayload}
              size={204}
              level="H"
              includeMargin={false}
              bgColor="#FFFFFF"
              fgColor="#000000"
            />
          </div>
        )}

        <p className="member-qrname max-w-[280px] truncate">{userName}</p>
        <p className="member-qrid max-w-[280px] truncate">
          {memberCode ? `${memberCode} · ` : ''}
          {planName.toUpperCase()}
        </p>

        {!isExpiredOrBlocked && (
          <div className="member-qrtimer">
            <i />
            <span>Refreshes in {secondsRemaining}s</span>
          </div>
        )}

        <p className="member-qrhelp">
          This code changes every 30 seconds. Screenshots won&apos;t work — that&apos;s deliberate.
        </p>

        <div className="w-full mt-6 max-w-[320px] space-y-2.5">
          {!isExpiredOrBlocked && (
            <button
              onClick={handleSelfVerifyAndUnlockDoor}
              disabled={isUnlockingDoor || !memberCode}
              className={`w-full py-3.5 px-4 rounded-full font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md disabled:opacity-50 ${
                doorUnlockStatus === 'granted'
                  ? 'bg-emerald-500 text-slate-950'
                  : doorUnlockStatus === 'denied'
                    ? 'bg-rose-500/20 border border-rose-500/40 text-rose-300'
                    : 'bg-[#38BDF8] hover:bg-[#0EA5E9] text-slate-950'
              }`}
            >
              {doorUnlockStatus === 'granted' ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Door Unlocked · Checked In!</span>
                </>
              ) : doorUnlockStatus === 'denied' ? (
                <>
                  <ShieldAlert className="w-4 h-4" />
                  <span>Access Denied · Contact Front Desk</span>
                </>
              ) : (
                <>
                  <DoorOpen className="w-4 h-4" />
                  <span>{isUnlockingDoor ? 'Verifying with eSSL Door...' : 'Verify & Unlock Entry Door'}</span>
                </>
              )}
            </button>
          )}

          <button
            onClick={handleGuestReferral}
            className="w-full py-3.5 px-4 rounded-full bg-[var(--surface)] hover:bg-[var(--surface-2)] border border-[var(--line-2)] text-white text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-sm"
          >
            <UserPlus className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Share Guest Referral Pass</span>
          </button>
        </div>
      </div>
    </div>
  )
}
