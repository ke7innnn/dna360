/* ============================================================
   DNA 360 — Server-Side Auth OTP & Account Resolution Engine
   - Cryptographic 6-digit OTP via crypto.randomInt
   - Only salted SHA-256 hash stored (never plaintext OTP)
   - Constant-time verification via crypto.timingSafeEqual
   - 10-minute expiry, max 5 wrong attempts, 60-second resend cooldown
   - One-time atomic burn on match
   - Dispatches via Meta WhatsApp Cloud API Authentication template
   ============================================================ */

import crypto from 'crypto'
import { SEEDED_USERS, normaliseIndianPhone } from '@/lib/auth'
import { getStoredMembers } from '@/lib/members'
import { prisma } from '@/lib/prisma'

export const SHARED_DESK_PHONES = new Set([
  '+919324462384',
  '+918422824228',
  '9324462384',
  '8422824228',
])

const STAFF_ALIASES: Record<string, string> = {
  'jateen gaonkar': 'jateen gaokar',
  'jateen kadam': 'jateen gaokar',
  'aditya shinde': 'aditya sarmalkar',
  'vaibhav pawar': 'vaibhav gawade',
  'mohd hussain ansari': 'hussain ansari',
  'hussain shaikh': 'hussain ansari',
  'liladhar gaikwad': 'liladhar kahiram mestry',
  'suresh patil': 'suresh jivanvar',
  'kishun safi': 'kisan safi',
  'dashrath lolam': 'dasharath lolam',
  'pandurang sankpal': 'pandurang sakpal',
}

const OTP_TTL_MS = 10 * 60 * 1000 // 10 minutes
const OTP_COOLDOWN_MS = 60 * 1000 // 60 seconds
const OTP_MAX_ATTEMPTS = 5

export interface ResolvedAccount {
  id: string
  type: 'STAFF' | 'MEMBER'
  name: string
  email: string | null
  phone: string
  roleSlug: string
  code: string
  canReceiveWhatsAppOtp: boolean
}

interface StoredOtpRecord {
  userId: string
  salt: string
  hash: string
  expiresAt: number
  createdAt: number
  attempts: number
  maxAttempts: number
  used: boolean
}

const g = globalThis as unknown as {
  __dna360_otp_store?: Map<string, StoredOtpRecord>
}
if (!g.__dna360_otp_store) {
  g.__dna360_otp_store = new Map<string, StoredOtpRecord>()
}
const memoryOtpStore = g.__dna360_otp_store

function hashOtpWithSalt(otp: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex')
}

function isPersonalReachablePhone(phone: string, type: 'STAFF' | 'MEMBER'): boolean {
  const digits = (phone || '').replace(/\D/g, '')
  let local10 = digits
  if (local10.length === 14 && local10.startsWith('0091')) local10 = local10.slice(4)
  else if (local10.length === 13 && local10.startsWith('910')) local10 = local10.slice(3)
  else if (local10.length === 12 && local10.startsWith('91')) local10 = local10.slice(2)
  else if (local10.length === 11 && local10.startsWith('0')) local10 = local10.slice(1)
  if (local10.length !== 10) return false
  if (type === 'STAFF') {
    const norm = normaliseIndianPhone(phone)
    if (SHARED_DESK_PHONES.has(phone.trim()) || SHARED_DESK_PHONES.has(norm) || SHARED_DESK_PHONES.has(local10)) {
      return false
    }
  }
  return true
}

/**
 * Resolves an active login-enabled staff or non-blacklisted member account
 * from email, employee/member code, full name, or personal phone number.
 */
