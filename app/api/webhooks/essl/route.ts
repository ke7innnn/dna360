import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import crypto from 'crypto'
import { INTERNAL_ADMS_FORWARD_TOKEN } from '@/lib/essl-adms-auth'
import { SEEDED_USERS } from '@/lib/auth'
import { SEEDED_MEMBERS, normalizeMember } from '@/lib/members'
import { evaluateCheckIn } from '@/lib/checkin'
import { validateAndConsumeQrToken } from '@/lib/qr-security'
import {
  computeLiveMemberStatusFromDates,
  deriveHappyHoursWindow,
} from '@/lib/live-status'
import { toLocalDateStr, localDateOffset } from '@/lib/dates'
import {
  DEFAULT_ESSL_CONFIG,
  EsslConfig,
  esslUnlockDoor,
  esslBlockUnblockMember,
  tryDecryptEsslPayload,
} from '@/lib/essl'
import {
  getAdmsDeviceStatus,
  queueAdmsCommandPersistent,
  buildAdmsBlockCommand,
} from '@/lib/essl-adms-store'
import type { AccessLogEntry, ScanType } from '@/types/attendance'

export const dynamic = 'force-dynamic'

async function loadServerEsslConfig(): Promise<EsslConfig> {
  try {
    const row = await prisma.coachNote.findUnique({
      where: { id: 'cfg_essl_config' },
    })
    if (row?.body) {
      return { ...DEFAULT_ESSL_CONFIG, ...JSON.parse(row.body) }
    }
  } catch {
    // fallback to env/default config
  }
  return DEFAULT_ESSL_CONFIG
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const match = xml.match(regex)
  return match?.[1]?.trim()
}

/**
 * GET /api/webhooks/essl
 * Health check & webhook handshake endpoint for eSSL eBioServer-New
 */
export async function GET(req: NextRequest) {
  const challenge =
    req.nextUrl.searchParams.get('challenge') ||
    req.nextUrl.searchParams.get('echo') ||
    req.nextUrl.searchParams.get('hub.challenge')

  if (challenge) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    })
  }

  const cfg = await loadServerEsslConfig()
  const admsStatus = await getAdmsDeviceStatus(cfg.deviceCode)
  return NextResponse.json({
    status: 'ok',
    service: 'DNA 360 eSSL Direct Cloud ADMS + eBioServer-New Door Webhook',
    protocol: 'Zero-PC ADMS (/iclock) + SOAP 1.1 Webservice.asmx + Real-Time JSON/XML Push',
    deviceConfigured: Boolean(cfg.deviceCode),
    locationCode: cfg.locationCode,
    autoUnlockOnQrVerify: cfg.autoUnlockOnQrVerify,
    admsOnline: Boolean(admsStatus.online),
    timestamp: new Date().toISOString(),
  })
}

/**
 * POST /api/webhooks/essl
 * Receives real-time punch / biometric / RFID / QR scan events pushed by eSSL eBioServer-New,
 * verifies membership status in DNA 360, logs the turnstile entry, and triggers `DeviceCommand_UnlockDoor`.
 */
