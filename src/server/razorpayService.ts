import crypto from 'crypto';
import type { PaymentRecord, RazorpayMode, RefundTrackingStatus } from '../types/vexokart.js';
import { createServiceSupabaseClient } from './supabaseClient.js';
import { sanitizeText } from './security.js';
import { attachGstInvoicesToOrders, ensureGstInvoiceForOrder } from './gstInvoiceService.js';

const ORDER_FINALIZE_PROMISES = new Map<string, Promise<FinalizeResult>>();

export interface FinalizeResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  order?: any;
  duplicatePrevented?: boolean;
  paymentStatus?: string;
}

export function getRazorpayCredentials() {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '';
  return { keyId, keySecret, webhookSecret };
}

export function isRazorpayConfigured(): boolean {
  const { keyId, keySecret } = getRazorpayCredentials();
  return Boolean(keyId && keySecret);
}

export function isRazorpayWebhookConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_WEBHOOK_SECRET?.trim());
}

export function getRazorpayMode(): RazorpayMode {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) return 'unconfigured';
  if (keyId.startsWith('rzp_test_')) return 'test';
  if (keyId.startsWith('rzp_live_')) return 'live';
  return 'test';
}

export function getMaskedRazorpayKeyId(): string | null {
  const { keyId } = getRazorpayCredentials();
  if (!keyId) return null;
  if (keyId.length <= 12) return `${keyId.slice(0, 4)}****`;
  return `${keyId.slice(0, 9)}****${keyId.slice(-4)}`;
}

export function verifyRazorpayCheckoutSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
  keySecret: string
): boolean {
  if (!razorpayOrderId || !razorpayPaymentId || !signature || !keySecret) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');

  if (expected.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

export function verifyRazorpayWebhookSignature(
  rawBody: Buffer,
  signature: string,
  webhookSecret: string
): boolean {
  if (!signature || !webhookSecret) return false;
  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  if (expected.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

export async function createRazorpayOrderApi(params: {
  amountPaise: number;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<{ ok: true; data: any } | { ok: false; status: number; error: string }> {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay credentials (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on the server.',
    };
  }

  try {
    const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: params.amountPaise,
        currency: 'INR',
        receipt: params.receipt,
        notes: params.notes || {},
      }),
      signal: AbortSignal.timeout(15000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.id) {
      return {
        ok: false,
        status: res.status >= 400 && res.status < 500 ? 400 : 502,
        error: data?.error?.description || 'Unable to create Razorpay payment order.',
      };
    }

    return { ok: true, data };
  } catch (err: any) {
    return {
      ok: false,
      status: 502,
      error: err?.message || 'Network error connecting to Razorpay Orders API.',
    };
  }
}

export async function fetchRazorpayPaymentApi(
  paymentId: string
): Promise<{ ok: true; data: any } | { ok: false; status: number; error: string }> {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay API keys are not configured on the server.',
    };
  }

  try {
    const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${basicAuth}` },
        signal: AbortSignal.timeout(15000),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.id) {
      return {
        ok: false,
        status: 502,
        error: data?.error?.description || `Razorpay returned HTTP ${res.status} for payment lookup.`,
      };
    }
    return { ok: true, data };
  } catch (err: any) {
    return {
      ok: false,
      status: 502,
      error: err?.message || 'Unable to reach Razorpay Payments API.',
    };
  }
}

export async function fetchRazorpayOrderPaymentsApi(
  razorpayOrderId: string
): Promise<{ ok: true; items: any[] } | { ok: false; status: number; error: string }> {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay API keys are not configured on the server.',
    };
  }

  try {
    const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}/payments`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${basicAuth}` },
        signal: AbortSignal.timeout(15000),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: 502,
        error: data?.error?.description || `Razorpay returned HTTP ${res.status} fetching order payments.`,
      };
    }
    return { ok: true, items: Array.isArray(data?.items) ? data.items : [] };
  } catch (err: any) {
    return {
      ok: false,
      status: 502,
      error: err?.message || 'Unable to fetch order payments from Razorpay.',
    };
  }
}

export async function createRazorpayRefundApi(params: {
  paymentId: string;
  amountRupees?: number | null;
  speed?: 'normal' | 'optimum';
  notes?: Record<string, string>;
  receipt?: string;
}): Promise<{ ok: true; data: any } | { ok: false; status: number; error: string; rawSnippet?: string }> {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return {
      ok: false,
      status: 503,
      error: 'Razorpay API credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on the server.',
    };
  }

  const cleanPaymentId = String(params.paymentId || '').trim();
  if (!cleanPaymentId.startsWith('pay_')) {
    return {
      ok: false,
      status: 400,
      error: `Invalid Razorpay payment ID ("${cleanPaymentId || 'empty'}"). Must start with "pay_".`,
    };
  }

  const body: Record<string, unknown> = {};
  if (params.amountRupees !== undefined && params.amountRupees !== null && params.amountRupees > 0) {
    body.amount = Math.round(params.amountRupees * 100);
  }
  if (params.speed) {
    body.speed = params.speed;
  }
  if (params.notes && typeof params.notes === 'object') {
    body.notes = params.notes;
  }
  if (params.receipt) {
    body.receipt = params.receipt;
  }

  try {
    const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(cleanPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      }
    );

    const rawText = await res.text().catch(() => '');
    let data: any = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { raw: rawText };
    }

    if (!res.ok) {
      const errMsg =
        data?.error?.description ||
        data?.error?.reason ||
        data?.message ||
        `Razorpay returned HTTP ${res.status} when issuing refund.`;
      return {
        ok: false,
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        error: errMsg,
        rawSnippet: rawText.slice(0, 200),
      };
    }

    return { ok: true, data };
  } catch (err: any) {
    return {
      ok: false,
      status: 502,
      error: err?.message || 'Network error reaching Razorpay Refund API.',
    };
  }
}

export function formatPaymentMethodDetail(paymentEntity: any): string {
  if (!paymentEntity || typeof paymentEntity !== 'object') return 'Razorpay Verified';
  const method = String(paymentEntity.method || '').toLowerCase();
  if (method === 'upi') {
    const vpa = sanitizeText(paymentEntity.vpa, 60);
    return vpa ? `UPI (${vpa})` : 'UPI';
  }
  if (method === 'card') {
    const network = sanitizeText(paymentEntity.card?.network, 24);
    const last4 = sanitizeText(paymentEntity.card?.last4, 4);
    if (network && last4) return `Card (${network} ••${last4})`;
    return last4 ? `Card (••${last4})` : 'Card';
  }
  if (method === 'netbanking') {
    const bank = sanitizeText(paymentEntity.bank, 32);
    return bank ? `NetBanking (${bank})` : 'NetBanking';
  }
  if (method === 'wallet') {
    const wallet = sanitizeText(paymentEntity.wallet, 32);
    return wallet ? `Wallet (${wallet})` : 'Wallet';
  }
  if (method === 'emi') return 'EMI';
  return method ? `Razorpay (${method})` : 'Razorpay Verified';
}

export function sanitizePaymentRow(p: any): PaymentRecord {
  const raw = (p?.raw_payload && typeof p.raw_payload === 'object' ? p.raw_payload : {}) as Record<string, any>;
  const refundTrack =
    raw.refund_tracking && typeof raw.refund_tracking === 'object'
      ? (raw.refund_tracking as Record<string, any>)
      : {};

  const modeHint: RazorpayMode =
    p?.provider === 'razorpay'
      ? raw.razorpay_mode === 'live'
        ? 'live'
        : raw.razorpay_mode === 'test'
        ? 'test'
        : getRazorpayMode()
      : 'unconfigured';

  const refundStatus: RefundTrackingStatus =
    (p?.refund_status as RefundTrackingStatus) ||
    (refundTrack.status as RefundTrackingStatus) ||
    (p?.status === 'refunded' ? 'refunded' : 'none');

  return {
    id: p.id,
    order_id: p.order_id,
    provider: p.provider,
    provider_order_id: p.provider_order_id ?? null,
    provider_payment_id: p.provider_payment_id ?? null,
    amount: Number(p.amount ?? 0),
    currency: p.currency || 'INR',
    status: p.status,
    method_detail: p.method_detail ?? null,
    verified_at: p.verified_at ?? null,
    created_at: p.created_at,
    updated_at: p.updated_at,
    failure_reason: p.failure_reason ?? raw.failure_reason ?? null,
    refund_status: refundStatus,
    refund_amount:
      p.refund_amount !== undefined && p.refund_amount !== null
        ? Number(p.refund_amount)
        : refundTrack.amount !== undefined && refundTrack.amount !== null
        ? Number(refundTrack.amount)
        : null,
    refund_reference: p.refund_reference ?? refundTrack.reference ?? null,
    refund_notes: p.refund_notes ?? refundTrack.notes ?? null,
    refund_updated_at: refundTrack.updated_at ?? null,
    razorpay_mode: modeHint,
  };
}

export function sanitizeOrderForClient(order: any): any {
  if (!order) return order;
  return {
    ...order,
    payments: Array.isArray(order.payments)
      ? order.payments
          .map(sanitizePaymentRow)
          .sort(
            (a: PaymentRecord, b: PaymentRecord) =>
              new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          )
      : [],
    shipment_events: Array.isArray(order.shipment_events)
      ? [...order.shipment_events].sort(
          (a: any, b: any) =>
            new Date(b.event_time).getTime() - new Date(a.event_time).getTime()
        )
      : [],
  };
}

async function safelyDeductInventoryFromOrderItems(
  orderItems: any[],
  userId: string,
  orderNumber: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const serviceClient = createServiceSupabaseClient();
  if (!serviceClient) return { ok: false, error: 'Database service client unavailable.' };

  const deducted: Array<{ inventoryId: string; previousQty: number }> = [];

  for (const item of orderItems) {
    const qty = Math.max(1, Number(item.quantity || 1));
    const { data: inv } = await serviceClient
      .from('inventory')
      .select('id, stock_quantity')
      .eq('product_id', item.product_id)
      .is('variant_id', null)
      .maybeSingle();

    if (!inv || inv.stock_quantity < qty) {
      for (const d of deducted) {
        await serviceClient
          .from('inventory')
          .update({ stock_quantity: d.previousQty })
          .eq('id', d.inventoryId);
      }
      return {
        ok: false,
        error: `Insufficient stock for "${item.product_name}". Only ${inv?.stock_quantity ?? 0} unit(s) left.`,
      };
    }

    const nextQty = inv.stock_quantity - qty;
    const { data: updatedRows, error: updErr } = await serviceClient
      .from('inventory')
      .update({
        stock_quantity: nextQty,
        last_adjusted_by: userId,
        last_adjustment_reason: `Paid Order ${orderNumber} (-${qty})`,
      })
      .eq('id', inv.id)
      .eq('stock_quantity', inv.stock_quantity)
      .select('id');

    if (updErr || !updatedRows || updatedRows.length === 0) {
      for (const d of deducted) {
        await serviceClient
          .from('inventory')
          .update({ stock_quantity: d.previousQty })
          .eq('id', d.inventoryId);
      }
      return {
        ok: false,
        error: `Stock changed concurrently for "${item.product_name}".`,
      };
    }

    deducted.push({ inventoryId: inv.id, previousQty: inv.stock_quantity });

    if (nextQty === 0) {
      await serviceClient
        .from('products')
        .update({ status: 'out_of_stock' })
        .eq('id', item.product_id)
        .eq('status', 'published');
    }
  }

  return { ok: true };
}

export async function finalizeVerifiedRazorpayOrder(params: {
  orderId: string;
  paymentRowId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature?: string | null;
  verifiedPayment: any;
  source: 'checkout_verify' | 'webhook' | 'admin_sync';
}): Promise<FinalizeResult> {
  const existingPromise = ORDER_FINALIZE_PROMISES.get(params.orderId);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<FinalizeResult> => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) {
      return { ok: false, statusCode: 503, error: 'Supabase service client unavailable.' };
    }

    const { data: order } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*)')
      .eq('id', params.orderId)
      .maybeSingle();

    if (!order) {
      return { ok: false, statusCode: 404, error: 'Order record not found.' };
    }

    // Strict duplicate-payment prevention
    const alreadyCapturedRow = (order.payments ?? []).find(
      (p: any) =>
        p.status === 'captured' &&
        p.provider_payment_id === params.razorpayPaymentId
    );
    if (order.payment_status === 'paid' && alreadyCapturedRow) {
      return {
        ok: true,
        statusCode: 200,
        order: sanitizeOrderForClient(order),
        duplicatePrevented: true,
      };
    }

    if (order.payment_status === 'paid') {
      return {
        ok: true,
        statusCode: 200,
        order: sanitizeOrderForClient(order),
        duplicatePrevented: true,
      };
    }

    // Verify authoritative amount, currency, order binding & status against Razorpay response
    const vp = params.verifiedPayment;
    if (!vp || String(vp.order_id || '') !== params.razorpayOrderId) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Razorpay payment does not match this order ID.',
      };
    }

    const expectedPaise = Math.round(Number(order.total_amount) * 100);
    if (Number(vp.amount) !== expectedPaise || String(vp.currency || '').toUpperCase() !== 'INR') {
      await serviceClient
        .from('payments')
        .update({
          status: 'failed',
          provider_payment_id: params.razorpayPaymentId,
          raw_payload: {
            failure_reason: `Amount/currency mismatch (expected ${expectedPaise} INR, got ${vp.amount} ${vp.currency})`,
            razorpay_mode: getRazorpayMode(),
          },
        })
        .eq('id', params.paymentRowId);
      return {
        ok: false,
        statusCode: 400,
        error: 'Payment amount or currency mismatch detected. Order will not be marked paid.',
      };
    }

    const rzpStatus = String(vp.status || '').toLowerCase();
    const targetPaymentRow = (order.payments ?? []).find((p: any) => p.id === params.paymentRowId);
    const prevRaw =
      targetPaymentRow?.raw_payload && typeof targetPaymentRow.raw_payload === 'object'
        ? targetPaymentRow.raw_payload
        : {};

    if (rzpStatus === 'failed') {
      const failMsg = sanitizeText(vp.error_description || vp.error_reason, 200) || 'Payment failed at Razorpay.';
      await serviceClient
        .from('payments')
        .update({
          status: 'failed',
          provider_payment_id: params.razorpayPaymentId,
          raw_payload: {
            ...prevRaw,
            failure_reason: failMsg,
            razorpay_status: rzpStatus,
            razorpay_mode: getRazorpayMode(),
          },
        })
        .eq('id', params.paymentRowId);

      await serviceClient
        .from('orders')
        .update({ payment_status: 'failed' })
        .eq('id', order.id)
        .neq('payment_status', 'paid');

      return {
        ok: false,
        statusCode: 402,
        paymentStatus: 'failed',
        error: failMsg,
      };
    }

    if (rzpStatus !== 'captured') {
      // e.g. 'created' or 'authorized' -> NEVER mark unpaid/uncaptured orders as paid
      await serviceClient
        .from('payments')
        .update({
          status: rzpStatus === 'authorized' ? 'authorized' : 'pending',
          provider_payment_id: params.razorpayPaymentId,
          method_detail: formatPaymentMethodDetail(vp),
          raw_payload: {
            ...prevRaw,
            razorpay_status: rzpStatus,
            razorpay_mode: getRazorpayMode(),
          },
        })
        .eq('id', params.paymentRowId);

      return {
        ok: false,
        statusCode: 409,
        paymentStatus: rzpStatus || 'pending',
        error: `Payment status at Razorpay is "${rzpStatus || 'pending'}" and has not been captured yet. Order remains pending.`,
      };
    }

    // Payment is strictly verified & captured! Deduct inventory once if not already deducted.
    const alreadyDeducted = (order.payments ?? []).some(
      (p: any) => p?.raw_payload?.stock_deducted === true
    );
    let stockShortageWarning: string | null = null;

    if (!alreadyDeducted && Array.isArray(order.order_items) && order.order_items.length > 0) {
      const stockRes = await safelyDeductInventoryFromOrderItems(
        order.order_items,
        order.user_id,
        order.order_number
      );
      if (stockRes.ok === false) {
        stockShortageWarning = stockRes.error;
      }
    }

    const nowIso = new Date().toISOString();
    const methodDetail = formatPaymentMethodDetail(vp);

    await serviceClient
      .from('payments')
      .update({
        status: 'captured',
        provider_payment_id: params.razorpayPaymentId,
        provider_signature: params.razorpaySignature || targetPaymentRow?.provider_signature || null,
        method_detail: methodDetail,
        verified_at: nowIso,
        raw_payload: {
          ...prevRaw,
          razorpay_status: 'captured',
          razorpay_mode: getRazorpayMode(),
          verified_via: params.source,
          stock_deducted: !stockShortageWarning,
          stock_shortage_warning: stockShortageWarning,
          failure_reason: null,
        },
      })
      .eq('id', params.paymentRowId);

    const nextOrderStatus = order.status === 'new' ? 'confirmed' : order.status;
    await serviceClient
      .from('orders')
      .update({
        payment_status: 'paid',
        status: nextOrderStatus,
      })
      .eq('id', order.id);

    // Record coupon usage idempotently
    if (order.coupon_code && Number(order.discount_amount ?? 0) > 0) {
      const { data: couponRow } = await serviceClient
        .from('coupons')
        .select('id, used_count')
        .ilike('code', order.coupon_code)
        .maybeSingle();

      if (couponRow) {
        const { data: existingUsage } = await serviceClient
          .from('coupon_usage')
          .select('id')
          .eq('coupon_id', couponRow.id)
          .eq('order_id', order.id)
          .maybeSingle();

        if (!existingUsage) {
          await serviceClient.from('coupon_usage').insert({
            coupon_id: couponRow.id,
            user_id: order.user_id,
            order_id: order.id,
            discount_applied: Number(order.discount_amount),
          });
          await serviceClient
            .from('coupons')
            .update({ used_count: Number(couponRow.used_count) + 1 })
            .eq('id', couponRow.id);
        }
      }
    }

    // Clear active cart on initial checkout (skip if retrying an older unpaid order)
    if (!prevRaw.is_retry) {
      const { data: userCart } = await serviceClient
        .from('carts')
        .select('id')
        .eq('user_id', order.user_id)
        .maybeSingle();
      if (userCart?.id) {
        await serviceClient.from('cart_items').delete().eq('cart_id', userCart.id);
      }
    }

    if (stockShortageWarning) {
      await serviceClient.from('admin_activity_logs').insert({
        admin_id: null,
        action: 'payment_captured_stock_review',
        entity_type: 'order',
        entity_id: order.id,
        details: {
          order_number: order.order_number,
          provider_payment_id: params.razorpayPaymentId,
          warning: stockShortageWarning,
        },
      });
    }

    await serviceClient.from('notifications').insert({
      user_id: order.user_id,
      order_id: order.id,
      channel: 'in_app',
      title: `Payment Confirmed · ${order.order_number}`,
      message: `₹${Number(order.total_amount).toLocaleString('en-IN')} paid via ${methodDetail}. Payment ID: ${params.razorpayPaymentId}.`,
      status: 'sent',
      sent_at: nowIso,
    });

    // Phase 6: Automatically issue GST Tax Invoice upon verified online payment
    try {
      await ensureGstInvoiceForOrder({
        orderId: order.id,
        triggerEvent: 'razorpay_verified',
        allowPendingPlaceholder: true,
      });
    } catch {
      // Non-fatal if GST migration 007 is pending or config incomplete
    }

    const { data: updatedOrder } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
      .eq('id', order.id)
      .single();

    const [orderWithInvoice] = updatedOrder
      ? await attachGstInvoicesToOrders(serviceClient, [sanitizeOrderForClient(updatedOrder)], {
          customerView: true,
        })
      : [null];

    return {
      ok: true,
      statusCode: 200,
      order: orderWithInvoice,
    };
  })();

  ORDER_FINALIZE_PROMISES.set(params.orderId, run);
  try {
    return await run;
  } finally {
    ORDER_FINALIZE_PROMISES.delete(params.orderId);
  }
}