export async function resolveAccountByIdentifier(identifier: string): Promise<ResolvedAccount | null> {
  const trimmed = String(identifier || '').trim()
  if (!trimmed) return null

  const cleanId = trimmed.toLowerCase().replace(/\s+/g, ' ')
  const cleanPhone = normaliseIndianPhone(trimmed)
  const resolvedStaffQuery = STAFF_ALIASES[cleanId] || cleanId

  // 1. Check active login-enabled staff
  const staff = SEEDED_USERS.find((u) => {
    if (u.status !== 'active' || u.requires_login === false) return false
    const uName = (u.name || '').toLowerCase().replace(/\s+/g, ' ').trim()
    const uEmail = (u.email || '').toLowerCase().trim()
    const uEmpCode = (u.employeeCode || '').toLowerCase().trim()
    const uPhone = (u.phone || '').trim()
    const isSharedDesk =
      SHARED_DESK_PHONES.has(uPhone) || SHARED_DESK_PHONES.has(cleanPhone) || SHARED_DESK_PHONES.has(trimmed)
    return (
      uName === cleanId ||
      uName === resolvedStaffQuery ||
      (Boolean(uEmail) && uEmail === cleanId) ||
      (Boolean(uEmpCode) && uEmpCode === cleanId) ||
      (!isSharedDesk && (uPhone === cleanPhone || uPhone === trimmed))
    )
  })

  if (staff) {
    return {
      id: staff.id,
      type: 'STAFF',
      name: staff.name,
      email: staff.email || null,
      phone: staff.phone || '',
      roleSlug: staff.role.slug,
      code: staff.employeeCode || staff.id,
      canReceiveWhatsAppOtp: isPersonalReachablePhone(staff.phone || '', 'STAFF'),
    }
  }

  // 2. Check Member directory (PostgreSQL first in production, then seeded/local fallback)
  let member: any = null
  if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
    try {
      const dbMember = await prisma.member.findFirst({
        where: {
          OR: [
            { email: { equals: cleanId, mode: 'insensitive' } },
            { phone: cleanPhone },
            { phone: trimmed },
            { memberCode: { equals: cleanId, mode: 'insensitive' } },
            { name: { equals: cleanId, mode: 'insensitive' } },
          ],
        },
      })
      if (dbMember) {
        if (dbMember.blacklisted || String(dbMember.status || '').toLowerCase() === 'blacklisted') {
          return null
        }
        member = {
          id: dbMember.id,
          name: dbMember.name,
          email: dbMember.email || null,
          phone: dbMember.phone || '',
          code: dbMember.memberCode,
        }
      }
    } catch {
      // Fall through to local store
    }
  }

  if (!member) {
    const found = getStoredMembers().find((m) => {
      if (m.blacklisted || m.status === 'blacklisted') return false
      const mName = (m.name || '').toLowerCase().replace(/\s+/g, ' ').trim()
      const mEmail = (m.email || '').toLowerCase().trim()
      const mPhone = (m.phone || '').trim()
      const mCode = (m.member_code || '').toLowerCase().trim()
      return (
        mName === cleanId ||
        (Boolean(mEmail) && mEmail === cleanId) ||
        mPhone === cleanPhone ||
        mPhone === trimmed ||
        mCode === cleanId
      )
    })
    if (found) {
      member = {
        id: found.id,
        name: found.name,
        email: found.email || null,
        phone: found.phone || '',
        code: found.member_code,
      }
    }
  }

  if (member) {
    return {
      id: member.id,
      type: 'MEMBER',
      name: member.name,
      email: member.email,
      phone: member.phone,
      roleSlug: 'member',
      code: member.code || member.id,
      canReceiveWhatsAppOtp: isPersonalReachablePhone(member.phone, 'MEMBER'),
    }
  }

  return null
}

async function loadOtpRecord(userId: string): Promise<StoredOtpRecord | null> {
  if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
    try {
      const row = await prisma.coachNote.findUnique({
        where: { id: `auth_otp_${userId}` },
      })
      if (row?.body) {
        const parsed = JSON.parse(row.body) as StoredOtpRecord
        if (parsed && parsed.hash && parsed.salt) {
          memoryOtpStore.set(userId, parsed)
          return parsed
        }
      }
    } catch {
      // fall back to memory
    }
  }
  return memoryOtpStore.get(userId) || null
}

async function persistOtpRecord(userId: string, record: StoredOtpRecord): Promise<void> {
  memoryOtpStore.set(userId, record)
  if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
    try {
      const serialized = JSON.stringify(record)
      await prisma.coachNote.upsert({
        where: { id: `auth_otp_${userId}` },
        create: {
          id: `auth_otp_${userId}`,
          authorId: 'AUTH_OTP',
          memberId: userId,
          body: serialized,
        },
        update: {
          body: serialized,
        },
      })
    } catch {
      // non-fatal; memory copy still enforces check on same container
    }
  }
}

/**
 * Generates and stores a new 6-digit OTP hash for the account.
 * Enforces a 60-second resend cooldown per account.
 */
export async function generateAndStoreOtp(
  user: Pick<ResolvedAccount, 'id'>
): Promise<{ otp: string | null; cooldownRemainingSec?: number }> {
  const now = Date.now()
  const existing = await loadOtpRecord(user.id)
  if (existing && !existing.used && now - existing.createdAt < OTP_COOLDOWN_MS) {
    return {
      otp: null,
      cooldownRemainingSec: Math.ceil((OTP_COOLDOWN_MS - (now - existing.createdAt)) / 1000),
    }
  }

  const otp = String(crypto.randomInt(100000, 1000000))
  const salt = crypto.randomBytes(16).toString('hex')
  const record: StoredOtpRecord = {
    userId: user.id,
    salt,
    hash: hashOtpWithSalt(otp, salt),
    expiresAt: now + OTP_TTL_MS,
    createdAt: now,
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    used: false,
  }
  await persistOtpRecord(user.id, record)
  return { otp }
}

