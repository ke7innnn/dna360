'use client'

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import type { AuthUser, RoleDefinition, UserSession, RoleSlug } from '@/types/auth'
import type { Capability } from '@/config/permissions'
import type { Branch } from '@/types'
import {
  SEEDED_ROLE_DEFINITIONS,
  POWAI_BRANCH,
  requireCapability,
  canAccessRevenue,
} from '@/lib/auth-client'
import { logAuditEvent } from '@/lib/audit'
import { clearSyncedMembersCache } from '@/lib/members'
import { toast } from '@/components/app/ui/toast'

const AUTH_STORAGE_KEY = 'dna360_active_user'
const ROLES_STORAGE_KEY = 'dna360_roles_list'
const SESSIONS_STORAGE_KEY = 'dna360_active_sessions'

interface AuthContextValue {
  user: AuthUser | null
  activeRole: RoleDefinition | null
  roles: RoleDefinition[]
  sessions: UserSession[]
  activeBranch: Branch
  isAuthenticated: boolean
  isLoading: boolean
  isTwoFactorPending: boolean
  can: (capability: Capability) => boolean
  canRevenue: boolean
  loginWithPassword: (identifier: string, pass: string) => Promise<{ success: boolean; error?: string; redirectUrl?: string; requires2FA?: boolean }>
  loginWithOtp: (phone: string, otp: string) => Promise<{ success: boolean; error?: string; redirectUrl?: string }>
  sendLoginOtp: (phone: string) => Promise<{ success: boolean; message: string }>
  verifyTwoFactor: (otp: string) => Promise<{ success: boolean; error?: string }>
  logout: () => Promise<void>
  switchPersona: (userId: string) => Promise<void>
  createCustomRole: (role: Omit<RoleDefinition, 'id' | 'createdAt' | 'isSystem'>) => RoleDefinition
  updateRolePermissions: (roleId: string, capabilities: Capability[]) => void
  deleteCustomRole: (roleId: string) => boolean
  revokeSession: (sessionId: string) => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const [user, setUser] = useState<AuthUser | null>(null)
  const [roles, setRoles] = useState<RoleDefinition[]>(SEEDED_ROLE_DEFINITIONS)
  const [sessions, setSessions] = useState<UserSession[]>([])
  const [activeBranch, setActiveBranch] = useState<Branch>(POWAI_BRANCH)
  const [isLoading, setIsLoading] = useState(true)
  const [isTwoFactorPending, setIsTwoFactorPending] = useState(false)
  const [pending2FAUser, setPending2FAUser] = useState<AuthUser | null>(null)

