import { NextRequest, NextResponse } from 'next/server'
import {
  recordAdmsHeartbeatPersistent,
  acknowledgeAdmsCommandPersistent,
} from '@/lib/essl-adms-store'
import { validateAdmsRequest } from '@/lib/essl-adms-auth'

export const dynamic = 'force-dynamic'

/**
 * POST /iclock/devicecmd?SN=<SerialNumber>
 * Receives execution confirmation from the physical eSSL door machine after running a command.
 */
export async function POST(req: NextRequest) {
  const auth = await validateAdmsRequest(req)
  if (!auth.ok) return auth.response

  const ackBody = await req.text().catch(() => '')
  await Promise.all([
    recordAdmsHeartbeatPersistent(auth.sn, auth.ip, 'POST /iclock/devicecmd'),
    acknowledgeAdmsCommandPersistent(auth.sn, ackBody),
  ])

  return new NextResponse('OK\n', {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

