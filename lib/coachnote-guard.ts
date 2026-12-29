/* ============================================================
   DNA 360 — Shared CoachNote ID Namespace Guard
   Prevents any user or endpoint from overwriting internal auth,
   OTP, config, Razorpay order, or eSSL ADMS rows stored inside
   the shared `CoachNote` PostgreSQL table.
   ============================================================ */

export const RESERVED_COACHNOTE_PREFIXES = [
  'auth_',
  'cfg_',
  'rzp_',
  'adms_',
  'inq_',
  'fr_',
] as const

export function hasReservedCoachNotePrefix(id: string): boolean {
  const lower = String(id || '').trim().toLowerCase()
  if (!lower) return true
  return RESERVED_COACHNOTE_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

export function isValidNamespaceId(id: string, allowedPrefixes: string[]): boolean {
  const raw = String(id || '').trim()
  if (!raw || raw.length > 160) return false
  if (hasReservedCoachNotePrefix(raw)) return false
  if (!/^[a-zA-Z0-9._:-]+$/.test(raw)) return false
  return allowedPrefixes.some((p) => raw.startsWith(p))
}