  // Initialize session from server API
  useEffect(() => {
    async function initSession() {
      try {
        const res = await fetch('/api/auth/session')
        if (res.ok) {
          const data = await res.json()
          if (data.authenticated && data.user) {
            setUser(data.user)
            if (data.user.branches?.[0]) setActiveBranch(data.user.branches[0])
            localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(data.user))
          } else {
            setUser(null)
            localStorage.removeItem(AUTH_STORAGE_KEY)
          }
        } else {
          setUser(null)
          localStorage.removeItem(AUTH_STORAGE_KEY)
        }

        const storedRoles = localStorage.getItem(ROLES_STORAGE_KEY)
        if (storedRoles) setRoles(JSON.parse(storedRoles))

        const storedSessions = localStorage.getItem(SESSIONS_STORAGE_KEY)
        if (storedSessions) setSessions(JSON.parse(storedSessions))

        // Hydrate live roles & active sessions from Supabase
        fetch('/api/settings?scope=all')
          .then((r) => (r.ok ? r.json() : null))
          .then((remote) => {
            if (Array.isArray(remote?.configs?.roles) && remote.configs.roles.length > 0) {
              setRoles(remote.configs.roles)
              localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify(remote.configs.roles))
            }
            if (Array.isArray(remote?.sessions) && remote.sessions.length > 0) {
              setSessions(remote.sessions)
              localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(remote.sessions))
            }
          })
          .catch(() => {})
      } catch (err) {
        console.error('Failed to initialize session:', err)
      } finally {
        setIsLoading(false)
      }
    }

    initSession()
  }, [])

  const saveUserSession = (activeUser: AuthUser | null) => {
    setUser(activeUser)
    if (activeUser) {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(activeUser))
      if (activeUser.branches?.[0]) setActiveBranch(activeUser.branches[0])
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY)
    }
  }

  const can = useCallback(
    (capability: Capability): boolean => {
      if (!user) return false
      return requireCapability(user, capability)
    },
    [user]
  )

  const canRevenue = user ? canAccessRevenue(user.role.slug) : false

  // 1. Password Login via Server API
  const loginWithPassword = async (
    identifier: string,
    pass: string
  ): Promise<{ success: boolean; error?: string; redirectUrl?: string; requires2FA?: boolean }> => {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: pass }),
      })

      const data = await res.json()
      if (!res.ok) {
        return { success: false, error: data.error || 'Authentication failed' }
      }

      if (data.requires2FA) {
        setPending2FAUser(data.user)
        setIsTwoFactorPending(true)
        return { success: true, requires2FA: true }
      }

      saveUserSession(data.user)
      const isMember = data.user?.type === 'MEMBER' || data.user?.role?.slug === 'member'
      return { success: true, redirectUrl: data.redirectUrl || (isMember ? '/m' : '/overview') }
    } catch (err: any) {
      return { success: false, error: err.message || 'Login request failed' }
    }
  }

  // 2. Phone OTP Login (delegated strictly to server API; no client-side roster enumeration)
  const sendLoginOtp = async (_phone: string): Promise<{ success: boolean; message: string }> => {
    return {
      success: false,
      message: 'Please sign in with your password, or use Forgot Password to reset via WhatsApp OTP.',
    }
  }

  const loginWithOtp = async (
    phone: string,
    otp: string
  ): Promise<{ success: boolean; error?: string; redirectUrl?: string }> => {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: phone, otp }),
      })

      const data = await res.json()
      if (!res.ok) {
        return { success: false, error: data.error || 'OTP verification failed' }
      }

      saveUserSession(data.user)
      const isMember = data.user?.type === 'MEMBER' || data.user?.role?.slug === 'member'
      return { success: true, redirectUrl: data.redirectUrl || (isMember ? '/m' : '/overview') }
    } catch (err: any) {
      return { success: false, error: err.message || 'OTP verification error' }
    }
  }

  // 3. 2FA Verification (disabled — no client-side demo OTP bypasses)
  const verifyTwoFactor = async (_otp: string): Promise<{ success: boolean; error?: string }> => {
    setIsTwoFactorPending(false)
    setPending2FAUser(null)
    return { success: false, error: 'Two-factor verification is not enabled for this account.' }
  }

  // 4. Logout via Server API (hard redirect clears WebView/router state cleanly)
  const logout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' })
    } catch {}

    clearSyncedMembersCache()
    saveUserSession(null)
    toast.success('Signed out successfully')
    if (typeof window !== 'undefined') {
      window.location.replace('/login')
    } else {
      router.push('/login')
    }
  }

  // 5. Persona Switcher disabled in production (no hardcoded credentials in client bundle)
  const switchPersona = async (_userId: string) => {
    toast.error('Persona switching is disabled in production.')
  }

  const syncRolesRemote = (updated: RoleDefinition[]) => {
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'SAVE_CONFIG', key: 'roles', payload: updated }),
    }).catch(() => {})
  }

  const createCustomRole = (roleData: Omit<RoleDefinition, 'id' | 'createdAt' | 'isSystem'>): RoleDefinition => {
    const newRole: RoleDefinition = {
      ...roleData,
      id: `role_custom_${Date.now()}`,
      isSystem: false,
      createdAt: new Date().toISOString(),
    }
    const updated = [...roles, newRole]
    setRoles(updated)
    localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify(updated))
    syncRolesRemote(updated)
    return newRole
  }

  const updateRolePermissions = (roleId: string, capabilities: Capability[]) => {
    const updated = roles.map((r) => (r.id === roleId ? { ...r, capabilities, updatedAt: new Date().toISOString() } : r))
    setRoles(updated)
    localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify(updated))
    syncRolesRemote(updated)
    toast.success('Role capability permissions updated')
  }

  const deleteCustomRole = (roleId: string): boolean => {
    const target = roles.find((r) => r.id === roleId)
    if (!target || target.isSystem) return false
    const updated = roles.filter((r) => r.id !== roleId)
    setRoles(updated)
    localStorage.setItem(ROLES_STORAGE_KEY, JSON.stringify(updated))
    syncRolesRemote(updated)
    return true
  }

  const revokeSession = (sessionId: string) => {
    const updated = sessions.filter((s) => s.id !== sessionId)
    setSessions(updated)
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(updated))
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'REVOKE_SESSION', sessionId }),
    }).catch(() => {})
    logAuditEvent({
      actor: { id: user?.id || 'system', name: user?.name || 'Admin', email: user?.email || '', role: user?.role?.name || 'Owner' },
      action: 'DELETE',
      entity: 'AuthSession',
      entityId: sessionId,
      branchId: 'pow',
      description: `Revoked active terminal session ${sessionId}`,
    })
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        activeRole: user?.role || null,
        roles,
        sessions,
        activeBranch,
        isAuthenticated: !!user,
        isLoading,
        isTwoFactorPending,
        can,
        canRevenue,
        loginWithPassword,
        loginWithOtp,
        sendLoginOtp,
        verifyTwoFactor,
        logout,
        switchPersona,
        createCustomRole,
        updateRolePermissions,
        deleteCustomRole,
        revokeSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider')
  return ctx
}
