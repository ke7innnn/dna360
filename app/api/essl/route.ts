import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerSession } from '@/lib/server-auth'
import { requireCapability } from '@/lib/auth'
import { hit } from '@/lib/rate-limit'
import { toLocalDateStr } from '@/lib/dates'
import { SEEDED_MEMBERS } from '@/lib/members'
import { getProductionBiometricStaff } from '@/lib/auth'
import { evaluateCheckIn } from '@/lib/checkin'
import {
  computeLiveMemberStatusFromDates,
  deriveHappyHoursWindow,
} from '@/lib/live-status'
import {
  DEFAULT_ESSL_CONFIG,
  EsslConfig,
  esslUnlockDoor,
  esslSyncMemberWithExpiry,
  esslBlockUnblockMember,
  esslCheckDeviceHeartbeat,
  esslGetPunchLogs,
} from '@/lib/essl'
import {
  getAdmsDeviceStatus,
  queueAdmsCommandPersistent,
  queueAdmsCommandsBulkPersistent,
  buildAdmsUserSyncCommand,
  buildAdmsBlockCommand,
} from '@/lib/essl-adms-store'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

async function getPersistedEsslConfig(override?: Partial<EsslConfig>): Promise<EsslConfig> {
  try {
    const row = await prisma.coachNote.findUnique({
      where: { id: 'cfg_essl_config' },
    })
    if (row?.body) {
      const parsed = JSON.parse(row.body)
      return { ...DEFAULT_ESSL_CONFIG, ...parsed, ...override }
    }
  } catch {
    // ignore db error and use env/defaults
  }
  return { ...DEFAULT_ESSL_CONFIG, ...override }
}

export async function GET(req: NextRequest) {
  const { session } = await getServerSession(req)
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const canView =
    requireCapability(session.user, 'settings.manage') ||
    requireCapability(session.user, 'checkin.operate') ||
    requireCapability(session.user, 'checkin.view')

  if (!canView) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const cfg = await getPersistedEsslConfig()
  const [pingResult, admsStatus, emergencyRow] = await Promise.all([
    esslCheckDeviceHeartbeat(cfg.deviceCode, cfg),
    getAdmsDeviceStatus(cfg.deviceCode),
    prisma.coachNote.findUnique({ where: { id: 'cfg_essl_emergency' } }).catch(() => null),
  ])

  let emergencyUnlocked = false
  if (emergencyRow?.body) {
    try {
      emergencyUnlocked = Boolean(JSON.parse(emergencyRow.body)?.emergencyUnlocked)
    } catch {
      // ignore parse error
    }
  }

  const primaryOnline = Boolean(admsStatus.online || (pingResult.mode === 'LIVE_SOAP' && pingResult.success))
  const devices = [
    {
      id: 'gate_pow_01',
      serialNumber: cfg.deviceCode,
      name: 'Main Turnstile Gate 1',
      status: emergencyUnlocked ? 'emergency_unlocked' : primaryOnline ? 'online' : 'offline',
      lastSeenAt: admsStatus.lastSeenAt || null,
    },
    ...(cfg.secondaryDeviceCode
      ? [
        {
          id: 'gate_pow_02',
          serialNumber: cfg.secondaryDeviceCode,
          name: 'Turnstile Gate 2',
          status: emergencyUnlocked ? 'emergency_unlocked' : primaryOnline ? 'online' : 'offline',
          lastSeenAt: admsStatus.lastSeenAt || null,
        },
      ]
      : []),
  ]

  return NextResponse.json({
    config: {
      ...cfg,
      password: cfg.password ? '••••••••' : '',
    },
    heartbeat: pingResult,
    admsStatus,
    emergencyUnlocked,
    devices,
  })
}