/**
 * Constant-time verification and single-use burn of an OTP.
 */
export async function verifyAndConsumeOtp(
  userId: string,
  submittedOtp: string
): Promise<{ valid: boolean; reason?: string }> {
  const cleanOtp = String(submittedOtp || '').trim()
  if (!/^\d{6}$/.test(cleanOtp)) {
    return { valid: false, reason: 'INVALID_FORMAT' }
  }

  const record = await loadOtpRecord(userId)
  if (!record || record.used) {
    return { valid: false, reason: 'NOT_FOUND_OR_USED' }
  }

  const now = Date.now()
  if (now > record.expiresAt) {
    record.used = true
    await persistOtpRecord(userId, record)
    return { valid: false, reason: 'EXPIRED' }
  }

  if (record.attempts >= record.maxAttempts) {
    record.used = true
    await persistOtpRecord(userId, record)
    return { valid: false, reason: 'MAX_ATTEMPTS' }
  }

  const computedHash = hashOtpWithSalt(cleanOtp, record.salt)
  const expectedBuf = Buffer.from(record.hash, 'utf-8')
  const actualBuf = Buffer.from(computedHash, 'utf-8')
  const isMatch = expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf)

  if (!isMatch) {
    record.attempts += 1
    if (record.attempts >= record.maxAttempts) {
      record.used = true
    }
    await persistOtpRecord(userId, record)
    return { valid: false, reason: 'MISMATCH' }
  }

  record.used = true
  await persistOtpRecord(userId, record)
  return { valid: true }
}

/**
 * Generates a unique 14-character temporary password guaranteed to pass complexity rules.
 * Uses unambiguous characters (excludes 0/O/1/l/I) so it is easy to read and share on WhatsApp.
 */
export function generateSecureTempPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const digits = '23456789'
  const all = upper + lower + digits
  let body = ''
  body += upper[crypto.randomInt(0, upper.length)]
  body += lower[crypto.randomInt(0, lower.length)]
  body += digits[crypto.randomInt(0, digits.length)]
  for (let i = 0; i < 6; i++) {
    body += all[crypto.randomInt(0, all.length)]
  }
  return `Dna#${body}!`
}

/**
 * Dispatches a 6-digit OTP using Meta WhatsApp Cloud API Authentication template.
 * Defaults to template name `dna360_otp_verification` (overridable via WHATSAPP_OTP_TEMPLATE_NAME).
 */
export async function sendWhatsAppOtp(
  phone: string,
  otp: string
): Promise<{ sent: boolean; channel: string; error?: string }> {
  if (process.env.NODE_ENV === 'test') {
    return { sent: true, channel: 'TEST_MOCK' }
  }

  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN
  if (!phoneId || !accessToken) {
    return { sent: false, channel: 'UNCONFIGURED', error: 'WhatsApp credentials missing' }
  }

  const cleanDigits = (phone || '').replace(/\D/g, '')
  if (cleanDigits.length < 10) {
    return { sent: false, channel: 'INVALID_PHONE', error: 'Invalid phone number' }
  }
  const to = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits
  const templateName = process.env.WHATSAPP_OTP_TEMPLATE_NAME || 'dna360_otp_verification'
  const templateLang = process.env.WHATSAPP_OTP_TEMPLATE_LANG || 'en_US'

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: templateLang },
      components: [
        {
          type: 'body',
          parameters: [{ type: 'text', text: otp }],
        },
        {
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: otp }],
        },
      ],
    },
  }

  try {
    const res = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      const errMsg = errData?.error?.message || `Meta API HTTP ${res.status}`
      console.warn('[WhatsApp OTP] Dispatch warning:', errMsg)
      return { sent: false, channel: 'META_ERROR', error: errMsg }
    }

    return { sent: true, channel: 'META_WHATSAPP_CLOUD' }
  } catch (err: any) {
    console.warn('[WhatsApp OTP] Network warning:', err?.message)
    return { sent: false, channel: 'NETWORK_ERROR', error: err?.message }
  }
}

/**
 * Test-only helper to inspect OTP record presence/expiry or reset cooldown.
 */
export function _clearOtpStoreForTests(): void {
  if (process.env.NODE_ENV === 'test') {
    memoryOtpStore.clear()
  }
}
