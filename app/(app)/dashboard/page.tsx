'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthContext'
import { getRoleDefaultRedirect } from '@/lib/auth-client'

export default function DashboardRedirectPage() {
  const router = useRouter()
  const { user, isLoading } = useAuth()

  useEffect(() => {
    if (isLoading) return
    if (user && user.type !== 'MEMBER' && String(user.role?.slug || '').toLowerCase() !== 'member') {
      router.replace(getRoleDefaultRedirect(user.role.slug))
      return
    }
    router.replace('/m')
  }, [user, isLoading, router])

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#05070E]">
      <div className="w-7 h-7 border-2 border-[#38BDF8] border-t-transparent rounded-full animate-spin" />
    </div>
  )
}
