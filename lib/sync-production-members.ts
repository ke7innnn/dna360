/* ============================================================
   DNA 360 — Canonical 678 Production Members Database Sync
   Upserts all verified Powai members from lib/production-members.ts
   into PostgreSQL (Supabase), removes untouched demo seed members
   if requested, and optionally queues active members + 32 employees
   to the eSSL x 2008 ADMS door terminal.
   ============================================================ */

import { prisma } from '@/lib/prisma'
import {
  PRODUCTION_MEMBERS,
  PRODUCTION_MEMBERS_COUNT,
  PRODUCTION_MEMBER_DATA_WARNINGS,
  type ProductionMemberWarning,
} from '@/lib/production-members'
import { getProductionBiometricStaff } from '@/lib/auth'
import { toLocalDateStr, localDateOffset } from '@/lib/dates'
import { DEFAULT_ESSL_CONFIG } from '@/lib/essl'
import {
  queueAdmsCommandsBulkPersistent,
  buildAdmsUserSyncCommand,
  buildAdmsBlockCommand,
} from '@/lib/essl-adms-store'
import { logAuditEvent } from '@/lib/audit'

export interface ProductionMemberSyncResult {
  totalCsvMembers: number
  upsertedMembers: number
  upsertedMemberships: number
  removedDemoMembers: number
  activeCount: number
  expiringCount: number
  graceCount: number
  inactiveCount: number
  doorQueuedCount: number
  staffDoorQueuedCount: number
  warnings: ProductionMemberWarning[]
}

export function computeLiveMemberStatus(
  validTo: string,
  todayStr: string = toLocalDateStr(),
  graceCutoff: string = localDateOffset(-7),
  expiringCutoff: string = localDateOffset(30)
): 'active' | 'expiring_soon' | 'grace_period' | 'inactive' {
  if (!validTo || validTo < graceCutoff) return 'inactive'
  if (validTo < todayStr) return 'grace_period'
  if (validTo <= expiringCutoff) return 'expiring_soon'
  return 'active'
}

export async function getProductionSyncStatus() {
  const [totalDbMembers, prodSyncedCount, demoRemainingCount] = await Promise.all([
    prisma.member.count().catch(() => 0),
    prisma.member
      .count({ where: { id: { startsWith: 'prod_mem_' } } })
      .catch(() => 0),
    prisma.member
      .count({
        where: {
          OR: [
            { memberCode: { startsWith: 'DNA-2025-' } },
            { id: { startsWith: 'mem_' } },
          ],
        },
      })
      .catch(() => 0),
  ])

  return {
    csvCount: PRODUCTION_MEMBERS_COUNT,
    totalDbMembers,
    prodSyncedCount,
    demoRemainingCount,
    warnings: PRODUCTION_MEMBER_DATA_WARNINGS,
  }
}

