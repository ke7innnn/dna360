'use client'

import React, { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

const LEGAL_PATHS = new Set([
  '/privacy-policy',
  '/terms-and-conditions',
  '/cancellation-refund-policy',
  '/contact',
  '/delete-account',
  '/privacy',
  '/terms',
  '/refund',
  '/refund-policy',
  '/cancellation-policy',
])

export default function WebViewBackBar() {
  const pathname = usePathname()
  const router = useRouter()
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!pathname || !LEGAL_PATHS.has(pathname)) {
      setVisible(false)
      return
    }
    const ref = typeof document !== 'undefined' ? document.referrer : ''
    const hasHistory = typeof window !== 'undefined' && window.history.length > 1
    const fromApp =
      ref.includes('/m') ||
      ref.includes('/overview') ||
      (typeof navigator !== 'undefined' && /Capacitor|wv|DNA360/i.test(navigator.userAgent))
    setVisible(Boolean(hasHistory || fromApp))
  }, [pathname])

  if (!visible) return null

  return (
    <div className="sticky top-0 z-50 bg-[#07090E]/95 backdrop-blur-md border-b border-white/10 px-4 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top,0px))]">
      <div className="max-w-5xl mx-auto">
        <button
          type="button"
          onClick={() => {
            if (typeof window !== 'undefined' && window.history.length > 1) {
              router.back()
            } else {
              router.push('/m')
            }
          }}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#38BDF8] hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to App</span>
        </button>
      </div>
    </div>
  )
}
