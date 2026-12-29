'use client'

import React, { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, ArrowLeft, ShieldCheck, ShieldAlert } from 'lucide-react'
import { toast } from '@/components/app/ui/toast'
import { useAuth } from '@/context/AuthContext'

import { QRCodeSVG } from 'qrcode.react'

interface MemberQrModalProps {
  isOpen: boolean
  onClose: () => void
  memberCode?: string
  memberName?: string
  planName?: string
  memberStatus?: string
  isBlockedOrExpired?: boolean
  onSimulateScan?: (code: string) => void
}

export default function MemberQrModal({
  isOpen,
  onClose,
  memberCode: propMemberCode,
  memberName: propMemberName,
  planName: propPlanName,
  memberStatus,
  isBlockedOrExpired = false,
  onSimulateScan,
}: MemberQrModalProps) {
  const { user } = useAuth()
  const userName = propMemberName || user?.name || 'Member'
  const memberCode = propMemberCode || (user as any)?.member_code || ''
  const planName = propPlanName || 'No Active Plan'

  const [secondsRemaining, setSecondsRemaining] = useState(30)
  const [tokenSeed, setTokenSeed] = useState(0)

  // Reset token seed cleanly whenever modal opens & run 30s countdown
  useEffect(() => {
    if (!isOpen) return
    setTokenSeed(Date.now())
    setSecondsRemaining(30)
    const interval = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          setTokenSeed(Date.now())
          return 30
        }
        return prev - 1
      })
    }, 1000)

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      clearInterval(interval)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen, onClose])

  const qrPayload = memberCode && tokenSeed ? `DNA360:${memberCode}:${tokenSeed}` : ''

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6 bg-black/80 backdrop-blur-xl"
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            transition={{ duration: 0.2 }}
            className="relative w-full max-w-[390px] rounded-[32px] bg-[#05070E] border border-[rgba(255,255,255,0.12)] p-6 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.95)] overflow-hidden text-center flex flex-col items-center"
          >
            {/* Subtle Ambient Aurora Light */}
            <div className="absolute -top-20 -left-20 w-56 h-56 rounded-full bg-[#3B82F6]/20 blur-3xl pointer-events-none" />
            <div className="absolute -bottom-20 -right-20 w-56 h-56 rounded-full bg-[#38BDF8]/15 blur-3xl pointer-events-none" />

            {/* Nav Header */}
            <div className="w-full flex items-center justify-between pb-3 relative z-10">
              <button
                onClick={onClose}
                className="member-icbtn"
                style={{ width: '36px', height: '36px' }}
                aria-label="Back"
              >
                <ArrowLeft className="w-4 h-4 text-white" />
              </button>
              <span className="font-ui font-bold text-[15px] text-white">Member QR Pass</span>
              <div style={{ width: '36px' }} />
            </div>

            <div className="member-qrwrap relative z-10 w-full mt-2">
              <p className="text-[13px] text-[var(--ink-2)] max-w-[240px] mx-auto leading-relaxed">
                Scan at the front desk or the optical entry turnstile
              </p>

              {/* Glowing High-Definition Optical QR Code Box or Lock Banner */}
              {isBlockedOrExpired ? (
                <div className="w-[228px] h-[228px] mx-auto rounded-3xl bg-rose-500/10 border-2 border-rose-500/40 flex flex-col items-center justify-center p-5 text-center space-y-2 my-3">
                  <ShieldAlert className="w-10 h-10 text-rose-400" />
                  <p className="text-sm font-bold text-rose-200">
                    {memberStatus === 'blacklisted'
                      ? 'Account Restricted'
                      : memberStatus === 'frozen'
                        ? 'Membership Frozen'
                        : 'Membership Expired'}
                  </p>
                  <p className="text-[11px] text-rose-300/80 leading-relaxed">
                    Door access is disabled until your membership is active.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onClose()
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('dna:open-upgrade'))
                      }
                    }}
                    className="mt-1 px-4 py-1.5 rounded-full bg-rose-500 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Renew Membership
                  </button>
                </div>
              ) : !qrPayload ? (
                <div className="member-qrbox mx-auto flex items-center justify-center bg-white/10 animate-pulse">
                  <span className="text-xs text-white/60">Loading QR...</span>
                </div>
              ) : (
                <div className="member-qrbox mx-auto flex items-center justify-center overflow-hidden bg-white shadow-[0_0_30px_rgba(56,189,248,0.25)]">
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

              {/* Member Details */}
              <p className="member-qrname">{userName}</p>
              <p className="member-qrid">
                {memberCode ? `${memberCode} · ` : ''}
                {planName}
              </p>

              {/* Dynamic Countdown Pill */}
              {!isBlockedOrExpired && (
                <div className="member-qrtimer">
                  <i />
                  <span>Dynamic QR Pass · Refreshes in {secondsRemaining}s</span>
                </div>
              )}

              {/* Anti-Fraud / Security Note */}
              <p className="member-qrhelp">
                This dynamic code rotates every 30 seconds to prevent unauthorized screenshot sharing.
              </p>

              {/* Action Buttons */}
              <div className="w-full mt-5 space-y-2">
                {onSimulateScan && !isBlockedOrExpired && qrPayload ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSimulateScan(qrPayload)
                      onClose()
                    }}
                    className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-900/30"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Test Turnstile Check-in</span>
                  </button>
                ) : null}

                {memberCode && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(memberCode)
                        toast.success(`Member code ${memberCode} copied to clipboard`)
                      } catch {
                        toast.info(`Member code: ${memberCode}`)
                      }
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-[var(--surface)] hover:bg-[var(--surface-2)] border border-[var(--line-2)] text-white text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>Copy Member ID ({memberCode})</span>
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}
