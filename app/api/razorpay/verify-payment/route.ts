import { NextRequest, NextResponse } from 'next/server'
import { verifyRazorpaySignature, fetchRazorpayOrder } from '@/lib/razorpay'
import { getServerSession } from '@/lib/server-auth'
import { getOrderMapping, getOrderMappingAsync, markOrderVerified, releaseOrderClaim, saveOrderMapping } from '@/lib/razorpay-orders'
import { getStoredInvoices, saveInvoices } from '@/lib/billing'
import { logAuditEvent } from '@/lib/audit'
import { recordPaymentInDb, applyPlanPurchaseInDb } from '@/lib/db/member-repo'

/**
 * Verifies Razorpay payment signature, validates expected amount matches,
 * marks invoice paid, and logs audit record (§4.3)
 */
export async function POST(req: NextRequest) {
  try {
    // 1. Session verification fail-closed
    const { session } = await getServerSession(req)
    if (!session) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authentication session required.', code: 'AUTH_REQUIRED' },
        { status: 401 }
      )
    }

    const body = await req.json().catch(() => ({}))
    const { orderId, paymentId, signature, amountMinor } = body

    if (!orderId || !paymentId || !signature) {
      return NextResponse.json(
        { error: 'orderId, paymentId, and signature are required for verification' },
        { status: 400 }
      )
    }

    // 2. Cryptographic signature check (timingSafeEqual)
    const isValid = verifyRazorpaySignature({
      orderId,
      paymentId,
      signature,
    })

    if (!isValid) {
      return NextResponse.json(
        { error: 'Invalid payment signature. Verification failed.' },
        { status: 400 }
      )
    }

    // 3. Load server-persisted order record (§4.3)
    let orderRecord = await getOrderMappingAsync(orderId)
    if (!orderRecord) {
      // Serverless instances don't share memory: rebuild the mapping from Razorpay's own
      // order record. Only accepted when the order is fully paid and carries our notes.
      const remote = await fetchRazorpayOrder(orderId)
      if (
        remote &&
        remote.status === 'paid' &&
        remote.amount_paid === remote.amount &&
        remote.notes?.memberId &&
        remote.notes?.invoiceId
      ) {
        orderRecord = {
          orderId,
          invoiceId: remote.notes.invoiceId,
          expectedAmountMinor: remote.amount,
          memberId: remote.notes.memberId,
          createdAt: new Date().toISOString(),
          planId: remote.notes.planId,
          planTitle: remote.notes.planTitle,
        }
        await saveOrderMapping(orderId, orderRecord)
      }
    }
    if (!orderRecord) {
      return NextResponse.json(
        { error: 'Order record not found or payment not confirmed by Razorpay.' },
        { status: 400 }
      )
    }

    // 3b. Account isolation: a member session may only verify its own orders
    const roleSlug = session.user.role?.slug?.toLowerCase() || ''
    const isMember = session.user.type === 'MEMBER' || roleSlug === 'member'
    if (isMember && orderRecord.memberId !== session.user.id) {
      return NextResponse.json(
        { error: 'Forbidden: Order does not belong to the authenticated member.' },
        { status: 403 }
      )
    }

    // 3c. Replay protection: an order settles exactly once
    if (orderRecord.verifiedAt) {
      if (orderRecord.paymentId === paymentId) {
        return NextResponse.json({
          success: true,
          verified: true,
          alreadyVerified: true,
          paymentId,
          orderId,
          invoiceId: orderRecord.invoiceId,
          amountMinor: orderRecord.expectedAmountMinor,
          planId: orderRecord.planId,
          planTitle: orderRecord.planTitle,
        })
      }
      return NextResponse.json(
        { error: 'This order has already been settled with a different payment.' },
        { status: 409 }
      )
    }

    // 4. Additionally assert captured amount equals expectedAmountMinor (§4.3)
    if (amountMinor !== undefined && Number(amountMinor) !== orderRecord.expectedAmountMinor) {
      // Amount mismatch -> 400 and an audit record
      logAuditEvent({
        actor: {
          id: session.user.id,
          name: session.user.name,
          email: session.user.email || undefined,
          role: session.user.role?.name || 'User',
        },
        action: 'UPDATE',
        entity: 'PaymentTamperingAlert',
        entityId: orderId,
        branchId: session.user.branchId || 'pow',
        description: `Payment verification amount mismatch for order ${orderId}: expected ${orderRecord.expectedAmountMinor} paise, received ${amountMinor} paise`,
        afterState: {
          orderId,
          paymentId,
          expectedAmountMinor: orderRecord.expectedAmountMinor,
          receivedAmountMinor: amountMinor,
        },
      })

      return NextResponse.json(
        { error: 'Payment amount mismatch. Verification failed.' },
        { status: 400 }
      )
    }

    // 5. Atomically claim order settlement (prevents race condition between callback & webhook)
    const claimed = await markOrderVerified(orderId, paymentId)
    if (!claimed) {
      return NextResponse.json({
        success: true,
        verified: true,
        alreadyVerified: true,
        paymentId,
        orderId,
        invoiceId: orderRecord.invoiceId,
        amountMinor: orderRecord.expectedAmountMinor,
        planId: orderRecord.planId,
        planTitle: orderRecord.planTitle,
      })
    }

    // 6. Mark invoice paid / partially paid in memory store
    const invoices = getStoredInvoices()
    const invoice = invoices.find((i) => i.id === orderRecord.invoiceId)
    if (invoice) {
      const settledAmount = orderRecord.expectedAmountMinor
      invoice.paidAmountMinor = (invoice.paidAmountMinor || 0) + settledAmount
      invoice.dueAmountMinor = Math.max(0, invoice.grandTotalMinor - invoice.paidAmountMinor)
      invoice.status = invoice.dueAmountMinor === 0 ? 'paid' : 'partially_paid'

      invoice.payments = invoice.payments || []
      invoice.payments.push({
        id: `pay_${Date.now()}`,
        mode: 'Online',
        amountMinor: settledAmount,
        transactionRef: paymentId,
        recordedAt: new Date().toISOString(),
      })

      saveInvoices(invoices)
    }

    // 7. Persist payment & plan activation in PostgreSQL (release claim on error so retries succeed)
    try {
      await recordPaymentInDb({
        invoiceId: orderRecord.invoiceId,
        memberId: orderRecord.memberId,
        amountMinor: orderRecord.expectedAmountMinor,
        transactionRef: paymentId,
        mode: 'Razorpay Live',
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

    // 7. Write audit log for successful payment settlement
    logAuditEvent({
      actor: {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email || undefined,
        role: session.user.role?.name || 'User',
      },
      action: 'UPDATE',
      entity: 'Invoice',
      entityId: orderRecord.invoiceId,
      branchId: session.user.branchId || 'pow',
      description: `Payment confirmed for invoice ${orderRecord.invoiceId} via Razorpay (Payment: ${paymentId}, Amount: ₹${orderRecord.expectedAmountMinor / 100})`,
      afterState: {
        invoiceId: orderRecord.invoiceId,
        orderId,
        paymentId,
        amountMinor: orderRecord.expectedAmountMinor,
      },
    })

    return NextResponse.json({
      success: true,
      verified: true,
      paymentId,
      orderId,
      invoiceId: orderRecord.invoiceId,
      amountMinor: orderRecord.expectedAmountMinor,
      planId: orderRecord.planId,
      planTitle: orderRecord.planTitle,
    })
  } catch (err: any) {
    console.error('Razorpay Verify Payment Error:', err)
    return NextResponse.json(
      { error: err.message || 'Signature verification failed' },
      { status: 500 }
    )
  }
}
