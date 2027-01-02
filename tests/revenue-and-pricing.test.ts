/**
 * DNA 360 Revenue, Pricing Normalization & PT Classification Test Suite
 *
 * Verifies:
 * 1. All 41 unique plans across all 678 real Powai PRODUCTION_MEMBERS map cleanly
 *    via resolveCanonicalPlanInfo() with realistic non-negative tariffs & matched catalog IDs.
 * 2. isPersonalTrainingMembership() returns TRUE for all 30 real PT members and FALSE
 *    for all Fitzone, Reformer Pilates, Spinning, and Massage members.
 * 3. getFinancialYear() flips cleanly at IST midnight on April 1 (UTC March 31 19:00).
 * 4. getCohortData(members, 12) returns 12 rows with real survival calculation and null unreached horizons.
 */

import './test-env'
import { PRODUCTION_MEMBERS } from '../lib/production-members'
import {
  resolveCanonicalPlanInfo,
  isPersonalTrainingMembership,
  resolveEffectiveMembershipValueMinor,
  computeMembershipMrrMinor,
} from '../lib/plan-pricing'
import { getFinancialYear } from '../lib/gst'
import { getCohortData } from '../lib/analytics'

let passed = 0
let failed = 0

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`  ✓ PASS: ${testName}`)
    passed++
  } else {
    console.error(`  ✗ FAIL: ${testName}${detail ? ` (${detail})` : ''}`)
    failed++
  }
}

async function runTests() {
  console.log('\n============================================================')
  console.log('  DNA 360 Revenue, Pricing & Classification Test Suite')
  console.log('============================================================\n')

  // 1. All 678 real Powai plans map cleanly
  assert(PRODUCTION_MEMBERS.length === 678, `PRODUCTION_MEMBERS has 678 rows (got ${PRODUCTION_MEMBERS.length})`)

  const uniquePlans = new Set<string>()
  let unmatchedCount = 0
  let negativePriceCount = 0
  let totalPortfolioMinor = 0
  let totalMrrMinor = 0

  for (const m of PRODUCTION_MEMBERS) {
    uniquePlans.add(m.planName)
    const info = resolveCanonicalPlanInfo(m.planName, m.productId, m.category)
    if (!info.matchedFromCatalog) {
      unmatchedCount++
      console.error(`    Unmatched CSV plan: "${m.planName}" (${m.productId})`)
    }
    if (info.listPriceMinor < 0) negativePriceCount++
    const eff = resolveEffectiveMembershipValueMinor({
      amountPaid: 0,
      productName: m.planName,
      productId: m.productId,
      category: m.category,
    })
    totalPortfolioMinor += eff.amountMinor
    totalMrrMinor += computeMembershipMrrMinor({
      amountPaid: 0,
      productName: m.planName,
      productId: m.productId,
      category: m.category,
      activationDate: m.validFrom,
      expiryDate: m.validTo,
    })
  }

  assert(uniquePlans.size === 41, `All 41 unique CSV plans present (got ${uniquePlans.size})`)
  assert(unmatchedCount === 0, `0 unmatched CSV plans out of 678 (got ${unmatchedCount})`)
  assert(negativePriceCount === 0, `0 negative tariffs (got ${negativePriceCount})`)
  assert(totalPortfolioMinor > 100000000, `Total book value realistic (> ₹10L, got ₹${(totalPortfolioMinor / 100).toLocaleString('en-IN')})`)
  assert(totalMrrMinor > 0, `Total MRR positive (got ₹${(totalMrrMinor / 100).toLocaleString('en-IN')}/mo)`)

  // Verify off-by-one catalog ID fixes
  const inBody = resolveCanonicalPlanInfo('In Body Analysis (For Members)')
  assert(inBody.canonicalProductId === 'prod_086', `InBody Members maps to prod_086 (got ${inBody.canonicalProductId})`)
  const corp65 = resolveCanonicalPlanInfo('Floating Corporate Membership 65 nos')
  assert(corp65.canonicalProductId === 'prod_093', `Corporate 65 Slots maps to prod_093 (got ${corp65.canonicalProductId})`)
  const massage = resolveCanonicalPlanInfo('6 Months - 60 Minutes Deep Tissue Massage')
  assert(massage.canonicalProductId === 'prod_079', `Deep Tissue Massage maps to prod_079 (got ${massage.canonicalProductId})`)

  // 2. Strict PT classification across all 678 members
  const realPtMembers = PRODUCTION_MEMBERS.filter((m) => m.category === 'personal_training')
  const classifiedAsPt = PRODUCTION_MEMBERS.filter((m) =>
    isPersonalTrainingMembership({ category: m.category, productName: m.planName })
  )
  const fitzoneAsPt = PRODUCTION_MEMBERS.filter(
    (m) =>
      /fitzone/i.test(m.planName) &&
      isPersonalTrainingMembership({ category: m.category, productName: m.planName })
  )
  const pilatesAsPt = PRODUCTION_MEMBERS.filter(
    (m) =>
      m.category === 'reformer_pilates' &&
      isPersonalTrainingMembership({ category: m.category, productName: m.planName })
  )
  const spinningAsPt = PRODUCTION_MEMBERS.filter(
    (m) =>
      /spinning/i.test(m.planName) &&
      isPersonalTrainingMembership({ category: m.category, productName: m.planName })
  )
  const massageAsPt = PRODUCTION_MEMBERS.filter(
    (m) =>
      m.category === 'massage' &&
      isPersonalTrainingMembership({ category: m.category, productName: m.planName })
  )

  assert(
    classifiedAsPt.length === realPtMembers.length,
    `Exact PT count matched: ${classifiedAsPt.length} === ${realPtMembers.length}`
  )
  assert(fitzoneAsPt.length === 0, `0 Fitzone members misclassified as PT (got ${fitzoneAsPt.length})`)
  assert(pilatesAsPt.length === 0, `0 Reformer Pilates members misclassified as PT (got ${pilatesAsPt.length})`)
  assert(spinningAsPt.length === 0, `0 Spinning members misclassified as PT (got ${spinningAsPt.length})`)
  assert(massageAsPt.length === 0, `0 Massage members misclassified as PT (got ${massageAsPt.length})`)

  // 3. IST April 1 financial year rollover
  const mar31LateIst = new Date('2027-03-31T23:30:00+05:30')
  const apr1EarlyIst = new Date('2027-04-01T00:30:00+05:30') // UTC is still 2027-03-31 19:00!
  assert(getFinancialYear(mar31LateIst) === '2026-27', `2027-03-31 23:30 IST -> FY 2026-27`)
  assert(getFinancialYear(apr1EarlyIst) === '2027-28', `2027-04-01 00:30 IST -> FY 2027-28 (UTC-safe!)`)

  // 4. 12-month cohort retention
  const cohorts12 = getCohortData(undefined, 12)
  assert(cohorts12.length === 12, `getCohortData(undefined, 12) returns 12 months (got ${cohorts12.length})`)
  const newestCohort = cohorts12[cohorts12.length - 1]
  assert(newestCohort.month1 === null, 'Newest cohort leaves unreached M+1 null')
  assert(newestCohort.month12 === null, 'Newest cohort leaves unreached M+12 null')

  console.log('\n============================================================')
  console.log(`  Test Results: ${passed} passed, ${failed} failed`)
  console.log('============================================================\n')

  if (failed > 0) process.exit(1)
}

runTests().catch((err) => {
  console.error('Test error:', err)
  process.exit(1)
})
