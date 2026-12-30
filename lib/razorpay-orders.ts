import { prisma } from '@/lib/prisma'

export interface RazorpayOrderMapping {
  orderId: string
  invoiceId: string
  expectedAmountMinor: number
  memberId: string
  createdAt: string
  verifiedAt?: string
  paymentId?: string
  /** Catalog plan chosen server-side (self-service plan purchases only) */
  planId?: string
  planTitle?: string
}

const g = globalThis as unknown as {
  __dna360_razorpay_orders?: Map<string, RazorpayOrderMapping>
}
if (!g.__dna360_razorpay_orders) {
  g.__dna360_razorpay_orders = new Map<string, RazorpayOrderMapping>()
}
const orderMappings = g.__dna360_razorpay_orders

export function saveOrderMapping(orderId: string, mapping: RazorpayOrderMapping): Promise<void> | void {
  orderMappings.set(orderId, mapping)

  if (process.env.NODE_ENV === 'test') {
    return
  }

  // Persist to Supabase and return promise so callers can await on serverless
  return prisma.razorpayOrderRecord.upsert({
    where: { orderId },
    create: {
      orderId,
      invoiceId: mapping.invoiceId,
      memberId: mapping.memberId,
      expectedAmountMinor: BigInt(mapping.expectedAmountMinor),
      status: 'created',
      paymentId: mapping.paymentId || null,
      planId: mapping.planId || null,
      planTitle: mapping.planTitle || null,
    },
    update: {
      paymentId: mapping.paymentId || null,
      planId: mapping.planId || null,
      planTitle: mapping.planTitle || null,
    },
  }).then(() => undefined).catch(err => {
    console.error('Failed to persist RazorpayOrderRecord to Supabase:', err)
    throw err
  })
}

export function getOrderMapping(orderId: string): RazorpayOrderMapping | null {
  return orderMappings.get(orderId) || null
}

export async function getOrderMappingAsync(orderId: string): Promise<RazorpayOrderMapping | null> {
  // Always read fresh state from DB in production so warm containers never return stale status
  if (process.env.NODE_ENV !== 'test' && process.env.DATABASE_URL) {
    try {
      const dbRecord = await prisma.razorpayOrderRecord.findUnique({
        where: { orderId },
      })
      if (dbRecord) {
        const mapping: RazorpayOrderMapping = {
          orderId: dbRecord.orderId,
          invoiceId: dbRecord.invoiceId,
          expectedAmountMinor: Number(dbRecord.expectedAmountMinor),
          memberId: dbRecord.memberId,
          createdAt: dbRecord.createdAt.toISOString(),
          verifiedAt: dbRecord.verifiedAt?.toISOString(),
          paymentId: dbRecord.paymentId || undefined,
          planId: dbRecord.planId || undefined,
          planTitle: dbRecord.planTitle || undefined,
        }
        orderMappings.set(orderId, mapping)
        return mapping
      }
    } catch (err) {
      console.error('Failed to query RazorpayOrderRecord from Supabase:', err)
    }
  }

  return orderMappings.get(orderId) || null
}

export async function markOrderVerified(orderId: string, paymentId: string): Promise<boolean> {
  const mapping = orderMappings.get(orderId)
  const now = new Date()

  if (process.env.NODE_ENV === 'test') {
    if (mapping?.verifiedAt) return false
    if (mapping) {
      mapping.verifiedAt = now.toISOString()
      mapping.paymentId = paymentId
    }
    return true
  }

  try {
    const updated = await prisma.razorpayOrderRecord.updateMany({
      where: {
        orderId,
        status: { not: 'paid' },
      },
      data: {
        status: 'paid',
        paymentId,
        verifiedAt: now,
      },
    })
    if (updated.count > 0 && mapping) {
      mapping.verifiedAt = now.toISOString()
      mapping.paymentId = paymentId
    }
    return updated.count > 0
  } catch (err) {
    console.error('Failed to update RazorpayOrderRecord in Supabase:', err)
    throw err
  }
}

/**
 * Releases a claimed order back to 'created' if downstream DB payment/plan writes throw,
 * so client/webhook retries can settle cleanly instead of permanently dropping the payment.
 */
export async function releaseOrderClaim(orderId: string): Promise<void> {
  const mapping = orderMappings.get(orderId)
  if (mapping) {
    delete mapping.verifiedAt
    delete mapping.paymentId
  }
  if (process.env.NODE_ENV === 'test') return
  await prisma.razorpayOrderRecord
    .updateMany({
      where: { orderId, status: 'paid' },
      data: { status: 'created', paymentId: null, verifiedAt: null },
    })
    .catch((err) => console.error('Failed to release RazorpayOrderRecord claim:', err))
}

export function clearOrderMappings(): void {
  orderMappings.clear()
}
