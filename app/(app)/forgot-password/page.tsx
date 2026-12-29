'use client'

import React, { useState, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import Link from 'next/link'
import {
  ArrowLeft,
  Mail,
  CheckCircle,
  ArrowRight,
  MessageCircle,
  KeyRound,
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react'
import { Button } from '@/components/app/ui/button'
import { Input } from '@/components/app/ui/input'
import { toast } from '@/components/app/ui/toast'
import { openExternalUrl } from '@/lib/mobile-links'

export default function ForgotPasswordPage() {
  const [step, setStep] = useState<'request' | 'verify' | 'done'>('request')
  const [identifier, setIdentifier] = useState('')
  const [otp, setOtp] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [resending, setResending] = useState(false)
  const [resendCooldown, setResendCooldown] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [confirmationMsg, setConfirmationMsg] = useState('')

  useEffect(() => {
    if (resendCooldown <= 0) return
    const timer = setTimeout(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000)
    return () => clearTimeout(timer)
  }, [resendCooldown])

  const checks = useMemo(
    () => ({
      length: newPassword.length >= 10,
      uppercase: /[A-Z]/.test(newPassword),
      lowercase: /[a-z]/.test(newPassword),
      number: /[0-9]/.test(newPassword),
      special: /[!@#$%^&*()_+\-=\[\]{}|;:,.<>?~`\\/]/.test(newPassword),
      matches: newPassword.length > 0 && newPassword === confirmPassword,
    }),
    [newPassword, confirmPassword]
  )
  const allValid =
    /^\d{6}$/.test(otp.trim()) &&
    checks.length &&
    checks.uppercase &&
    checks.lowercase &&
    checks.number &&
    checks.special &&
    checks.matches

  const requestOtp = async (isResend = false) => {
    const clean = identifier.trim()
    if (!clean) {
      setError('Please enter your registered mobile number, email, Member ID, or Employee Code')
      return
    }
    setError(null)
    if (isResend) setResending(true)
    else setLoading(true)

    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: clean }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data?.error || 'Could not submit password reset request.')
        return
      }
      setConfirmationMsg(
        data?.message ||
          'If an account matches those details, a 6-digit verification code has been sent to the registered WhatsApp number.'
      )
      setStep('verify')
      setResendCooldown(60)
      toast.success(isResend ? 'New verification code requested' : 'Verification code requested', {
        description: 'Check your WhatsApp or reach the Powai front desk if needed.',
      })
    } catch {
      setError('Network error. Please try again shortly.')
    } finally {
      setLoading(false)
      setResending(false)
    }
  }

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await requestOtp(false)
  }

  const handleVerifyAndReset = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(otp.trim())) {
      setError('Enter the 6-digit verification code sent to your WhatsApp.')
      return
    }
    if (!allValid) {
      setError('Please meet all password requirements and confirm both passwords match.')
      return
    }
    setError(null)
    setLoading(true)

    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: identifier.trim(),
          otp: otp.trim(),
          newPassword,
          confirmPassword,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data?.error || 'Could not reset password. Check your code and try again.')
        return
      }
      setStep('done')
      toast.success('Password reset successfully', {
        description: 'All previous sessions have been signed out for your security.',
      })
    } catch {
      setError('Network error. Please try again shortly.')
    } finally {
      setLoading(false)
    }
  }

  const whatsappHelpUrl = `https://wa.me/918422824228?text=${encodeURIComponent(
    `Hi DNA 360 Desk, I need help resetting my app password for: ${identifier.trim() || '(registered account)'}`
  )}`

  return (
    <div className="min-h-[100dvh] w-full flex flex-col items-center justify-center px-4 sm:p-6 lg:p-8 pt-[max(1.5rem,env(safe-area-inset-top,0px))] pb-[max(2rem,env(safe-area-inset-bottom,0px))] relative">
      <motion.div
        className="w-full max-w-[440px] z-10 space-y-6"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      >
        {/* Header */}
        <div className="text-center space-y-2">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-xs text-[var(--app-text-muted)] hover:text-[var(--app-text-secondary)] transition-colors mb-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Sign In
          </Link>
          <h1 className="font-display text-2xl font-semibold text-[var(--app-text-primary)] tracking-tight">
            {step === 'done' ? 'Password Updated' : 'Reset Password'}
          </h1>
          <p className="text-sm text-[var(--app-text-secondary)]">
            {step === 'request'
              ? 'Enter your registered mobile number, email, Member ID, or Employee Code'
              : step === 'verify'
                ? 'Enter the 6-digit WhatsApp code and choose a strong new password'
                : 'Your account is secured and all older sessions were signed out'}
          </p>
        </div>

        {/* Card */}
        <div className="glass-card p-6 sm:p-8 border border-[var(--app-glass-border)]">
          {error && (
            <div className="p-3 rounded-xl bg-[var(--app-danger)]/10 border border-[var(--app-danger)]/20 text-xs text-[var(--app-danger)] mb-4">
              {error}
            </div>
          )}

          {step === 'request' && (
            <form onSubmit={handleRequestSubmit} className="space-y-4">
              <Input
                label="Phone, Email, Member ID, or EMP Code"
                placeholder="e.g. +91 98200 00000 or member@dna360.in"
                value={identifier}
                onChange={(e) => {
                  setIdentifier(e.target.value)
                  if (error) setError(null)
                }}
                icon={<Mail className="w-4 h-4" />}
                autoFocus
              />

              <Button
                type="submit"
                variant="primary"
                className="w-full h-11 text-base mt-2"
                loading={loading}
              >
                Send WhatsApp Verification Code
                {!loading && <ArrowRight className="w-4 h-4 ml-1" />}
              </Button>
            </form>
          )}

          {step === 'verify' && (
            <form onSubmit={handleVerifyAndReset} className="space-y-4">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-200 leading-relaxed">
                {confirmationMsg}
              </div>

              <Input
                label="6-Digit WhatsApp Code"
                placeholder="000000"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={otp}
                onChange={(e) => {
                  setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))
                  if (error) setError(null)
                }}
                icon={<KeyRound className="w-4 h-4" />}
                autoFocus
                required
              />

              <div className="relative">
                <Input
                  label="New Password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Enter new strong password"
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value)
                    if (error) setError(null)
                  }}
                  icon={<Lock className="w-4 h-4" />}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-[28px] text-[var(--muted-2)] hover:text-white cursor-pointer p-1"
                  tabIndex={-1}
                  aria-label="Toggle password visibility"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              <Input
                label="Confirm New Password"
                type={showPassword ? 'text' : 'password'}
                placeholder="Re-enter new password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value)
                  if (error) setError(null)
                }}
                icon={<Lock className="w-4 h-4" />}
                required
              />

              {/* Live Complexity Rules */}
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.06] grid grid-cols-2 gap-1.5 text-[11px]">
                {[
                  { ok: checks.length, label: '10+ chars' },
                  { ok: checks.uppercase, label: 'Uppercase' },
                  { ok: checks.lowercase, label: 'Lowercase' },
                  { ok: checks.number, label: 'Digit (0-9)' },
                  { ok: checks.special, label: 'Symbol (!@#)' },
                  { ok: checks.matches, label: 'Matches' },
                ].map((rule) => (
                  <div key={rule.label} className="flex items-center gap-1.5">
                    {rule.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-[var(--ink-3)] shrink-0" />
                    )}
                    <span className={rule.ok ? 'text-white' : 'text-[var(--ink-3)]'}>{rule.label}</span>
                  </div>
                ))}
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full h-11 text-sm"
                loading={loading}
                disabled={loading || !allValid}
              >
                <ShieldCheck className="w-4 h-4 mr-1.5" />
                Reset Password &amp; Sign Out Other Devices
              </Button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setStep('request')
                    setOtp('')
                    setError(null)
                  }}
                  className="text-[var(--app-text-muted)] hover:text-white cursor-pointer"
                >
                  Change ID
                </button>
                <button
                  type="button"
                  disabled={resendCooldown > 0 || resending}
                  onClick={() => requestOtp(true)}
                  className="inline-flex items-center gap-1 text-[#38BDF8] hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${resending ? 'animate-spin' : ''}`} />
                  {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
                </button>
              </div>

              <button
                type="button"
                onClick={() => openExternalUrl(whatsappHelpUrl)}
                className="w-full h-10 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Didn&apos;t get the code? Contact WhatsApp Desk</span>
              </button>
            </form>
          )}

          {step === 'done' && (
            <div className="text-center space-y-4 py-2">
              <div className="w-14 h-14 rounded-full bg-[var(--app-success)]/10 text-[var(--app-success)] flex items-center justify-center mx-auto">
                <CheckCircle className="w-7 h-7" />
              </div>
              <p className="text-sm text-[var(--app-text-secondary)] leading-relaxed">
                Your new password is active. For security, every previous session on other phones or laptops has been signed out.
              </p>
              <Link
                href="/login"
                className="w-full h-11 rounded-xl bg-gradient-to-r from-[#1E40AF] via-[#3B82F6] to-[#38BDF8] text-white text-sm font-bold flex items-center justify-center gap-2 hover:brightness-110 transition-all"
              >
                <span>Sign In with New Password</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  )
}
