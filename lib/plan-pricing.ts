/* ============================================================
   DNA 360 — Canonical Membership Pricing, Plan Normalization
   & Personal Training Classification Engine

   Client + Server SAFE:
   - Imports ONLY SEEDED_PRODUCTS & shared types.
   - NEVER imports server-only lib/production-members.ts or prisma.
   ============================================================ */

import type { Product, ProductCategory } from '@/types/product'
import { SEEDED_PRODUCTS } from '@/lib/products'
import { parseLocalDate } from '@/lib/dates'

export interface CanonicalPlanInfo {
  canonicalProductId: string
  canonicalName: string
  category: ProductCategory | string
  listPriceMinor: number
  validityDays: number
  sessionsTotal: number | null
  taxRate: number
  sacCode: string
  matchedFromCatalog: boolean
}

export interface EffectiveMembershipValue {
  amountMinor: number
  isEstimated: boolean
  canonical: CanonicalPlanInfo
}

export type RevenueStreamKey =
  | 'membership'
  | 'pt'
  | 'pilates_fitzone'
  | 'retail_other'

const PT_CATEGORIES = new Set([
  'personal_training',
  'pt',
  'premium_pt',
  'elite_pt',
  'super_elite_pt',
  'premium_couple_pt',
  'elite_couple_pt',
  'reformer_pilates_pt',
])

const NON_PT_NAME_RE = /fitzone|spinning|massage|in\s*body|locker|ice\s*bath|zumba|yoga|mma|dance|hyrox|crossfit/i
const PT_NAME_RE = /\b(pt|ept|ppt|se-pt|pp-ct|el-ct|super\s*elite)\b|personal\s*training/i

/**
 * Strictly determines whether a membership record represents 1-on-1 Personal Training.
 * NEVER classifies Fitzone, Spinning, Massage, or Group Reformer Pilates as PT merely
 * because `sessionsTotal` is non-null.
 */
export function isPersonalTrainingMembership(ms?: {
  category?: string | null
  product_category?: string | null
  productName?: string | null
  product_name?: string | null
} | null): boolean {
  if (!ms) return false
  const cat = String(ms.category || ms.product_category || '').trim().toLowerCase()
  const name = String(ms.productName || ms.product_name || '').trim()

  if (cat && PT_CATEGORIES.has(cat)) return true
  if (cat === 'reformer_pilates' && !/\bpt\b/i.test(name)) return false
  if (NON_PT_NAME_RE.test(name) && !/\bpt\b/i.test(name)) return false
  return PT_NAME_RE.test(name)
}

/**
 * Strictly determines whether a membership is a non-PT session pack
 * (Fitzone, Group Reformer Pilates, Spinning sessions, Massage pack).
 */
export function isSessionPackMembership(ms?: {
  category?: string | null
  product_category?: string | null
  productName?: string | null
  product_name?: string | null
  sessionsTotal?: number | null
  sessions_total?: number | null
} | null): boolean {
  if (!ms) return false
  if (isPersonalTrainingMembership(ms)) return false
  const total = ms.sessionsTotal ?? ms.sessions_total
  return typeof total === 'number' && total > 0
}

