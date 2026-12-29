export interface AuthSessionRecord {
  id: string
  token_hash: string
  user_id: string
  user_type: 'STAFF' | 'MEMBER'
  role_slug: string
  must_change_password: boolean
  created_at: string
  last_active_at: string
  expires_at: string
  revoked_at: string | null
  ip?: string | null
  user_agent?: string | null
}

const g = globalThis as unknown as {
  __dna360_sessions?: Map<string, AuthSessionRecord>
  __dna360_pw_changed_at?: Map<string, number>
}
if (!g.__dna360_sessions) {
  g.__dna360_sessions = new Map<string, AuthSessionRecord>()
}
if (!g.__dna360_pw_changed_at) {
  g.__dna360_pw_changed_at = new Map<string, number>()
}

export const memorySessions = g.__dna360_sessions
const passwordChangedAtMap = g.__dna360_pw_changed_at

export function saveSessionToMemory(record: AuthSessionRecord): void {
  memorySessions.set(record.token_hash, record)
}

export function getSessionFromMemoryByHash(tokenHash: string): AuthSessionRecord | null {
  const session = memorySessions.get(tokenHash)
  if (!session) return null
  return session
}

export function revokeSessionInMemory(tokenHash: string): void {
  const session = memorySessions.get(tokenHash)
  if (session) {
    session.revoked_at = new Date().toISOString()
  }
}

export function recordUserPasswordChanged(userId: string, timestampMs: number = Date.now()): void {
  if (!userId) return
  const prev = passwordChangedAtMap.get(userId) || 0
  if (timestampMs >= prev) {
    passwordChangedAtMap.set(userId, timestampMs)
  }
}

export function getUserPasswordChangedAt(userId: string): number {
  if (!userId) return 0
  return passwordChangedAtMap.get(userId) || 0
}

export function revokeAllUserSessionsInMemory(userId: string, exceptSessionId?: string): void {
  if (!userId) return
  const nowIso = new Date().toISOString()
  memorySessions.forEach((record) => {
    if (record.user_id === userId && (!exceptSessionId || record.id !== exceptSessionId)) {
      record.revoked_at = nowIso
    }
  })
}

export function clearAllSessionsInMemory(): void {
  memorySessions.clear()
  passwordChangedAtMap.clear()
}