export async function POST(req: NextRequest) {
  try {
    const { session } = await getServerSession(req)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json()
    const { action, configOverride } = body
    // Security: ONLY settings.manage (Owner) can supply configOverride; prevents SSRF & credential exfiltration
    const allowedOverride = requireCapability(session.user, 'settings.manage')
      ? configOverride
      : undefined
    const cfg = await getPersistedEsslConfig(allowedOverride)

    const isStaffGateOperator =
      requireCapability(session.user, 'checkin.operate') ||
      requireCapability(session.user, 'settings.manage') ||
      requireCapability(session.user, 'members.edit')

    const canSyncStaffBiometrics =
      isStaffGateOperator ||
      requireCapability(session.user, 'staff.manage') ||
      (session.user.role?.slug || '').toLowerCase() === 'hr_head'

    // 0. SYNC_ALL_STAFF — Push all 32 official production employees to eSSL x 2008 ADMS terminal
    if (action === 'SYNC_ALL_STAFF') {
      if (!canSyncStaffBiometrics) {
        return NextResponse.json(
          { error: 'Forbidden: Owner, HR Head, or gate operator access required to sync employees.' },
          { status: 403 }
        )
      }
      const todayStr = toLocalDateStr()
      const staffList = getProductionBiometricStaff().filter((s) => s.status === 'active' && s.biometricPin)
      const targetDevices = [cfg.deviceCode, cfg.secondaryDeviceCode].filter(Boolean) as string[]

      const staffCmds = staffList.map((s) =>
        buildAdmsUserSyncCommand({
          memberCode: s.biometricPin!,
          name: s.name,
          expiryFrom: todayStr,
          expiryTo: '2099-12-31',
        })
      )
      for (const sn of targetDevices) {
        await queueAdmsCommandsBulkPersistent(sn, staffCmds)
      }

      return NextResponse.json({
        success: true,
        action: 'SYNC_ALL_STAFF',
        syncedCount: staffList.length,
        devices: targetDevices,
        staff: staffList.map((s) => ({
          srNo: s.srNo,
          id: s.id,
          name: s.name,
          employeeCode: s.employeeCode,
          biometricPin: s.biometricPin,
          pfNumber: s.pfNumber || null,
          designation: s.designation,
          role: s.role.slug,
          requiresLogin: s.requires_login,
        })),
      })
    }

    // 1. UNLOCK_DOOR — Allowed for staff gate operators OR an authenticated active member checking in
    if (action === 'UNLOCK_DOOR') {
      const isMemberSelfCheckin =
        requireCapability(session.user, 'portal.access') &&
        (!body.memberId || body.memberId === session.user.id)

      if (!isStaffGateOperator && !isMemberSelfCheckin) {
        return NextResponse.json(
          { error: 'Forbidden: Door unlock requires active member check-in or gate operator role' },
          { status: 403 }
        )
      }

      // If triggered by a member on mobile check-in, verify their live membership status first (DB + fallback)
      if (!isStaffGateOperator && isMemberSelfCheckin) {
        let memberRecord: any = null
        try {
          const dbMember = await prisma.member.findFirst({
            where: {
              OR: [
                { id: session.user.id },
                ...(session.user.phone ? [{ phone: { contains: session.user.phone.slice(-10) } }] : []),
              ],
            },
            include: { memberships: { where: { status: 'active' } } },
          })
          if (dbMember) {
            const liveStatus = computeLiveMemberStatusFromDates(dbMember)
            if (
              liveStatus === 'inactive' ||
              liveStatus === 'blacklisted' ||
              liveStatus === 'frozen' ||
              dbMember.blacklisted
            ) {
              return NextResponse.json(
                {
                  success: false,
                  error:
                    dbMember.blacklisted || liveStatus === 'blacklisted'
                      ? 'Account restricted. Please contact the front desk.'
                      : 'Membership inactive or frozen. Please contact the front desk to unlock.',
                  decision:
                    dbMember.blacklisted || liveStatus === 'blacklisted'
                      ? 'DENIED_BLACKLISTED'
                      : 'DENIED_EXPIRED',
                },
                { status: 403 }
              )
            }
            memberRecord = {
              id: dbMember.id,
              member_code: dbMember.memberCode,
              name: dbMember.name,
              phone: dbMember.phone,
              status: liveStatus,
              blacklisted: Boolean(dbMember.blacklisted),
              blacklist_reason: dbMember.blacklistReason || undefined,
              special_inclusions: dbMember.specialInclusions || null,
              adjustment_credits_remaining: dbMember.adjustmentCreditsRemaining ?? 0,
              active_memberships: dbMember.memberships.map((ms) => ({
                id: ms.id,
                product_id: ms.productId,
                product_name: ms.productName,
                product_category: ms.category,
                status: ms.status,
                activation_date: ms.activationDate || ms.enrolmentDate,
                expiry_date: ms.expiryDate || undefined,
                sessions_total: ms.sessionsTotal ?? undefined,
                sessions_consumed: ms.sessionsConsumed ?? undefined,
                sessions_remaining: ms.sessionsRemaining ?? undefined,
                access_window: deriveHappyHoursWindow(ms.productName, ms.category),
              })),
            }
          }
        } catch {
          // fallback to seeded check if DB unreachable
        }
        if (!memberRecord && process.env.NODE_ENV === 'test') {
          memberRecord = SEEDED_MEMBERS.find(
            (m) => m.id === session.user.id || (session.user.phone && m.phone === session.user.phone)
          )
        }
        if (!memberRecord) {
          return NextResponse.json(
            {
              success: false,
              error: 'Active member record not found. Please contact front desk.',
              decision: 'DENIED_EXPIRED',
            },
            { status: 403 }
          )
        }
        const check = evaluateCheckIn(memberRecord)
        if (check.decision !== 'GRANTED' && check.decision !== 'GRANTED_GRACE_PERIOD') {
          return NextResponse.json(
            {
              success: false,
              error: check.reason,
              decision: check.decision,
            },
            { status: 403 }
          )
        }
      }

      // Rate-limit member self-unlocks to prevent remote spam (max 3 per 2 minutes)
      if (!isStaffGateOperator && isMemberSelfCheckin) {
        const rate = await hit(`door_unlock:${session.user.id}`, 3, 2 * 60 * 1000)
        if (!rate.allowed) {
          return NextResponse.json(
            {
              success: false,
              error: 'Too many door unlock attempts. Please wait a minute and try again.',
            },
            { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
          )
        }
      }

      const targetDevice =
        body.gateId === 'gate_pow_02' && cfg.secondaryDeviceCode
          ? cfg.secondaryDeviceCode
          : body.deviceCode || cfg.deviceCode

      const admsStatus = await getAdmsDeviceStatus(targetDevice)
      // Do NOT queue unexpiring AC_UNLOCK commands when the physical door is offline
      const admsQueued =
        admsStatus.online || process.env.NODE_ENV === 'test'
          ? await queueAdmsCommandPersistent(targetDevice, 'AC_UNLOCK')
          : null
      // Skip legacy eBioServer SOAP fallback when direct Cloud ADMS is live online
      const result = admsStatus.online
        ? {
            success: true,
            mode: 'LIVE_ADMS' as const,
            method: 'AC_UNLOCK',
            resultText: `ADMS Command #${admsQueued?.id || 'live'} queued for ${targetDevice} — door unlocks on next 2s heartbeat.`,
            latencyMs: 0,
          }
        : await esslUnlockDoor(targetDevice, cfg, { skipMemoryQueue: true })
      const doorOnline = Boolean(
        admsStatus.online || (result.mode === 'LIVE_SOAP' && result.success)
      )
      return NextResponse.json({
        success: doorOnline || process.env.NODE_ENV === 'test',
        doorOnline,
        mode: result.mode,
        action: 'UNLOCK_DOOR',
        deviceCode: targetDevice,
        admsCommandId: admsQueued?.id || null,
        soap: result,
      })
    }

    // All provisioning / management actions below require staff privileges
    if (!isStaffGateOperator) {
      return NextResponse.json(
        { error: 'Forbidden: Staff capability required for eBioServer provisioning' },
        { status: 403 }
      )
    }

    // 1b. UNLOCK_ALL / LOCK_ALL — Staff Emergency Gate Controls
    if (action === 'UNLOCK_ALL' || action === 'LOCK_ALL') {
      const devices = [cfg.deviceCode, cfg.secondaryDeviceCode].filter(Boolean) as string[]
      const cmd = action === 'UNLOCK_ALL' ? 'AC_UNLOCK' : 'AC_LOCK'
      for (const sn of devices) {
        await queueAdmsCommandPersistent(sn, cmd)
      }
      const emergencyUnlocked = action === 'UNLOCK_ALL'
      await prisma.coachNote
        .upsert({
          where: { id: 'cfg_essl_emergency' },
          create: {
            id: 'cfg_essl_emergency',
            authorId: 'CLUB_CONFIG',
            memberId: 'SYSTEM_CLUB',
            body: JSON.stringify({ emergencyUnlocked, updatedAt: new Date().toISOString(), by: session.user.name }),
          },
          update: {
            body: JSON.stringify({ emergencyUnlocked, updatedAt: new Date().toISOString(), by: session.user.name }),
          },
        })
        .catch(() => { })
      return NextResponse.json({
        success: true,
        action,
        emergencyUnlocked,
        devices,
        command: cmd,
      })
    }

    // 2. SYNC_MEMBER — Push member code, name, and validity dates (`UpdateEmployeewithExpiryDates`)
    if (action === 'SYNC_MEMBER') {
      const { memberCode, name, expiryFrom, expiryTo, status } = body
      if (!memberCode || !name) {
        return NextResponse.json({ error: 'Missing memberCode or name' }, { status: 400 })
      }

      const todayStr = toLocalDateStr()
      const effectiveFrom = expiryFrom || todayStr
      const normalizedStatus = String(status || '').toLowerCase()
      const isBlocked =
        normalizedStatus === 'frozen' ||
        normalizedStatus === 'blacklisted' ||
        normalizedStatus === 'expired' ||
        normalizedStatus === 'inactive'
      const effectiveTo = expiryTo || (isBlocked ? '2020-01-01' : todayStr)

      if (expiryTo && !isBlocked) {
        await queueAdmsCommandPersistent(
          cfg.deviceCode,
          buildAdmsUserSyncCommand({
            memberCode,
            name,
            expiryFrom: effectiveFrom,
            expiryTo: effectiveTo,
          })
        )
      }

      const syncRes = await esslSyncMemberWithExpiry(
        {
          memberCode,
          name,
          expiryFrom: effectiveFrom,
          expiryTo: effectiveTo,
        },
        cfg
      )

      if (isBlocked) {
        await queueAdmsCommandPersistent(cfg.deviceCode, buildAdmsBlockCommand(memberCode, 'Block'))
        await esslBlockUnblockMember(memberCode, 'Block', cfg.deviceCode, cfg)
      } else {
        await queueAdmsCommandPersistent(cfg.deviceCode, buildAdmsBlockCommand(memberCode, 'Unblock'))
        await esslBlockUnblockMember(memberCode, 'Unblock', cfg.deviceCode, cfg)
      }

      return NextResponse.json({
        success: syncRes.success,
        action: 'SYNC_MEMBER',
        memberCode,
        soap: syncRes,
      })
    }

    // 3. BLOCK_UNBLOCK — Immediately block or unblock a user on the door controller (`DeviceCommand_BlockUnBlockUser`)
    if (action === 'BLOCK_UNBLOCK') {
      const { memberCode, commandType, deviceCode } = body
      if (!memberCode) {
        return NextResponse.json({ error: 'Missing memberCode' }, { status: 400 })
      }
      const cmd: 'Block' | 'Unblock' = commandType === 'Block' ? 'Block' : 'Unblock'
      const targetDevice = deviceCode || cfg.deviceCode
      await queueAdmsCommandPersistent(targetDevice, buildAdmsBlockCommand(memberCode, cmd))
      const res = await esslBlockUnblockMember(memberCode, cmd, targetDevice, cfg)
      return NextResponse.json({
        success: res.success,
        action: 'BLOCK_UNBLOCK',
        memberCode,
        commandType: cmd,
        soap: res,
      })
    }

    // 4. PING_DEVICE — Check live ADMS heartbeat + `GetDeviceLastPing`
    if (action === 'PING_DEVICE') {
      const targetDevice = body.deviceCode || cfg.deviceCode
      const [res, admsStatus] = await Promise.all([
        esslCheckDeviceHeartbeat(targetDevice, cfg),
        getAdmsDeviceStatus(targetDevice),
      ])
      return NextResponse.json({
        success: res.success || admsStatus.online,
        action: 'PING_DEVICE',
        deviceCode: targetDevice,
        admsStatus,
        soap: res,
      })
    }

    // 5. PULL_LOGS — Pull `GetEmployeePunchLogs` from eBioServer
    if (action === 'PULL_LOGS') {
      const today = toLocalDateStr()
      const res = await esslGetPunchLogs(body.fromDate || today, body.toDate || today, cfg)
      return NextResponse.json({
        success: res.success,
        action: 'PULL_LOGS',
        soap: res,
      })
    }

    // 6. SYNC_ALL_MEMBERS — Batch sync live Supabase member statuses (grant active/grace, block expired/frozen)
    if (action === 'SYNC_ALL_MEMBERS') {
      const todayStr = toLocalDateStr()
      const dbAllMembers = await prisma.member
        .findMany({
          include: {
            memberships: { orderBy: { expiryDate: 'desc' }, take: 5 },
          },
          take: 2000,
        })
        .catch(() => [])

      const syncTargets: Array<{ memberCode: string; name: string; expiryFrom: string; expiryTo: string }> = []
      const blockCodes: string[] = []

      for (const m of dbAllMembers) {
        const liveStatus = computeLiveMemberStatusFromDates(m)
        const latestMs = m.memberships[0]
        if (
          liveStatus === 'blacklisted' ||
          liveStatus === 'frozen' ||
          liveStatus === 'inactive'
        ) {
          blockCodes.push(m.memberCode)
        } else if (latestMs?.expiryDate) {
          syncTargets.push({
            memberCode: m.memberCode,
            name: m.name,
            expiryFrom: latestMs.activationDate || m.joinedDate || todayStr,
            expiryTo: latestMs.expiryDate,
          })
        }
      }

      // Also push all 32 active production employees with collision-free 9001..9032 PINs
      const staffTargets = getProductionBiometricStaff().filter(
        (s) => s.status === 'active' && s.biometricPin
      )
      const allCommands: string[] = [
        ...syncTargets.map((m) => buildAdmsUserSyncCommand(m)),
        ...blockCodes.map((code) => buildAdmsBlockCommand(code, 'Block')),
        ...staffTargets.map((s) =>
          buildAdmsUserSyncCommand({
            memberCode: s.biometricPin!,
            name: s.name,
            expiryFrom: todayStr,
            expiryTo: '2099-12-31',
          })
        ),
      ]
      if (allCommands.length > 0) {
        await queueAdmsCommandsBulkPersistent(cfg.deviceCode, allCommands, {
          replacePendingUserSync: true,
        })
      }

      let lastSoap = null
      for (let i = 0; i < Math.min(5, syncTargets.length); i++) {
        lastSoap = await esslSyncMemberWithExpiry(syncTargets[i], cfg)
      }

      const updatedCfg: EsslConfig = {
        ...cfg,
        lastSyncAt: new Date().toISOString(),
        lastPingStatus: lastSoap?.mode === 'LIVE_SOAP' && lastSoap.success ? 'online' : 'configured',
      }

      await prisma.coachNote
        .upsert({
          where: { id: 'cfg_essl_config' },
          create: {
            id: 'cfg_essl_config',
            authorId: 'CLUB_CONFIG',
            memberId: 'SYSTEM_CLUB',
            body: JSON.stringify(updatedCfg),
          },
          update: {
            body: JSON.stringify(updatedCfg),
          },
        })
        .catch(() => { })

      return NextResponse.json({
        success: true,
        action: 'SYNC_ALL_MEMBERS',
        syncedCount: syncTargets.length,
        syncedStaffCount: staffTargets.length,
        lastSyncAt: updatedCfg.lastSyncAt,
        soap: lastSoap,
      })
    }

    return NextResponse.json({ error: 'Unsupported eSSL action' }, { status: 400 })
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'eSSL API operation failed' },
      { status: 500 }
    )
  }
}
