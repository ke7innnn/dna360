'use client'

import React, { useState } from 'react'
import { motion } from 'framer-motion'
import Link from 'next/link'
import { ArrowLeft, Mail, CheckCircle, ArrowRight, MessageCircle } from 'lucide-react'
import { Button } from '@/components/app/ui/button'
import { Input } from '@/components/app/ui/input'
import { toast } from '@/components/app/ui/toast'

export default function ForgotPasswordPage() {
  const [step, setStep] = useState<'request' | 'submitted'>('request')
  const [identifier, setIdentifier] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmationMsg, setConfirmationMsg] = useState('')

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = identifier.trim()
    if (!clean) {
      setError('Please enter your registered email or phone number')
      return
    }
    setError(null)
    setLoading(true)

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
          'If an account matches those details, reset instructions have been triggered and logged with the Powai front desk.'
      )
      setStep('submitted')
      toast.success('Reset request logged', {
        description: 'Check your email or message our WhatsApp desk for verified assistance.',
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
    <div className="min-h-screen w-full flex flex-col items-center justify-center p-4 sm:p-6 lg:p-8 relative">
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
            Reset Password
          </h1>
          <p className="text-sm text-[var(--app-text-secondary)]">
            {step === 'request'
              ? 'Enter your registered email or mobile number to request a verified reset'
              : 'Your reset request has been logged safely'}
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
            <form onSubmit={handleRequest} className="space-y-4">
              <Input
                label="Registered Email or Phone"
                placeholder="member@dna360.in or +91 98200 00000"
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
                Request Password Reset
                {!loading && <ArrowRight className="w-4 h-4 ml-1" />}
              </Button>
            </form>
          )}

          {step === 'submitted' && (
            <div className="text-center space-y-4 py-2">
              <div className="w-14 h-14 rounded-full bg-[var(--app-success)]/10 text-[var(--app-success)] flex items-center justify-center mx-auto">
                <CheckCircle className="w-7 h-7" />
              </div>
              <p className="text-sm text-[var(--app-text-secondary)] leading-relaxed">
                {confirmationMsg}
              </p>
              <a
                href={whatsappHelpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-11 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Verify on WhatsApp Desk (+91 84228 24228)</span>
              </a>
              <Link
                href="/login"
                className="block text-xs text-[var(--app-text-muted)] hover:text-white pt-1"
              >
                Return to Sign In
              </Link>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  )
}
