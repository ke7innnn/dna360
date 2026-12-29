import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { prisma } from '@/lib/prisma'
import { DEFAULT_ESSL_CONFIG } from '@/lib/essl'

// Runtime-only internal secret so validated /iclock/cdata punches can forward to /api/webhooks/essl
// without ever leaking or requiring bypasses on public webhook requests.
const gAdms = globalThis as unknown as { __dna360_internal_adms_token?: string }
if (!gAdms.__dna360_internal_adms_token) {
  gAdms.__dna360_internal_adms_token = crypto.randomBytes(24).toString('hex')
}
export const INTERNAL_ADMS_FORWARD_TOKEN = gAdms.__dna360_internal_adms_token

export type AdmsValidationResult =
  | { ok: true; sn: string; ip?: string; dbWebhookSecret: string }
  | { ok: false; response: NextResponse }

function forbiddenText(): NextResponse {
  return new NextResponse('FORBIDDEN\n', {
    status: 403,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

/**
 * Validates incoming eSSL / ZKTeco ADMS cloud push requests across all `/iclock/*` routes.
 * Enforces optional IP allowlist (`ESSL_ADMS_ALLOWED_IPS`) and strict device serial allowlist
 * with NO hardcoded default fallback for missing `?SN=` parameters.
 */
export async function validateAdmsRequest(req: NextRequest): Promise<AdmsValidationResult> {
  const { searchParams } = new URL(req.url)
  const rawSn = (searchParams.get('SN') || searchParams.get('sn') || '').trim().toUpperCase()
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    undefined

  const allowedIpsRaw = process.env.ESSL_ADMS_ALLOWED_IPS?.trim()
  if (allowedIpsRaw) {
    const allowedSet = new Set(
      allowedIpsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
    if (!ip || !allowedSet.has(ip)) {
      return { ok: false, response: forbiddenText() }
    }
  }

  let dbWebhookSecret = ''
  let primarySn = (DEFAULT_ESSL_CONFIG.deviceCode || 'SDE7261100390').trim().toUpperCase()
  let secondarySn = (DEFAULT_ESSL_CONFIG.secondaryDeviceCode || '').trim().toUpperCase()

  try {
    const row = await prisma.coachNote.findUnique({ where: { id: 'cfg_essl_config' } })
    if (row?.body) {
      const parsed = JSON.parse(row.body)
      dbWebhookSecret = String(parsed?.webhookSecret || '')
      if (parsed?.deviceCode) primarySn = String(parsed.deviceCode).trim().toUpperCase()
      if (parsed?.secondaryDeviceCode) {
        secondarySn = String(parsed.secondaryDeviceCode).trim().toUpperCase()
      }
    }
  } catch {
    // ignore DB lookup error and use env/default serials
  }

  if (!rawSn || (rawSn !== primarySn && (!secondarySn || rawSn !== secondarySn))) {
    return { ok: false, response: forbiddenText() }
  }

  return { ok: true, sn: rawSn, ip, dbWebhookSecret }
}
