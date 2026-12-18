import { NextRequest, NextResponse } from 'next/server'
import {
  recordAdmsHeartbeatPersistent,
  queueAdmsCommandPersistent,
} from '@/lib/essl-adms-store'
import { POST as handleEsslWebhook } from '@/app/api/webhooks/essl/route'
import { prisma } from '@/lib/prisma'
import { DEFAULT_ESSL_CONFIG } from '@/lib/essl'

export const dynamic = 'force-dynamic'

/**
 * GET /iclock/cdata?SN=<SerialNumber>&options=all
 * Native eSSL / ZKTeco ADMS Direct Cloud Handshake
 * Allows the physical eSSL biometric door machine to connect directly to https://dna360.in
 * with ZERO Windows PC, ZERO SQL Server, and ZERO IIS setup required.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const sn = searchParams.get('SN') || searchParams.get('sn') || 'SDE7261100390'
  const ip = req.headers.get('x-forwarded-for') || undefined

  const { isFirstConnect } = await recordAdmsHeartbeatPersistent(sn, ip, 'GET /iclock/cdata')
  console.log(`[eSSL ADMS] Handshake from SN=${sn} IP=${ip || 'direct'} firstConnect=${isFirstConnect}`)

  // Automatically trigger a 1-time confirmation door unlock ONLY on the very first DB-recorded connection
  if (isFirstConnect) {
    await queueAdmsCommandPersistent(sn, 'AC_UNLOCK')
  }

  const handshakeResponse = [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=None`,
    `OPERLOGStamp=9999`,
    `ATTPHOTOStamp=None`,
    `ErrorDelay=30`,
    `Delay=2`,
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
  const { searchParams } = new URL(req.url)
  const sn = searchParams.get('SN') || searchParams.get('sn') || 'SDE7261100390'
  const table = (searchParams.get('table') || 'ATTLOG').toUpperCase()
  const ip = req.headers.get('x-forwarded-for') || undefined

  await recordAdmsHeartbeatPersistent(sn, ip, `POST /iclock/cdata (${table})`)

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

  // Resolve internal shared secret so forwarded ADMS punches pass fail-closed webhook auth
  let dbWebhookSecret = ''
  try {
    const row = await prisma.coachNote.findUnique({ where: { id: 'cfg_essl_config' } })
    if (row?.body) {
      dbWebhookSecret = String(JSON.parse(row.body)?.webhookSecret || '')
    }
  } catch {
    // ignore DB lookup fallback
  }
  const internalSecret =
    process.env.ESSL_WEBHOOK_SECRET || dbWebhookSecret || DEFAULT_ESSL_CONFIG.webhookSecret || ''

  let processedCount = 0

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
          ...(internalSecret ? { 'x-essl-secret': internalSecret } : {}),
        },
        body: JSON.stringify(syntheticPayload),
      })
      await handleEsslWebhook(internalReq)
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