function norm(input?: string | null): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[—–\-_()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

interface ExplicitCsvMapping {
  canonicalProductId: string
  canonicalName: string
  category: ProductCategory | string
  listPriceMinor: number
  validityDays: number
  sessionsTotal: number | null
  taxRate?: number
  sacCode?: string
}

/**
 * Explicit canonical mapping for ALL 41 real Powai Studio CSV plan names
 * (plus normalized aliases) to official GST-inclusive Powai tariffs (paise).
 */
const CSV_PLAN_MAP: Record<string, ExplicitCsvMapping> = {
  // Annual Gym Membership — Package 1 (₹43,500)
  'annual gym membership package 1': {
    canonicalProductId: 'prod_001',
    canonicalName: 'Annual Gym Membership Package 1',
    category: 'gym_membership',
    listPriceMinor: 4350000,
    validityDays: 365,
    sessionsTotal: null,
  },
  'massage with annual gym special package': {
    canonicalProductId: 'prod_001',
    canonicalName: 'Annual Gym Membership Package 1',
    category: 'gym_membership',
    listPriceMinor: 4350000,
    validityDays: 365,
    sessionsTotal: null,
  },

  // Annual Gym Membership — Package 2 / Ice Bath (₹55,000)
  'annual gym membership package 2': {
    canonicalProductId: 'prod_002',
    canonicalName: 'Annual Gym Membership — Ice Bath Included',
    category: 'gym_membership',
    listPriceMinor: 5500000,
    validityDays: 365,
    sessionsTotal: null,
  },
  'annual gym membership package 02': {
    canonicalProductId: 'prod_002',
    canonicalName: 'Annual Gym Membership — Ice Bath Included',
    category: 'gym_membership',
    listPriceMinor: 5500000,
    validityDays: 365,
    sessionsTotal: null,
  },
  'gym membership package p2': {
    canonicalProductId: 'prod_002',
    canonicalName: 'Annual Gym Membership — Ice Bath Included',
    category: 'gym_membership',
    listPriceMinor: 5500000,
    validityDays: 365,
    sessionsTotal: null,
  },
  'annual package 2 anant l': {
    canonicalProductId: 'prod_002',
    canonicalName: 'Annual Gym Membership — Ice Bath Included',
    category: 'gym_membership',
    listPriceMinor: 5500000,
    validityDays: 365,
    sessionsTotal: null,
  },
  'annual gym membership package 1 with ice bath': {
    canonicalProductId: 'prod_002',
    canonicalName: 'Annual Gym Membership — Ice Bath Included',
    category: 'gym_membership',
    listPriceMinor: 5500000,
    validityDays: 365,
    sessionsTotal: null,
  },

  // Happy Hours & Short-Term Gym
  'annual gym membership happy hours': {
    canonicalProductId: 'prod_004',
    canonicalName: 'Annual Happy Hours Gym Membership',
    category: 'gym_membership',
    listPriceMinor: 2999900,
    validityDays: 365,
    sessionsTotal: null,
  },
  '6 months': {
    canonicalProductId: 'prod_gym_6m',
    canonicalName: 'Gym Membership — 6 Months',
    category: 'gym_membership',
    listPriceMinor: 2600000,
    validityDays: 180,
    sessionsTotal: null,
  },
  '3 months': {
    canonicalProductId: 'prod_gym_3m',
    canonicalName: 'Gym Membership — 3 Months',
    category: 'gym_membership',
    listPriceMinor: 1500000,
    validityDays: 90,
    sessionsTotal: null,
  },
  '1 month': {
    canonicalProductId: 'prod_gym_1m',
    canonicalName: 'Gym Membership — 1 Month',
    category: 'gym_membership',
    listPriceMinor: 650000,
    validityDays: 30,
    sessionsTotal: null,
  },
  '1 month 08 sessions': {
    canonicalProductId: 'prod_group_8',
    canonicalName: 'Group Activity — 8 Sessions / Month',
    category: 'group_activity',
    listPriceMinor: 399900,
    validityDays: 30,
    sessionsTotal: 8,
  },
  'gym membership 15 days': {
    canonicalProductId: 'prod_gym_15d',
    canonicalName: 'Gym Membership — 15 Days',
    category: 'gym_membership',
    listPriceMinor: 350000,
    validityDays: 15,
    sessionsTotal: null,
  },
  '1 day': {
    canonicalProductId: 'prod_005',
    canonicalName: 'Gym Day Pass',
    category: 'day_pass',
    listPriceMinor: 145000,
    validityDays: 1,
    sessionsTotal: 1,
  },
  'gym trial': {
    canonicalProductId: 'prod_gym_trial',
    canonicalName: 'Gym Trial',
    category: 'gym_membership',
    listPriceMinor: 0,
    validityDays: 7,
    sessionsTotal: 1,
  },

  // Fitzone
  'fitzone package yearly 180 sessions': {
    canonicalProductId: 'prod_100',
    canonicalName: 'Fitzone — 180 Sessions / 365 Days',
    category: 'fitzone',
    listPriceMinor: 3499900,
    validityDays: 365,
    sessionsTotal: 180,
  },
  '90 sessions valid for 180 days fitzone package': {
    canonicalProductId: 'prod_099',
    canonicalName: 'Fitzone — 90 Sessions / 180 Days',
    category: 'fitzone',
    listPriceMinor: 1999900,
    validityDays: 180,
    sessionsTotal: 90,
  },
  '3 month 45 session fitzone package': {
    canonicalProductId: 'prod_fitzone_45',
    canonicalName: 'Fitzone — 45 Sessions / 90 Days',
    category: 'fitzone',
    listPriceMinor: 1199900,
    validityDays: 90,
    sessionsTotal: 45,
  },

  // Personal Training (PPT / EPT / SE-PT / PP-CT / Freelance)
  '1 month 12 sessions ppt': {
    canonicalProductId: 'prod_008',
    canonicalName: 'Premium PT — 12 Sessions',
    category: 'premium_pt',
    listPriceMinor: 2038800,
    validityDays: 30,
    sessionsTotal: 12,
  },
  '3 months 36 sessions ppt': {
    canonicalProductId: 'prod_009',
    canonicalName: 'Premium PT — 36 Sessions',
    category: 'premium_pt',
    listPriceMinor: 6116400,
    validityDays: 90,
    sessionsTotal: 36,
  },
  '6 months 72 sessions ppt': {
    canonicalProductId: 'prod_010',
    canonicalName: 'Premium PT — 72 Sessions',
    category: 'premium_pt',
    listPriceMinor: 12232800,
    validityDays: 180,
    sessionsTotal: 72,
  },
  '1 month 12 sessions ept': {
    canonicalProductId: 'prod_013',
    canonicalName: 'Elite PT — 12 Sessions',
    category: 'elite_pt',
    listPriceMinor: 2398800,
    validityDays: 30,
    sessionsTotal: 12,
  },
  '3 months 36 sessions ept': {
    canonicalProductId: 'prod_014',
    canonicalName: 'Elite PT — 36 Sessions',
    category: 'elite_pt',
    listPriceMinor: 7196400,
    validityDays: 90,
    sessionsTotal: 36,
  },
  '6 months 72 sessions ept': {
    canonicalProductId: 'prod_015',
    canonicalName: 'Elite PT — 72 Sessions',
    category: 'elite_pt',
    listPriceMinor: 14392800,
    validityDays: 180,
    sessionsTotal: 72,
  },
  '12 months 144 sessions ept': {
    canonicalProductId: 'prod_016',
    canonicalName: 'Elite PT — 144 Sessions',
    category: 'elite_pt',
    listPriceMinor: 28785600,
    validityDays: 365,
    sessionsTotal: 144,
  },
  '3 months 36 sessions se pt': {
    canonicalProductId: 'prod_019',
    canonicalName: 'Super Elite PT — 36 Sessions',
    category: 'super_elite_pt',
    listPriceMinor: 8996400,
    validityDays: 90,
    sessionsTotal: 36,
  },
  '12 months 144 sessions se pt': {
    canonicalProductId: 'prod_021',
    canonicalName: 'Super Elite PT — 144 Sessions',
    category: 'super_elite_pt',
    listPriceMinor: 35985600,
    validityDays: 365,
    sessionsTotal: 144,
  },
  '3 month 36 session pp ct': {
    canonicalProductId: 'prod_023',
    canonicalName: 'Premium Couple PT — 36 Sessions (3 Months)',
    category: 'premium_couple_pt',
    listPriceMinor: 7315900,
    validityDays: 90,
    sessionsTotal: 36,
  },
  'freelancing pt yearly package': {
    canonicalProductId: 'prod_freelance_pt',
    canonicalName: 'Freelancing PT Yearly Package',
    category: 'personal_training',
    listPriceMinor: 4350000,
    validityDays: 365,
    sessionsTotal: null,
  },

  // Reformer Pilates
  '1 session reformer pilates': {
    canonicalProductId: 'prod_031',
    canonicalName: 'Reformer Pilates — 1 Session',
    category: 'reformer_pilates',
    listPriceMinor: 170000,
    validityDays: 7,
    sessionsTotal: 1,
  },
  '8 sessions reformer pilates': {
    canonicalProductId: 'prod_032',
    canonicalName: 'Reformer Pilates — 8 Sessions',
    category: 'reformer_pilates',
    listPriceMinor: 1066600,
    validityDays: 30,
    sessionsTotal: 8,
  },
  '8 session reformer pilates happy hours': {
    canonicalProductId: 'prod_038',
    canonicalName: 'Reformer Pilates Happy Hours — 8 Sessions',
    category: 'reformer_pilates',
    listPriceMinor: 866600,
    validityDays: 30,
    sessionsTotal: 8,
  },
  '12 sessions reformer pilates renewal': {
    canonicalProductId: 'prod_036',
    canonicalName: 'Reformer Pilates — 12 Sessions (Renewal)',
    category: 'reformer_pilates',
    listPriceMinor: 1449900,
    validityDays: 30,
    sessionsTotal: 12,
  },
  'reformer pilates 3 months 24 sessions': {
    canonicalProductId: 'prod_040',
    canonicalName: 'Reformer Pilates Happy Hours — 24 Sessions (3 Months)',
    category: 'reformer_pilates',
    listPriceMinor: 2999800,
    validityDays: 90,
    sessionsTotal: 24,
  },

  // Spinning
  'spinning 1 month 8 sessions': {
    canonicalProductId: 'prod_052',
    canonicalName: 'Spinning — 8 Sessions / Month',
    category: 'spinning',
    listPriceMinor: 399900,
    validityDays: 30,
    sessionsTotal: 8,
  },
  'spinning annual package 1': {
    canonicalProductId: 'prod_055',
    canonicalName: 'Spinning — 1 Year (Single Activity)',
    category: 'spinning',
    listPriceMinor: 2999900,
    validityDays: 365,
    sessionsTotal: null,
  },

  // Assessment, Massage, Corporate
  'in body analysis for members': {
    canonicalProductId: 'prod_086',
    canonicalName: 'InBody Assessment — Members',
    category: 'body_assessment',
    listPriceMinor: 45000,
    validityDays: 30,
    sessionsTotal: 1,
  },
  '6 months 60 minutes deep tissue massage': {
    canonicalProductId: 'prod_079',
    canonicalName: 'Deep Tissue Massage — 6 Months',
    category: 'massage',
    listPriceMinor: 1732800,
    validityDays: 180,
    sessionsTotal: 6,
  },
  '12 session massage package': {
    canonicalProductId: 'prod_079',
    canonicalName: 'Deep Tissue Massage — 12 Sessions',
    category: 'massage',
    listPriceMinor: 3465600,
    validityDays: 180,
    sessionsTotal: 12,
  },
  'floating corporate membership 65 nos': {
    canonicalProductId: 'prod_093',
    canonicalName: 'Corporate — 65 Slots / 1 Year',
    category: 'corporate',
    listPriceMinor: 204750000,
    validityDays: 365,
    sessionsTotal: null,
  },
}

/**
 * Resolves any membership plan name, productId, or category to its canonical Powai SKU & tariff.
 */
export function resolveCanonicalPlanInfo(
  planName?: string | null,
  productId?: string | null,
  category?: string | null,
  catalogProducts?: Product[]
): CanonicalPlanInfo {
  const catalog = catalogProducts && catalogProducts.length > 0 ? catalogProducts : SEEDED_PRODUCTS
  const pidLower = String(productId || '').trim().toLowerCase()
  const nameNorm = norm(planName)

  // 1. Exact ID match against catalog
  if (pidLower) {
    const byId = catalog.find((p) => p.id.toLowerCase() === pidLower)
    if (byId) {
      return {
        canonicalProductId: byId.id,
        canonicalName: byId.name,
        category: byId.category,
        listPriceMinor: byId.list_price,
        validityDays: byId.validity_days || 365,
        sessionsTotal: byId.session_count,
        taxRate: byId.tax_rate ?? 0.05,
        sacCode: byId.sac_code || '999723',
        matchedFromCatalog: true,
      }
    }
  }

  // 2. Explicit 41-plan CSV mapping (exact normalized match)
  if (nameNorm && CSV_PLAN_MAP[nameNorm]) {
    const hit = CSV_PLAN_MAP[nameNorm]
    const catProduct =
      catalog.find((p) => norm(p.name) === norm(hit.canonicalName)) ||
      catalog.find((p) => p.id === hit.canonicalProductId)
    const taxRate = hit.taxRate ?? catProduct?.tax_rate ?? 0.05
    return {
      canonicalProductId: catProduct?.id || hit.canonicalProductId,
      canonicalName: hit.canonicalName,
      category: hit.category,
      listPriceMinor: catProduct && catProduct.list_price > 0 && hit.listPriceMinor === 0
        ? hit.listPriceMinor
        : hit.listPriceMinor,
      validityDays: hit.validityDays,
      sessionsTotal: hit.sessionsTotal,
      taxRate,
      sacCode: hit.sacCode || catProduct?.sac_code || (taxRate >= 0.18 ? '998361' : '999723'),
      matchedFromCatalog: true,
    }
  }

  // 3. Normalized exact name match against catalog
  if (nameNorm) {
    const byName = catalog.find((p) => norm(p.name) === nameNorm)
    if (byName) {
      return {
        canonicalProductId: byName.id,
        canonicalName: byName.name,
        category: byName.category,
        listPriceMinor: byName.list_price,
        validityDays: byName.validity_days || 365,
        sessionsTotal: byName.session_count,
        taxRate: byName.tax_rate ?? 0.05,
        sacCode: byName.sac_code || '999723',
        matchedFromCatalog: true,
      }
    }
  }

  // 4. Smart keyword fallback (so custom/renamed plans still price sensibly)
  const catLower = String(category || '').toLowerCase()
  if (/fitzone/.test(nameNorm)) {
    const is180 = /180|year/.test(nameNorm)
    const is45 = /45|3\s*month/.test(nameNorm)
    return {
      canonicalProductId: is180 ? 'prod_100' : is45 ? 'prod_fitzone_45' : 'prod_099',
      canonicalName: String(planName || 'Fitzone Package'),
      category: 'fitzone',
      listPriceMinor: is180 ? 3499900 : is45 ? 1199900 : 1999900,
      validityDays: is180 ? 365 : is45 ? 90 : 180,
      sessionsTotal: is180 ? 180 : is45 ? 45 : 90,
      taxRate: 0.05,
      sacCode: '999723',
      matchedFromCatalog: false,
    }
  }
  if (/reformer|pilates/.test(nameNorm) || catLower === 'reformer_pilates') {
    const is36 = /36/.test(nameNorm)
    const is24 = /24/.test(nameNorm)
    const is12 = /12/.test(nameNorm)
    return {
      canonicalProductId: is36 ? 'prod_034' : is24 ? 'prod_040' : is12 ? 'prod_033' : 'prod_032',
      canonicalName: String(planName || 'Reformer Pilates'),
      category: 'reformer_pilates',
      listPriceMinor: is36 ? 4463700 : is24 ? 2999800 : is12 ? 1599900 : 1066600,
      validityDays: is36 || is24 ? 90 : 30,
      sessionsTotal: is36 ? 36 : is24 ? 24 : is12 ? 12 : 8,
      taxRate: 0.05,
      sacCode: '999723',
      matchedFromCatalog: false,
    }
  }
  if (isPersonalTrainingMembership({ category, productName: planName })) {
    const isSe = /se pt|super elite/.test(nameNorm)
    const isElite = /\bept\b|elite/.test(nameNorm)
    const is144 = /144|12\s*month|year/.test(nameNorm)
    const is72 = /72|6\s*month/.test(nameNorm)
    const is36 = /36|3\s*month/.test(nameNorm)
    const perSession = isSe ? 249900 : isElite ? 199900 : 169900
    const sessions = is144 ? 144 : is72 ? 72 : is36 ? 36 : 12
    const days = is144 ? 365 : is72 ? 180 : is36 ? 90 : 30
    return {
      canonicalProductId: 'prod_pt_custom',
      canonicalName: String(planName || 'Personal Training'),
      category: isSe ? 'super_elite_pt' : isElite ? 'elite_pt' : 'premium_pt',
      listPriceMinor: perSession * sessions,
      validityDays: days,
      sessionsTotal: sessions,
      taxRate: 0.05,
      sacCode: '999723',
      matchedFromCatalog: false,
    }
  }
  if (/happy\s*hour/.test(nameNorm)) {
    return {
      canonicalProductId: 'prod_004',
      canonicalName: String(planName || 'Annual Happy Hours Gym Membership'),
      category: 'gym_membership',
      listPriceMinor: 2999900,
      validityDays: 365,
      sessionsTotal: null,
      taxRate: 0.05,
      sacCode: '999723',
      matchedFromCatalog: false,
    }
  }
  if (/marketing|shoot|display/.test(nameNorm) || catLower === 'marketing' || catLower === 'video_shoot') {
    return {
      canonicalProductId: 'prod_095',
      canonicalName: String(planName || 'Marketing Display'),
      category: 'marketing',
      listPriceMinor: 2500000,
      validityDays: 30,
      sessionsTotal: null,
      taxRate: 0.18,
      sacCode: '998361',
      matchedFromCatalog: false,
    }
  }

  return {
    canonicalProductId: String(productId || 'prod_001'),
    canonicalName: String(planName || 'Annual Gym Membership Package 1'),
    category: (category as ProductCategory) || 'gym_membership',
    listPriceMinor: 4350000,
    validityDays: 365,
    sessionsTotal: null,
    taxRate: 0.05,
    sacCode: '999723',
    matchedFromCatalog: false,
  }
}

/**
 * Returns the effective monetary value (paise, GST-inclusive) of a membership:
 * uses actual `amount_paid` / `amountPaid` if > 0, else falls back cleanly to the
 * canonical Powai Studio catalog tariff (flagged `isEstimated: true`).
 */
export function resolveEffectiveMembershipValueMinor(
  ms?: {
    amount_paid?: number | bigint | null
    amountPaid?: number | bigint | null
    product_name?: string | null
    productName?: string | null
    product_id?: string | null
    productId?: string | null
    product_category?: string | null
    category?: string | null
  } | null,
  catalogProducts?: Product[]
): EffectiveMembershipValue {
  const canonical = resolveCanonicalPlanInfo(
    ms?.productName ?? ms?.product_name,
    ms?.productId ?? ms?.product_id,
    ms?.category ?? ms?.product_category,
    catalogProducts
  )
  const rawPaid = Number(ms?.amountPaid ?? ms?.amount_paid ?? 0)
  if (Number.isFinite(rawPaid) && rawPaid > 0) {
    return { amountMinor: rawPaid, isEstimated: false, canonical }
  }
  return { amountMinor: canonical.listPriceMinor, isEstimated: true, canonical }
}

/**
 * Computes actual tenure in days between activation/enrolment date and expiry date.
 */
export function getMembershipTenureDays(
  ms?: {
    activation_date?: string | null
    activationDate?: string | null
    enrolment_date?: string | null
    enrolmentDate?: string | null
    expiry_date?: string | null
    expiryDate?: string | null
  } | null,
  fallbackDays = 365
): number {
  const startStr = ms?.activationDate ?? ms?.activation_date ?? ms?.enrolmentDate ?? ms?.enrolment_date
  const endStr = ms?.expiryDate ?? ms?.expiry_date
  if (!startStr || !endStr) return fallbackDays
  try {
    const diff = Math.round(
      (parseLocalDate(endStr.slice(0, 10)).getTime() - parseLocalDate(startStr.slice(0, 10)).getTime()) /
        86400000
    )
    return diff > 0 && diff <= 1500 ? diff : fallbackDays
  } catch {
    return fallbackDays
  }
}

/**
 * Monthly amortized value (MRR contribution in paise) for a membership.
 * Short packs (<= 35 days) recognise 100% in 1 month; multi-month plans amortize evenly.
 */
export function computeMembershipMrrMinor(
  ms?: {
    amount_paid?: number | bigint | null
    amountPaid?: number | bigint | null
    product_name?: string | null
    productName?: string | null
    product_id?: string | null
    productId?: string | null
    product_category?: string | null
    category?: string | null
    activation_date?: string | null
    activationDate?: string | null
    enrolment_date?: string | null
    enrolmentDate?: string | null
    expiry_date?: string | null
    expiryDate?: string | null
  } | null,
  catalogProducts?: Product[]
): number {
  const { amountMinor, canonical } = resolveEffectiveMembershipValueMinor(ms, catalogProducts)
  if (amountMinor <= 0) return 0
  const days = getMembershipTenureDays(ms, canonical.validityDays || 365)
  if (days <= 35) return amountMinor
  const months = Math.max(1, days / 30.4375)
  return Math.round(amountMinor / months)
}

/**
 * Classifies any membership/invoice line item into the 4 executive revenue streams.
 */
export function classifyRevenueStream(
  category?: string | null,
  planName?: string | null,
  invoiceNumber?: string | null
): RevenueStreamKey {
  const inv = String(invoiceNumber || '').toUpperCase()
  const cat = String(category || '').toLowerCase()
  const name = String(planName || '').toLowerCase()

  if (inv.includes('/POS/') || /locker|shake|protein|water|coffee|bar|massage|in\s*body|marketing|shoot|retail/.test(name) || ['locker', 'massage', 'body_assessment', 'ice_bath', 'marketing', 'video_shoot', 'display_item'].includes(cat)) {
    return 'retail_other'
  }
  if (isPersonalTrainingMembership({ category: cat, productName: planName })) {
    return 'pt'
  }
  if (['reformer_pilates', 'fitzone', 'spinning', 'yoga', 'zumba', 'mma', 'crossfit', 'hyrox', 'mat_pilates', 'dance_class', 'group_activity'].includes(cat) || /pilates|fitzone|spinning|yoga|zumba|mma|crossfit|hyrox/.test(name)) {
    return 'pilates_fitzone'
  }
  return 'membership'
}
