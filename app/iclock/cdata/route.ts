import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  recordAdmsHeartbeatPersistent,
} from '@/lib/essl-adms-store'
import { validateAdmsRequest, INTERNAL_ADMS_FORWARD_TOKEN } from '@/lib/essl-adms-auth'
import { POST as handleEsslWebhook } from '@/app/api/webhooks/essl/route'
import { DEFAULT_ESSL_CONFIG } from '@/lib/essl'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET /iclock/cdata?SN=<SerialNumber>&options=all
 * Native eSSL / ZKTeco ADMS Direct Cloud Handshake
 * Allows the physical eSSL biometric door machine to connect directly to https://dna360.in
 * with ZERO Windows PC, ZERO SQL Server, and ZERO IIS setup required.
 */
export async function GET(req: NextRequest) {
  const auth = await validateAdmsRequest(req)
  if (!auth.ok) return auth.response

  const { sn, ip } = auth
  const { isFirstConnect } = await recordAdmsHeartbeatPersistent(sn, ip, 'GET /iclock/cdata')
  console.log(`[eSSL ADMS] Handshake from SN=${sn} IP=${ip || 'direct'} firstConnect=${isFirstConnect}`)

  // Load persisted ATTLOG stamp; default to '9999' on first connect so an existing gym door
  // skips uploading years of pre-launch historical logs and jumps straight to live punches + /getrequest
  let savedStamp = '9999'
  try {
    const stampRow = await prisma.coachNote.findUnique({ where: { id: `adms_stamp_${sn}` } })
    const rawStamp = stampRow?.body?.trim()
    if (rawStamp && rawStamp !== '0') savedStamp = rawStamp
  } catch {
    savedStamp = '9999'
  }

  const handshakeResponse = [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${savedStamp}`,
    `OPERLOGStamp=9999`,
    `ATTPHOTOStamp=None`,
    `ErrorDelay=10`,
    `Delay=3`,
    `TransTimes=00:00;14:05`,
    `TransInterval=1`,
    `TransFlag=TransData AttLog\tOpLog\tAttPhoto\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tFPImag`,
    `TimeZone=330`,
    `Realtime=1`,
    `Encrypt=None`,
  ].join('\n')

  return new NextResponse(`${handshakeResponse}\n`, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

/**
 * POST /iclock/cdata?SN=<SerialNumber>&table=ATTLOG&Stamp=9999
 * Receives real-time tab-separated biometric punches directly from the eSSL door machine:
 * Format: <PIN>\t<YYYY-MM-DD HH:MM:SS>\t<Status>\t<VerifyMode>\t<WorkCode>
 */
export async function POST(req: NextRequest) {
  const auth = await validateAdmsRequest(req)
  if (!auth.ok) return auth.response

  const { searchParams } = new URL(req.url)
  const table = (searchParams.get('table') || 'ATTLOG').toUpperCase()
  const { sn, ip, dbWebhookSecret } = auth

  await recordAdmsHeartbeatPersistent(sn, ip, `POST /iclock/cdata (${table})`)

  const attStamp = searchParams.get('Stamp')
  if (table === 'ATTLOG' && attStamp && attStamp !== '9999') {
    await prisma.coachNote
      .upsert({
        where: { id: `adms_stamp_${sn}` },
        create: { id: `adms_stamp_${sn}`, authorId: 'ADMS_HEARTBEAT', memberId: sn, body: attStamp },
        update: { body: attStamp, readAt: new Date() },
      })
      .catch(() => {})
  }

  const rawBody = await req.text()
  if (!rawBody.trim() || table !== 'ATTLOG') {
    return new NextResponse('OK\n', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  const lines = rawBody
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  // Resolve internal shared secret so validated ADMS punches pass fail-closed webhook auth
  const internalSecret =
    process.env.ESSL_WEBHOOK_SECRET || dbWebhookSecret || DEFAULT_ESSL_CONFIG.webhookSecret || ''

  let processedCount = 0
  let forwardedLiveCount = 0
  const postStartedAt = Date.now()
  const staleCutoffMs = postStartedAt - 24 * 60 * 60 * 1000

  for (const line of lines) {
    // Skip key=value lines (e.g., OPLOG or USER lines)
    if (line.startsWith('OPLOG') || line.startsWith('USER') || line.startsWith('PIN=')) {
      processedCount++
      continue
    }

    const parts = line.split('\t')
    const userPin = (parts[0] || '').trim()
    const logDateTime = (parts[1] || new Date().toISOString()).trim()
    const punchState = (parts[2] || '0').trim() // 0 = Check-In, 1 = Check-Out
    const verifyCode = (parts[3] || '1').trim() // 1 = FP, 15 = Face, 3/4 = Card

    if (!userPin) continue

    // Fast-ack historical punches (>24h old) or excess batch items so old door memory dumps
    // never time out Vercel and block the door's live /getrequest loop
    const normalizedTs = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(logDateTime)
      ? `${logDateTime.replace(' ', 'T')}+05:30`
      : logDateTime
    const punchMs = Date.parse(normalizedTs)
    const isStaleHistorical = !Number.isNaN(punchMs) && punchMs < staleCutoffMs
    if (isStaleHistorical || forwardedLiveCount >= 20 || Date.now() - postStartedAt > 12_000) {
      processedCount++
      continue
    }

    const verifyModeMap: Record<string, string> = {
      '1': 'VS_FP',
      '15': 'VS_FACE',
      '3': 'VS_CARD',
      '4': 'VS_CARD',
      '2': 'VS_PWD',
    }

    const syntheticPayload = {
      UserId: userPin,
      LogDateTime: logDateTime,
      SerialNumber: sn,
      DeviceName: 'Main Turnstile (Powai)',
      Direction: punchState === '1' ? 'OUT' : 'IN',
      TransactionMode: verifyModeMap[verifyCode] || 'VS_FP',
    }

    try {
      const internalReq = new NextRequest(new URL('/api/webhooks/essl', req.url), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-adms-token': INTERNAL_ADMS_FORWARD_TOKEN,
          ...(internalSecret ? { 'x-essl-secret': internalSecret } : {}),
        },
        body: JSON.stringify(syntheticPayload),
      })
      await handleEsslWebhook(internalReq)
      forwardedLiveCount++
    } catch (err) {
      console.error('Direct ADMS scan forward error:', err)
    }

    processedCount++
  }

  return new NextResponse(`OK: ${processedCount || 1}\n`, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