export async function syncProductionMembersToDb(options: {
  replaceDemoMembers?: boolean
  syncToDoor?: boolean
  actor?: { id: string; name: string; email?: string; role: string }
} = {}): Promise<ProductionMemberSyncResult> {
  const { replaceDemoMembers = true, syncToDoor = false, actor } = options
  const todayStr = toLocalDateStr()
  const graceCutoff = localDateOffset(-7)
  const expiringCutoff = localDateOffset(30)

  let upsertedMembers = 0
  let upsertedMemberships = 0
  let activeCount = 0
  let expiringCount = 0
  let graceCount = 0
  let inactiveCount = 0

  const doorQueueTargets: Array<{
    memberCode: string
    name: string
    expiryFrom: string
    expiryTo: string
    status: string
  }> = []

  // Fetch existing prod_mem_* and prod_ms_* IDs in 2 fast parallel queries
  const [existingMembers, existingMemberships] = await Promise.all([
    prisma.member.findMany({
      where: { id: { startsWith: 'prod_mem_' } },
      select: { id: true, status: true, blacklisted: true },
    }),
    prisma.membership.findMany({
      where: { id: { startsWith: 'prod_ms_' } },
      select: { id: true, expiryDate: true },
    }),
  ])
  const existingMemberMap = new Map(existingMembers.map((r) => [r.id, r]))
  const existingMsMap = new Map(existingMemberships.map((r) => [r.id, r]))

  const membersToCreate: Array<any> = []
  const membersToUpdate: Array<{ id: string; data: any }> = []
  const membershipsToCreate: Array<any> = []
  const membershipsToUpdate: Array<{ id: string; data: any }> = []

  for (const m of PRODUCTION_MEMBERS) {
    const pad = String(m.srNo).padStart(4, '0')
    const msId = `prod_ms_${pad}`
    const existingMs = existingMsMap.get(msId)
    // Preserve renewed/freeze-extended memberships whose live expiryDate is already further ahead than CSV
    const hasExtendedExpiry = Boolean(existingMs?.expiryDate && existingMs.expiryDate > m.validTo)
    const effectiveValidTo = hasExtendedExpiry ? existingMs!.expiryDate! : m.validTo
    const liveStatus = computeLiveMemberStatus(effectiveValidTo, todayStr, graceCutoff, expiringCutoff)
    const msStatus = liveStatus === 'inactive' ? 'expired' : 'active'

    if (liveStatus === 'active') activeCount++
    else if (liveStatus === 'expiring_soon') expiringCount++
    else if (liveStatus === 'grace_period') graceCount++
    else inactiveCount++

    // Safe idempotent sync: never overwrites attendanceStreak, totalCheckIns,
    // lastVisitAt, blacklisted, assignedTrainerId, renewed expiryDate, or saved auth_pw_* credentials.
    const existingMem = existingMemberMap.get(m.id)
    const keepHeldStatus = Boolean(
      existingMem &&
        (Boolean(existingMem.blacklisted) ||
          String(existingMem.status || '').toLowerCase() === 'frozen' ||
          String(existingMem.status || '').toLowerCase() === 'blacklisted')
    )
    if (!existingMem) {
      membersToCreate.push({
        id: m.id,
        memberCode: m.memberCode,
        firstName: m.firstName,
        lastName: m.lastName,
        name: m.name,
        email: null,
        phone: m.phone,
        gender: m.gender,
        dob: m.dob,
        joinedDate: m.validFrom,
        status: liveStatus,
        blacklisted: false,
        specialInclusions: m.specialInclusions,
        referralCode: m.memberCode,
        adjustmentCreditsRemaining: m.category === 'reformer_pilates' ? 2 : 0,
      })
    } else {
      membersToUpdate.push({
        id: m.id,
        data: {
          memberCode: m.memberCode,
          firstName: m.firstName,
          lastName: m.lastName,
          name: m.name,
          gender: m.gender,
          dob: m.dob,
          ...(m.phoneNeedsVerification ? {} : { phone: m.phone }),
          ...(keepHeldStatus ? {} : { status: liveStatus }),
          specialInclusions: m.specialInclusions,
          joinedDate: m.validFrom,
        },
      })
    }

    if (!existingMs) {
      membershipsToCreate.push({
        id: msId,
        memberId: m.id,
        productId: m.productId,
        productName: m.planName,
        category: m.category,
        enrolmentDate: m.validFrom,
        activationDate: m.validFrom,
        expiryDate: m.validTo,
        amountPaid: BigInt(0),
        discountAmount: BigInt(0),
        taxRate: 0.05,
        status: msStatus,
        sessionsTotal: m.sessionsTotal,
        sessionsConsumed: 0,
        sessionsRemaining: m.sessionsTotal,
      })
    } else if (!hasExtendedExpiry) {
      membershipsToUpdate.push({
        id: msId,
        data: {
          productId: m.productId,
          productName: m.planName,
          category: m.category,
          activationDate: m.validFrom,
          expiryDate: m.validTo,
          status: msStatus,
          ...(m.sessionsTotal !== null ? { sessionsTotal: m.sessionsTotal } : {}),
        },
      })
    }

    if (syncToDoor) {
      doorQueueTargets.push({
        memberCode: m.memberCode,
        name: m.name,
        expiryFrom: m.validFrom,
        expiryTo: effectiveValidTo,
        // Never re-enable physical turnstile access for blacklisted or frozen members!
        status: keepHeldStatus ? 'inactive' : liveStatus,
      })
    }
  }

  // Bulk-insert new members first, then verify valid IDs before Membership createMany (prevents P2003 abort)
  if (membersToCreate.length > 0) {
    await prisma.member.createMany({ data: membersToCreate, skipDuplicates: true })
  }
  if (membershipsToCreate.length > 0) {
    const validRows = await prisma.member.findMany({
      where: { id: { startsWith: 'prod_mem_' } },
      select: { id: true },
    })
    const validMemberIds = new Set(validRows.map((r) => r.id))
    const safeMemberships = membershipsToCreate.filter((ms) => validMemberIds.has(ms.memberId))
    if (safeMemberships.length > 0) {
      await prisma.membership.createMany({ data: safeMemberships, skipDuplicates: true })
    }
  }

  // Execute re-sync updates in parallel chunks of 25 (no long interactive $transaction)
  const updateChunkSize = 25
  for (let i = 0; i < membersToUpdate.length; i += updateChunkSize) {
    const chunk = membersToUpdate.slice(i, i + updateChunkSize)
    await Promise.all(
      chunk.map((item) => prisma.member.update({ where: { id: item.id }, data: item.data }))
    )
  }
  for (let i = 0; i < membershipsToUpdate.length; i += updateChunkSize) {
    const chunk = membershipsToUpdate.slice(i, i + updateChunkSize)
    await Promise.all(
      chunk.map((item) => prisma.membership.update({ where: { id: item.id }, data: item.data }))
    )
  }

  upsertedMembers = PRODUCTION_MEMBERS.length
  upsertedMemberships = PRODUCTION_MEMBERS.length

  // Safely remove synthetic demo seed members that have ZERO real invoices
  let removedDemoMembers = 0
  if (replaceDemoMembers) {
    const demoCandidates = await prisma.member.findMany({
      where: {
        OR: [
          { memberCode: { startsWith: 'DNA-2025-' } },
          { id: { startsWith: 'mem_' } },
        ],
        invoices: { none: {} },
      },
      select: { id: true },
    })
    const strictDemoIds = demoCandidates
      .map((c) => c.id)
      .filter((id) => /^mem_\d{3}$/.test(id))

    if (strictDemoIds.length > 0) {
      const del = await prisma.member.deleteMany({
        where: { id: { in: strictDemoIds } },
      })
      removedDemoMembers = del.count
    }
  }

  // Optionally push active members + 32 employees onto the eSSL x 2008 ADMS door terminal
  let doorQueuedCount = 0
  let staffDoorQueuedCount = 0
  if (syncToDoor) {
    let deviceCode = DEFAULT_ESSL_CONFIG.deviceCode
    try {
      const cfgRow = await prisma.coachNote.findUnique({ where: { id: 'cfg_essl_config' } })
      if (cfgRow?.body) {
        const parsed = JSON.parse(cfgRow.body)
        if (parsed?.deviceCode) deviceCode = String(parsed.deviceCode)
      }
    } catch {
      // use default SN
    }

    const allDoorCommands: string[] = []
    for (const target of doorQueueTargets) {
      if (target.status === 'inactive') {
        allDoorCommands.push(buildAdmsBlockCommand(target.memberCode, 'Block'))
      } else {
        allDoorCommands.push(
          buildAdmsUserSyncCommand({
            memberCode: target.memberCode,
            name: target.name,
            expiryFrom: target.expiryFrom,
            expiryTo: target.expiryTo,
          })
        )
      }
      doorQueuedCount++
    }

    const staffTargets = getProductionBiometricStaff().filter(
      (s) => s.status === 'active' && s.biometricPin
    )
    for (const s of staffTargets) {
      allDoorCommands.push(
        buildAdmsUserSyncCommand({
          memberCode: s.biometricPin!,
          name: s.name,
          expiryFrom: todayStr,
          expiryTo: '2099-12-31',
        })
      )
      staffDoorQueuedCount++
    }

    if (allDoorCommands.length > 0) {
      await queueAdmsCommandsBulkPersistent(deviceCode, allDoorCommands, {
        replacePendingUserSync: true,
      })
    }
  }

  logAuditEvent({
    actor: actor || { id: 'system', name: 'CLI Script', role: 'System' },
    action: 'UPDATE',
    entity: 'ProductionMembersSync',
    entityId: 'powai_678_members',
    branchId: 'pow',
    description: `Synced ${upsertedMembers} official Powai members (${activeCount} active, ${expiringCount} expiring, ${graceCount} grace, ${inactiveCount} inactive). Removed ${removedDemoMembers} demo seed rows. Door queued: ${doorQueuedCount} members + ${staffDoorQueuedCount} staff.`,
  })

  return {
    totalCsvMembers: PRODUCTION_MEMBERS_COUNT,
    upsertedMembers,
    upsertedMemberships,
    removedDemoMembers,
    activeCount,
    expiringCount,
    graceCount,
    inactiveCount,
    doorQueuedCount,
    staffDoorQueuedCount,
    warnings: PRODUCTION_MEMBER_DATA_WARNINGS,
  }
}
