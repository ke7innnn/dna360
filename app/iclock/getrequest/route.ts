import { NextRequest, NextResponse } from 'next/server'
import {
  dequeueAdmsCommandsPersistent,
  recordAdmsHeartbeatPersistent,
} from '@/lib/essl-adms-store'
import { validateAdmsRequest } from '@/lib/essl-adms-auth'

export const dynamic = 'force-dynamic'

/**
 * GET /iclock/getrequest?SN=<SerialNumber>
 * Polled every 2 seconds by the physical eSSL door machine.
 * Delivers queued commands (door unlock, member provision with expiry, or expired member block).
 */
export async function GET(req: NextRequest) {
  const auth = await validateAdmsRequest(req)
  if (!auth.ok) return auth.response

  await recordAdmsHeartbeatPersistent(auth.sn, auth.ip, 'GET /iclock/getrequest')

  const commands = await dequeueAdmsCommandsPersistent(auth.sn, 15)
  if (commands.length === 0) {
    return new NextResponse('OK\n', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  const body = commands.map((c) => `C:${c.id}:${c.command}`).join('\n') + '\n'
  return new NextResponse(body, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

