import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getOrderMappingAsync, markOrderVerified, releaseOrderClaim, saveOrderMapping } from '@/lib/razorpay-orders'
import { recordPaymentInDb, applyPlanPurchaseInDb } from '@/lib/db/member-repo'
import { getStoredInvoices, saveInvoices } from '@/lib/billing'
import { logAuditEvent } from '@/lib/audit'

export const dynamic = 'force-dynamic'

/**
 * POST /api/webhooks/razorpay
 * Server-to-server Razorpay Webhook handler (fail-closed HMAC SHA256 verification).
 * Guarantees payment settlement and membership activation even if the member closes
 * the mobile WebView/browser before the client-side verify-payment callback completes.
 */
export async function POST(req: NextRequest) {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim()
    if (!webhookSecret) {
      return NextResponse.json(
        { error: 'RAZORPAY_WEBHOOK_SECRET is not configured on server.' },
        { status: 500 }
      )
    }

    const rawBody = await req.text()
    const theirSig = req.headers.get('x-razorpay-signature') || ''
    const expectedSig = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex')

    const a = Buffer.from(expectedSig, 'utf8')
    const b = Buffer.from(theirSig, 'utf8')
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 })
    }

    const eventPayload = JSON.parse(rawBody || '{}')
    const eventType = String(eventPayload?.event || '')

    if (eventType !== 'payment.captured' && eventType !== 'order.paid') {
      return NextResponse.json({ received: true, ignored: true, event: eventType })
    }

    const paymentEntity = eventPayload?.payload?.payment?.entity || null
    const orderEntity = eventPayload?.payload?.order?.entity || null

    const orderId = String(paymentEntity?.order_id || orderEntity?.id || '').trim()
    const paymentId = String(paymentEntity?.id || `wh_pay_${orderId}`).trim()
    const amountMinor = Number(paymentEntity?.amount || orderEntity?.amount_paid || orderEntity?.amount || 0)
    const notes = {
      ...(orderEntity?.notes && !Array.isArray(orderEntity.notes) ? orderEntity.notes : {}),
      ...(paymentEntity?.notes && !Array.isArray(paymentEntity.notes) ? paymentEntity.notes : {}),
    }

    if (!orderId) {
      return NextResponse.json({ received: true, skipped: 'missing_order_id' })
    }

    let orderRecord = await getOrderMappingAsync(orderId)
    if (!orderRecord && notes.invoiceId && notes.memberId && amountMinor > 0) {
      orderRecord = {
        orderId,
        invoiceId: String(notes.invoiceId),
        expectedAmountMinor: amountMinor,
        memberId: String(notes.memberId),
        createdAt: new Date().toISOString(),
        planId: notes.planId ? String(notes.planId) : undefined,
        planTitle: notes.planTitle ? String(notes.planTitle) : undefined,
      }
      await saveOrderMapping(orderId, orderRecord)
    }

    if (!orderRecord) {
      return NextResponse.json({ received: true, skipped: 'order_mapping_not_found' })
    }

    if (
      orderRecord.expectedAmountMinor > 0 &&
      amountMinor > 0 &&
      amountMinor !== orderRecord.expectedAmountMinor
    ) {
      logAuditEvent({
        actor: { id: 'razorpay_webhook', name: 'Razorpay Webhook', role: 'System' },
        action: 'UPDATE',
        entity: 'PaymentTamperingAlert',
        entityId: orderId,
        branchId: 'pow',
        description: `Webhook amount mismatch for order ${orderId}: expected ${orderRecord.expectedAmountMinor}, received ${amountMinor}`,
      })
      return NextResponse.json({ error: 'Webhook amount mismatch' }, { status: 400 })
    }

    const claimed = await markOrderVerified(orderId, paymentId)
    if (!claimed) {
      return NextResponse.json({ received: true, alreadyVerified: true, orderId })
    }

    // Update in-memory invoice cache if present
    const invoices = getStoredInvoices()
    const invoice = invoices.find((i) => i.id === orderRecord!.invoiceId)
    if (invoice) {
      const settledAmount = orderRecord.expectedAmountMinor
      invoice.paidAmountMinor = (invoice.paidAmountMinor || 0) + settledAmount
      invoice.dueAmountMinor = Math.max(0, invoice.grandTotalMinor - invoice.paidAmountMinor)
      invoice.status = invoice.dueAmountMinor === 0 ? 'paid' : 'partially_paid'
      invoice.payments = invoice.payments || []
      invoice.payments.push({
        id: `pay_wh_${Date.now()}`,
        mode: 'Online',
        amountMinor: settledAmount,
        transactionRef: paymentId,
        recordedAt: new Date().toISOString(),
      })
      saveInvoices(invoices)
    }

    try {
      await recordPaymentInDb({
        invoiceId: orderRecord.invoiceId,
        memberId: orderRecord.memberId,
        amountMinor: orderRecord.expectedAmountMinor,
        transactionRef: paymentId,
        mode: 'Razorpay Webhook',
      })

      if (orderRecord.planId) {
        await applyPlanPurchaseInDb({
          memberId: orderRecord.memberId,
          planId: orderRecord.planId,
          amountMinor: orderRecord.expectedAmountMinor,
          paymentRef: paymentId,
          invoiceId: orderRecord.invoiceId,
        })
      }
    } catch (dbErr) {
      await releaseOrderClaim(orderId)
      throw dbErr
    }

    logAuditEvent({
      actor: { id: 'razorpay_webhook', name: 'Razorpay Webhook', role: 'System' },
      action: 'UPDATE',
      entity: 'Invoice',
      entityId: orderRecord.invoiceId,
      branchId: 'pow',
      description: `Webhook (${eventType}) settled invoice ${orderRecord.invoiceId} (Payment: ${paymentId}, Amount: ₹${orderRecord.expectedAmountMinor / 100})`,
      afterState: {
        eventType,
        orderId,
        paymentId,
        amountMinor: orderRecord.expectedAmountMinor,
      },
    })

    return NextResponse.json({ received: true, settled: true, orderId, paymentId })
  } catch (err: any) {
    console.error('[Razorpay Webhook Error]:', err)
    return NextResponse.json(
      { error: err?.message || 'Webhook processing error' },
      { status: 500 }
    )
  }
}