export async function POST(req: NextRequest) {
  try {
    const cfg = await loadServerEsslConfig()
    const rawBody = await req.text()
    const contentType = (req.headers.get('content-type') || '').toLowerCase()

    let payload: Record<string, any> = {}

    if (contentType.includes('xml') || rawBody.trim().startsWith('<')) {
      payload = {
        EmployeeCode:
          extractXmlTag(rawBody, 'EmployeeCode') ||
          extractXmlTag(rawBody, 'UserId') ||
          extractXmlTag(rawBody, 'Pin'),
        DeviceCode:
          extractXmlTag(rawBody, 'DeviceCode') ||
          extractXmlTag(rawBody, 'SerialNumber') ||
          extractXmlTag(rawBody, 'DeviceSNo'),
        LogDate:
          extractXmlTag(rawBody, 'LogDate') ||
          extractXmlTag(rawBody, 'PunchTime') ||
          extractXmlTag(rawBody, 'AttTime'),
        VerificationType:
          extractXmlTag(rawBody, 'VerificationType') ||
          extractXmlTag(rawBody, 'VerifyMode'),
        Password: extractXmlTag(rawBody, 'Password') || extractXmlTag(rawBody, 'Secret'),
      }
    } else if (contentType.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(rawBody)
      params.forEach((v, k) => {
        payload[k] = v
      })
    } else if (rawBody.trim()) {
      try {
        payload = JSON.parse(rawBody)
      } catch {
        // Check if entire body is base64 AES-256 encrypted payload from eBioServer
        const decrypted = tryDecryptEsslPayload(rawBody.trim(), cfg.webhookSecret)
        if (decrypted && typeof decrypted === 'object') {
          payload = decrypted
        }
      }
    }

    // If JSON contains an encrypted inner field (`{"data": "<encrypted_string>"}` per eBioServer Web Hook Manual, or `EncryptedData`)
    const encryptedField =
      typeof payload.data === 'string'
        ? payload.data
        : typeof payload.EncryptedData === 'string'
          ? payload.EncryptedData
          : null
    if (encryptedField && cfg.webhookSecret) {
      const decrypted = tryDecryptEsslPayload(encryptedField, cfg.webhookSecret)
      if (decrypted && typeof decrypted === 'object') {
        payload = { ...payload, ...decrypted }
      }
    }

    // Verify shared secret strictly (fail closed in production unless validated internal ADMS forward)
    const internalTokenHeader = req.headers.get('x-internal-adms-token') || ''
    const isVerifiedInternalAdms =
      internalTokenHeader.length === INTERNAL_ADMS_FORWARD_TOKEN.length &&
      crypto.timingSafeEqual(
        Buffer.from(internalTokenHeader, 'utf8'),
        Buffer.from(INTERNAL_ADMS_FORWARD_TOKEN, 'utf8')
      )

    if (!isVerifiedInternalAdms) {
      const headerSecret =
        req.headers.get('x-essl-secret') ||
        req.headers.get('x-api-key') ||
        req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
        req.nextUrl.searchParams.get('secret') ||
        req.nextUrl.searchParams.get('key') ||
        payload.secret ||
        payload.webhookSecret ||
        payload.apiKey ||
        payload.Password

      const dbWebhookSecret =
        cfg.webhookSecret && cfg.webhookSecret !== 'dna360_essl_powai_webhook_key_2026'
          ? cfg.webhookSecret
          : ''
      const expectedSecret = process.env.ESSL_WEBHOOK_SECRET || dbWebhookSecret
      if (!expectedSecret) {
        if (process.env.NODE_ENV === 'production') {
          return NextResponse.json(
            { error: 'Unauthorized: ESSL_WEBHOOK_SECRET is not configured.' },
            { status: 401 }
          )
        }
      } else {
        const matchesSecret =
          typeof headerSecret === 'string' &&
          headerSecret.length === expectedSecret.length &&
          crypto.timingSafeEqual(Buffer.from(headerSecret, 'utf8'), Buffer.from(expectedSecret, 'utf8'))
        if (!matchesSecret) {
          return NextResponse.json(
            { error: 'Unauthorized eSSL webhook signature or secret' },
            { status: 401 }
          )
        }
      }
    }

    // Normalize fields across eSSL eBioServer-New payload formats
    const rawIdentifier = String(
      payload.EmployeeCode ||
        payload.employeeCode ||
        payload.memberCode ||
        payload.MemberCode ||
        payload.UserId ||
        payload.userId ||
        payload.Pin ||
        payload.QRData ||
        payload.qrToken ||
        payload.CardNumber ||
        ''
    ).trim()

    if (!rawIdentifier) {
      return NextResponse.json(
        { error: 'Missing EmployeeCode / MemberCode / QRData in eSSL webhook payload' },
        { status: 400 }
      )
    }

    const deviceCode = String(
      payload.DeviceCode ||
        payload.deviceCode ||
        payload.SerialNumber ||
        payload.DeviceSNo ||
        cfg.deviceCode
    ).trim()

    const rawVerifyMode = String(
      payload.TransactionMode ||
        payload.VerificationType ||
        payload.verifyMode ||
        payload.ScanType ||
        'Biometric'
    ).toLowerCase()

    const scanType: ScanType =
      rawVerifyMode.includes('qr') || rawIdentifier.startsWith('DNA360:')
        ? 'QR'
        : 'Biometric'

    let lookupKey = rawIdentifier
    if (rawIdentifier.startsWith('DNA360:')) {
      const qrResult = validateAndConsumeQrToken(rawIdentifier)
      if (!qrResult.valid) {
        const deniedEntry: AccessLogEntry = {
          id: `acc_essl_${Date.now()}`,
          timestamp: new Date().toISOString(),
          memberId: 'unknown',
          memberName: 'Expired / Invalid QR Pass',
          memberPhone: rawIdentifier.slice(0, 24),
          gateId: deviceCode === cfg.secondaryDeviceCode ? 'gate_pow_02' : 'gate_pow_01',
          gateName:
            deviceCode === cfg.secondaryDeviceCode
              ? `Gate 2 - Steam & Locker (${deviceCode})`
              : `Gate 1 - Main eSSL Door (${deviceCode})`,
          scanType: 'QR',
          decision: 'DENIED_EXPIRED',
          reason: qrResult.message || 'QR token expired or already used at eSSL reader.',
        }
        await prisma.coachNote
          .upsert({
            where: { id: deniedEntry.id },
            create: {
              id: deniedEntry.id,
              authorId: 'ACCESS_LOG',
              memberId: 'TURNSTILE',
              body: JSON.stringify(deniedEntry),
            },
            update: { body: JSON.stringify(deniedEntry) },
          })
          .catch(() => {})

        return NextResponse.json({
          StatusCode: '200',
          Message: 'Success',
          status: 'denied',
          decision: 'DENIED_EXPIRED',
          doorUnlocked: false,
          reason: deniedEntry.reason,
        })
      }
      if (qrResult.memberCode) {
        lookupKey = qrResult.memberCode
      } else {
        const parts = rawIdentifier.split(':')
        lookupKey = parts[1] === 'MEMBER' ? parts[2] || '' : parts[1] || ''
      }
    }

    const q = lookupKey.toLowerCase()
    const isExitPunch = String(payload.Direction || payload.direction || '').toUpperCase() === 'OUT'

    // 0. Check Production Staff / Biometric Employee Roster first (non-QR punches)
    if (!rawIdentifier.startsWith('DNA360:')) {
      const matchedStaff = SEEDED_USERS.find(
        (u) =>
          u.type === 'STAFF' &&
          (u.biometricPin === lookupKey ||
            (u.employeeCode && u.employeeCode.toLowerCase() === q) ||
            (u.pfNumber && u.pfNumber === lookupKey) ||
            u.id.toLowerCase() === q)
      )

      if (matchedStaff) {
        const staffGateName =
          deviceCode === cfg.secondaryDeviceCode
            ? `Gate 2 - Steam & Locker (${deviceCode})`
            : `Gate 1 - Main eSSL Door (${deviceCode})`
        const staffActive = matchedStaff.status === 'active'
        const staffCode = matchedStaff.employeeCode || matchedStaff.biometricPin || matchedStaff.id

        if (isExitPunch) {
          const exitEntry: AccessLogEntry = {
            id: `acc_essl_staff_out_${Date.now()}`,
            timestamp: new Date().toISOString(),
            memberId: matchedStaff.id,
            memberName: `${matchedStaff.name} (Staff · ${matchedStaff.designation || 'Employee'})`,
            memberPhone: matchedStaff.phone,
            memberCode: staffCode,
            gateId: deviceCode === cfg.secondaryDeviceCode ? 'gate_pow_02' : 'gate_pow_01',
            gateName: staffGateName,
            scanType,
            decision: 'GRANTED',
            reason: `Staff Exit Check-Out (${deviceCode})${matchedStaff.pfNumber ? ` · PF ${matchedStaff.pfNumber}` : ''}`,
          }
          await prisma.coachNote
            .upsert({
              where: { id: exitEntry.id },
              create: {
                id: exitEntry.id,
                authorId: 'ACCESS_LOG',
                memberId: matchedStaff.id,
                body: JSON.stringify(exitEntry),
              },
              update: { body: JSON.stringify(exitEntry) },
            })
            .catch(() => {})

          return NextResponse.json({
            StatusCode: '200',
            Message: 'Success',
            status: 'exit_recorded',
            userType: 'STAFF',
            direction: 'OUT',
            doorUnlocked: false,
            employeeId: matchedStaff.id,
            employeeCode: staffCode,
            employeeName: matchedStaff.name,
            deviceCode,
            reason: exitEntry.reason,
          })
        }

        let soapResult = null
        const staffAlreadyUnlockedLocally = isVerifiedInternalAdms && scanType === 'Biometric'
        if (staffActive) {
          if (!staffAlreadyUnlockedLocally) {
            await queueAdmsCommandPersistent(deviceCode, 'AC_UNLOCK')
            soapResult = await esslUnlockDoor(deviceCode, cfg, { skipMemoryQueue: true })
          }
        } else {
          await queueAdmsCommandPersistent(
            deviceCode,
            buildAdmsBlockCommand(matchedStaff.biometricPin || staffCode, 'Block')
          )
          soapResult = await esslBlockUnblockMember(
            matchedStaff.biometricPin || staffCode,
            'Block',
            deviceCode,
            cfg
          )
        }

        const staffLog: AccessLogEntry = {
          id: `acc_essl_staff_${Date.now()}`,
          timestamp: new Date().toISOString(),
          memberId: matchedStaff.id,
          memberName: `${matchedStaff.name} (Staff · ${matchedStaff.designation || 'Employee'})`,
          memberPhone: matchedStaff.phone,
          memberCode: staffCode,
          gateId: deviceCode === cfg.secondaryDeviceCode ? 'gate_pow_02' : 'gate_pow_01',
          gateName: staffGateName,
          scanType,
          decision: staffActive ? 'GRANTED' : 'DENIED_EXPIRED',
          reason: staffActive
            ? `Staff Biometric Entry · ${matchedStaff.designation || 'Employee'}${matchedStaff.pfNumber ? ` · PF ${matchedStaff.pfNumber}` : ''} (${deviceCode})`
            : `Staff Account ${matchedStaff.status.toUpperCase()} · Door Locked`,
        }

        await prisma.coachNote
          .upsert({
            where: { id: staffLog.id },
            create: {
              id: staffLog.id,
              authorId: 'ACCESS_LOG',
              memberId: matchedStaff.id,
              body: JSON.stringify(staffLog),
            },
            update: { body: JSON.stringify(staffLog) },
          })
          .catch(() => {})

        return NextResponse.json({
          StatusCode: '200',
          Message: 'Success',
          status: staffActive ? 'granted' : 'denied',
          userType: 'STAFF',
          decision: staffLog.decision,
          doorUnlocked: staffActive,
          employeeId: matchedStaff.id,
          employeeCode: staffCode,
          biometricPin: matchedStaff.biometricPin || null,
          employeeName: matchedStaff.name,
          designation: matchedStaff.designation || null,
          pfNumber: matchedStaff.pfNumber || null,
          deviceCode,
          reason: staffLog.reason,
          soapCommandResult: soapResult,
        })
      }
    }

    const numericSuffix = q.replace(/\D/g, '')
    const codeYearSuffix =
      numericSuffix.length === 6 && /^(2\d)(\d{4})$/.test(numericSuffix)
        ? `DNA-20${numericSuffix.slice(0, 2)}-${numericSuffix.slice(2)}`
        : numericSuffix.length >= 1 && numericSuffix.length <= 4
          ? `-${numericSuffix.padStart(4, '0')}`
          : null

    // 1. Resolve member from live Prisma PostgreSQL FIRST (prioritize DNA-POW-XXXX exact match)
    let matchedMember: any = null

    try {
      let dbMember: any = null
      if (numericSuffix.length >= 1 && numericSuffix.length <= 4) {
        dbMember = await prisma.member.findFirst({
          where: { memberCode: `DNA-POW-${numericSuffix.padStart(4, '0')}` },
          include: { memberships: { orderBy: { createdAt: 'desc' } } },
        })
      } else if (numericSuffix.length === 5 || numericSuffix.length === 6) {
        dbMember = await prisma.member.findFirst({
          where: { memberCode: `DNA-POW-${numericSuffix}` },
          include: { memberships: { orderBy: { createdAt: 'desc' } } },
        })
      }
      if (!dbMember) {
        const orClause: any[] = [
          { id: lookupKey },
          { memberCode: { equals: lookupKey, mode: 'insensitive' } },
        ]
        if (codeYearSuffix) {
          orClause.push({ memberCode: { endsWith: codeYearSuffix, mode: 'insensitive' } })
        }
        if (numericSuffix.length >= 10) {
          orClause.push({ phone: { endsWith: numericSuffix.slice(-10) } })
        }
        dbMember = await prisma.member.findFirst({
          where: { OR: orClause },
          include: {
            memberships: {
              orderBy: { createdAt: 'desc' },
            },
          },
        })
      }
      if (dbMember) {
        matchedMember = normalizeMember({
          id: dbMember.id,
          member_code: dbMember.memberCode,
          first_name: dbMember.firstName,
          last_name: dbMember.lastName,
          name: dbMember.name,
          email: dbMember.email || null,
          phone: dbMember.phone,
          gender: (dbMember.gender || 'other').toLowerCase(),
          dob: dbMember.dob || '',
          joined_date: dbMember.joinedDate,
          status: computeLiveMemberStatusFromDates(dbMember),
          blacklisted: Boolean(dbMember.blacklisted),
          blacklist_reason: dbMember.blacklistReason || null,
          attendance_streak: dbMember.attendanceStreak || 0,
          total_check_ins: dbMember.totalCheckIns || 0,
          last_visit_at: dbMember.lastVisitAt?.toISOString() || undefined,
          special_inclusions: dbMember.specialInclusions || null,
          adjustment_credits_remaining: dbMember.adjustmentCreditsRemaining ?? 0,
          active_memberships: dbMember.memberships
            .filter((ms: any) => ms.status === 'active')
            .map((ms: any) => ({
              id: ms.id,
              product_id: ms.productId,
              product_name: ms.productName,
              product_category: ms.category,
              enrolment_date: ms.enrolmentDate,
              activation_date: ms.activationDate || ms.enrolmentDate,
              expiry_date: ms.expiryDate || undefined,
              amount_paid: Number(ms.amountPaid || 0),
              discount_amount: Number(ms.discountAmount || 0),
              discount_reason: null,
              discount_approved_by: null,
              tax_rate: ms.taxRate ?? 0.05,
              status: ms.status,
              invoice_id: ms.invoiceId || '',
              invoice_number: ms.invoiceNumber || '',
              sales_rep_id: '',
              sales_rep_name: '',
              sessions_total: ms.sessionsTotal ?? null,
              sessions_consumed: ms.sessionsConsumed ?? null,
              sessions_remaining: ms.sessionsRemaining ?? null,
              access_window: deriveHappyHoursWindow(ms.productName, ms.category),
              void_reason: null,
              voided_by: null,
              voided_at: null,
              transferred_from: null,
              transferred_to: null,
              transfer_fee_invoice_id: null,
            })),
        })
      }
    } catch {
      // Fallback to seeded cohort ONLY in automated tests
      if (process.env.NODE_ENV === 'test') {
        matchedMember = SEEDED_MEMBERS.find(
          (m) =>
            m.id.toLowerCase() === q ||
            m.member_code.toLowerCase() === q ||
            (numericSuffix.length >= 1 &&
              numericSuffix.length <= 4 &&
              m.member_code.toLowerCase().endsWith(`-${numericSuffix.padStart(4, '0')}`)) ||
            m.phone.replace(/\D/g, '').endsWith(numericSuffix && numericSuffix.length >= 10 ? numericSuffix.slice(-10) : '___none___')
        )
      }
    }

    if (!matchedMember) {
      const unknownEntry: AccessLogEntry = {
        id: `acc_essl_${Date.now()}`,
        timestamp: new Date().toISOString(),
        memberId: 'unknown',
        memberName: `Unregistered eSSL ID (${rawIdentifier})`,
        memberPhone: rawIdentifier,
        memberCode: rawIdentifier,
        gateId: deviceCode === cfg.secondaryDeviceCode ? 'gate_pow_02' : 'gate_pow_01',
        gateName: `Gate 1 - Main eSSL Door (${deviceCode})`,
        scanType,
        decision: 'DENIED_EXPIRED',
        reason: `EmployeeCode "${rawIdentifier}" not found in DNA 360 Powai member registry.`,
      }

      await prisma.coachNote
        .upsert({
          where: { id: unknownEntry.id },
          create: {
            id: unknownEntry.id,
            authorId: 'ACCESS_LOG',
            memberId: 'TURNSTILE',
            body: JSON.stringify(unknownEntry),
          },
          update: { body: JSON.stringify(unknownEntry) },
        })
        .catch(() => {})

      return NextResponse.json({
        StatusCode: '200',
        Message: 'Success',
        status: 'denied',
        decision: 'DENIED_EXPIRED',
        doorUnlocked: false,
        employeeCode: rawIdentifier,
        reason: unknownEntry.reason,
      })
    }

    // Check if this is an EXIT (check-out) punch — log cleanly without re-unlocking entry door or double-counting streak
    if (isExitPunch) {
      const exitEntry: AccessLogEntry = {
        id: `acc_essl_out_${Date.now()}`,
        timestamp: new Date().toISOString(),
        memberId: matchedMember.id,
        memberName: matchedMember.name,
        memberPhone: matchedMember.phone,
        memberCode: matchedMember.member_code,
        gateId: deviceCode === cfg.secondaryDeviceCode ? 'gate_pow_02' : 'gate_pow_01',
        gateName:
          deviceCode === cfg.secondaryDeviceCode
            ? `Gate 2 - Steam & Locker (${deviceCode})`
            : `Gate 1 - Main eSSL Door (${deviceCode})`,
        scanType,
        decision: 'GRANTED',
        reason: `Exit check-out recorded (${deviceCode})`,
      }

      await prisma.coachNote
        .upsert({
          where: { id: exitEntry.id },
          create: {
            id: exitEntry.id,
            authorId: 'ACCESS_LOG',
            memberId: matchedMember.id,
            body: JSON.stringify(exitEntry),
          },
          update: { body: JSON.stringify(exitEntry) },
        })
        .catch(() => {})

      return NextResponse.json({
        StatusCode: '200',
        Message: 'Success',
        status: 'exit_recorded',
        direction: 'OUT',
        doorUnlocked: false,
        memberId: matchedMember.id,
        memberCode: matchedMember.member_code,
        memberName: matchedMember.name,
        deviceCode,
        reason: exitEntry.reason,
      })
    }

    // 2. Evaluate membership rules (expiry, grace period, happy hours, sessions, freeze/blacklist)
    const evalResult = evaluateCheckIn(matchedMember)
    const isGranted =
      evalResult.decision === 'GRANTED' || evalResult.decision === 'GRANTED_GRACE_PERIOD'

    // 3. Trigger physical eSSL Door Unlock (`AC_UNLOCK` + `DeviceCommand_UnlockDoor`) or Block
    let soapResult = null
    if (isGranted) {
      // Avoid firing a redundant relay unlock 2s after an internal ADMS biometric punch already opened the door
      const alreadyUnlockedLocally = isVerifiedInternalAdms && scanType === 'Biometric'
      if (!alreadyUnlockedLocally) {
        await queueAdmsCommandPersistent(deviceCode, 'AC_UNLOCK')
        soapResult = await esslUnlockDoor(deviceCode, cfg, { skipMemoryQueue: true })
      }
      // Update attendance streak & check-in count in Prisma with 30-min cooldown & real IST streak logic
      const now = new Date()
      const lastVisitMs = matchedMember.last_visit_at ? new Date(matchedMember.last_visit_at).getTime() : 0
      const outsideCooldown = !lastVisitMs || now.getTime() - lastVisitMs >= 30 * 60 * 1000
      if (outsideCooldown) {
        const todayLocal = toLocalDateStr(now)
        const yesterdayLocal = localDateOffset(-1)
        const lastLocal = lastVisitMs ? toLocalDateStr(new Date(lastVisitMs)) : null
        const nextStreak =
          lastLocal === todayLocal
            ? Math.max(1, matchedMember.attendance_streak || 0)
            : lastLocal === yesterdayLocal
              ? (matchedMember.attendance_streak || 0) + 1
              : 1
        await prisma.member
          .update({
            where: { id: matchedMember.id },
            data: {
              attendanceStreak: nextStreak,
              totalCheckIns: { increment: 1 },
              lastVisitAt: now,
            },
          })
          .catch(() => {})
      }
    } else {
      const punchRawTs = String(payload.LogDateTime || payload.LogDate || '')
      const punchMs = punchRawTs ? new Date(punchRawTs.replace(' ', 'T')).getTime() : 0
      const isDelayedFlush = punchMs > 0 && Date.now() - punchMs > 5 * 60 * 1000
      // Never permanently lock out a Happy Hours member due to delayed offline Wi-Fi flush
      if (!(isDelayedFlush && evalResult.decision === 'DENIED_OUTSIDE_HOURS')) {
        await queueAdmsCommandPersistent(deviceCode, buildAdmsBlockCommand(matchedMember.member_code, 'Block'))
        soapResult = await esslBlockUnblockMember(matchedMember.member_code, 'Block', deviceCode, cfg)
      }
    }

    // 4. Persist real-time turnstile access log with deterministic ID (dedups offline ATTLOG retries)
    const rawLogTs = String(payload.LogDateTime || payload.LogDate || '')
    const parsedLogDate = rawLogTs ? new Date(rawLogTs.replace(' ', 'T')) : new Date()
    const effectiveTimestamp = Number.isNaN(parsedLogDate.getTime()) ? new Date().toISOString() : parsedLogDate.toISOString()
    const cleanTsKey = effectiveTimestamp.replace(/[^0-9]/g, '').slice(0, 14)
    const logEntry: AccessLogEntry = {
      id: `acc_essl_${matchedMember.id}_${cleanTsKey}`,
      timestamp: effectiveTimestamp,
      memberId: matchedMember.id,
      memberName: matchedMember.name,
      memberPhone: matchedMember.phone,
      memberCode: matchedMember.member_code,
      gateId: deviceCode === cfg.secondaryDeviceCode ? 'gate_pow_02' : 'gate_pow_01',
      gateName:
        deviceCode === cfg.secondaryDeviceCode
          ? `Gate 2 - Steam & Locker (${deviceCode})`
          : `Gate 1 - Main eSSL Door (${deviceCode})`,
      scanType,
      decision: evalResult.decision,
      reason: isGranted
        ? `${evalResult.reason} · eSSL Door Unlocked (${deviceCode})`
        : `${evalResult.reason} · Door Locked`,
      dayPassChargeMinor: evalResult.dayPassChargeMinor,
      graceDaysRemaining: evalResult.graceDaysRemaining || undefined,
      specialInclusions: evalResult.specialInclusions || undefined,
      adjustmentCreditsRemaining: evalResult.adjustmentCreditsRemaining || undefined,
    }

    await prisma.coachNote
      .upsert({
        where: { id: logEntry.id },
        create: {
          id: logEntry.id,
          authorId: 'ACCESS_LOG',
          memberId: matchedMember.id,
          body: JSON.stringify(logEntry),
        },
        update: { body: JSON.stringify(logEntry) },
      })
      .catch(() => {})

    const primaryPlan = matchedMember.active_memberships?.[0]

    return NextResponse.json({
      StatusCode: '200',
      Message: 'Success',
      status: isGranted ? 'granted' : 'denied',
      decision: evalResult.decision,
      doorUnlocked: isGranted,
      memberId: matchedMember.id,
      memberCode: matchedMember.member_code,
      memberName: matchedMember.name,
      planName: primaryPlan?.product_name || 'Gym Membership',
      membershipExpiry: primaryPlan?.expiry_date || null,
      deviceCode,
      reason: logEntry.reason,
      soapCommandResult: soapResult,
    })
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to process eSSL door webhook' },
      { status: 500 }
    )
  }
}
