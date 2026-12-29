/**
 * CLI Runner: Sync all 678 verified Powai production members into PostgreSQL.
 * Usage: npx tsx scripts/sync-production-members.ts [--keep-demo] [--sync-door]
 */
import { syncProductionMembersToDb } from '../lib/sync-production-members'
import { prisma } from '../lib/prisma'

async function main() {
  const args = new Set(process.argv.slice(2))
  const replaceDemoMembers = !args.has('--keep-demo')
  const syncToDoor = args.has('--sync-door')

  console.log('--- DNA 360 Official 678 Members Sync ---')
  console.log({ replaceDemoMembers, syncToDoor })

  const result = await syncProductionMembersToDb({
    replaceDemoMembers,
    syncToDoor,
  })

  console.log('Sync Complete:', JSON.stringify(result, null, 2))
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error('Sync failed:', err)
  process.exit(1)
})
