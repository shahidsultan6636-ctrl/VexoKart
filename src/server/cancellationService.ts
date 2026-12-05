import crypto from 'crypto';
import type {
  CancellationAuditLogRecord,
  CancellationEligibility,
  CancellationTimelineEntry,
  ReturnRequestStatus,
} from '../types/vexokart.js';
import { createServiceSupabaseClient } from './supabaseClient.js';
import { sanitizeText } from './security.js';
import {
  createRazorpayRefundApi,
  getRazorpayMode,
  sanitizeOrderForClient,
} from './razorpayService.js';
import {
  cancelShiprocketOrderOrAwb,
  isDispatchedShipmentStatus,
  resolveEffectiveShiprocketMode,
  verifyPreDispatchShipmentStatus,
} from './shiprocketService.js';
import {
  attachGstInvoicesToOrders,
  recordInvoiceCancellationOrCreditNote,
} from './gstInvoiceService.js';

export type ServiceClient = NonNullable<ReturnType<typeof createServiceSupabaseClient>>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IN_FLIGHT_CANCEL_LOCKS = new Map<string, boolean>();

export const SHIPPED_BLOCK_MESSAGE =
  'Your order has already been shipped and cannot be cancelled now. You can contact our support team for assistance.';

export const ADMIN_DISPATCHED_BLOCK_MESSAGE =
  'Order shipment has already been picked up / dispatched by courier and cannot be cancelled. Only Return or RTO workflows apply.';

export const CUSTOMER_CANCELLATION_REASONS = [
  'Ordered by mistake',
  'Found a better price',
  'Delivery taking too long',
  'Changed my mind',
  'Ordered the wrong product',
  'Other',
] as const;

const DISPATCHED_ORDER_STATUSES = new Set([
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'rto',
  'returned',
]);

const TERMINAL_NO_CANCEL_STATUSES = new Set(['cancelled']);

function isSchemaMissingError(err: any): boolean {
  const msg = String(err?.message || err?.details || '');
  const code = String(err?.code || '');
  return (
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    code === '42703' ||
    code === '42P01' ||
    /Could not find the '[^']+' column/i.test(msg) ||
    /Could not find the table/i.test(msg) ||
    /does not exist/i.test(msg)
  );
}

function isStatusCheckConstraintError(err: any): boolean {
  const msg = String(err?.message || err?.details || '');
  const code = String(err?.code || '');
  return code === '23514' || /return_requests_status_check|violates check constraint/i.test(msg);
}

export function getActiveShipmentForCancellation(order: any): any | null {
  const list = Array.isArray(order?.shipments) ? order.shipments : [];
  const nonCancelled = list.filter((s: any) => String(s?.status || '').toLowerCase() !== 'cancelled');
  if (nonCancelled.length > 0) {
    return nonCancelled.find((s: any) => Boolean(s.awb_code)) || nonCancelled[0];
  }
  return list[0] || null;
}

export function getAnyDispatchedShipment(order: any): any | null {
  const list = Array.isArray(order?.shipments) ? order.shipments : [];
  return list.find((s: any) => isDispatchedShipmentStatus(s?.status)) || null;
}

export function hydrateCancellationRequestRow<T extends Record<string, any>>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const pd = (row.pickup_details && typeof row.pickup_details === 'object'
    ? row.pickup_details
    : {}) as Record<string, any>;

  const effectiveStatus =
    row.status === 'requested' &&
    (pd.cancellation_state === 'failed' || pd.cancellation_state === 'pending_verification')
      ? pd.cancellation_state
      : row.status;

  return {
    ...row,
    status: effectiveStatus,
    cancellation_stage: row.cancellation_stage ?? pd.cancellation_stage ?? null,
    shiprocket_cancel_status: row.shiprocket_cancel_status ?? pd.shiprocket_cancel_status ?? null,
    shiprocket_error: row.shiprocket_error ?? pd.shiprocket_error ?? null,
    verified_shipment_status: row.verified_shipment_status ?? pd.verified_shipment_status ?? null,
    cancelled_at: row.cancelled_at ?? pd.cancelled_at ?? null,
    refund_status: row.refund_status ?? pd.refund_status ?? null,
    timeline:
      Array.isArray(row.timeline) && row.timeline.length > 0
        ? row.timeline
        : Array.isArray(pd.timeline)
        ? pd.timeline
        : [],
  };
}

export function evaluateOrderCancellationEligibility(
  order: any,
  opts?: { forAdmin?: boolean }
): CancellationEligibility {
  const orderStatus = String(order?.status || '').toLowerCase();
  const activeShipment = getActiveShipmentForCancellation(order);
  const dispatchedShipment = getAnyDispatchedShipment(order);
  const pickups = Array.isArray(order?.pickup_requests) ? order.pickup_requests : [];
  const activePickup = pickups[0] || null;
  const requests = Array.isArray(order?.return_requests) ? order.return_requests : [];
  const activeCancellationReq = requests
    .map(hydrateCancellationRequestRow)
    .find(
      (r: any) =>
        r.type === 'cancellation' &&
        ['requested', 'pending_verification', 'failed'].includes(String(r.status))
    );

  const shipmentStatus = activeShipment?.status || dispatchedShipment?.status || null;
  const hasAwb = Boolean(activeShipment?.awb_code);
  const awbCode = activeShipment?.awb_code ? String(activeShipment.awb_code) : null;
  const hasPickupScheduled =
    orderStatus === 'pickup_scheduled' ||
    String(shipmentStatus || '').toLowerCase() === 'pickup_scheduled' ||
    String(activePickup?.pickup_status || '').toLowerCase() === 'scheduled';

  const isPrepaidPaid =
    order?.payment_method === 'razorpay' &&
    (order?.payment_status === 'paid' ||
      (order?.payments ?? []).some((p: any) => p.status === 'captured'));
  const isCodPaid = order?.payment_method === 'cod' && order?.payment_status === 'paid';
  const refundPreview: CancellationEligibility['refundPreview'] = isPrepaidPaid
    ? {
        refundEligible: true,
        gateway: 'razorpay',
        amount: Number(order.total_amount || 0),
        label: 'Online refund to your original payment method (typically 3–5 business days once processed).',
      }
    : isCodPaid
    ? {
        refundEligible: true,
        gateway: 'cod_manual',
        amount: Number(order.total_amount || 0),
        label: 'COD payment already collected — refund will be arranged via UPI / bank transfer.',
      }
    : {
        refundEligible: false,
        gateway: 'none',
        amount: 0,
        label: 'No refund required (payment has not been collected).',
      };

  const stageLabel =
    orderStatus === 'new'
      ? 'Order Placed'
      : orderStatus === 'confirmed'
      ? 'Confirmed'
      : orderStatus === 'ready_to_ship' && hasAwb
      ? 'AWB Assigned (Not Picked Up)'
      : orderStatus === 'ready_to_ship'
      ? 'Packed / Ready to Ship'
      : orderStatus === 'pickup_scheduled'
      ? 'Pickup Scheduled (Not Picked Up)'
      : orderStatus.replace(/_/g, ' ');

  if (TERMINAL_NO_CANCEL_STATUSES.has(orderStatus)) {
    return {
      eligible: false,
      isDispatched: false,
      hasActiveRequest: false,
      mode: 'blocked_terminal',
      code: 'ALREADY_CANCELLED',
      stageLabel: 'Cancelled',
      blockReason: 'This order is already cancelled.',
      adminBlockReason: 'Order is already cancelled.',
      shipmentStatus,
      hasAwb,
      awbCode,
      hasPickupScheduled,
      refundPreview,
    };
  }

  const pickupDispatched = ['picked_up', 'completed', 'dispatched'].includes(
    String(activePickup?.pickup_status || '').toLowerCase()
  );
  const isDispatched =
    DISPATCHED_ORDER_STATUSES.has(orderStatus) ||
    Boolean(dispatchedShipment) ||
    isDispatchedShipmentStatus(shipmentStatus) ||
    pickupDispatched;

  if (isDispatched) {
    return {
      eligible: false,
      isDispatched: true,
      hasActiveRequest: Boolean(activeCancellationReq),
      mode: 'blocked_dispatched',
      code: 'ALREADY_DISPATCHED',
      stageLabel,
      blockReason: SHIPPED_BLOCK_MESSAGE,
      adminBlockReason: ADMIN_DISPATCHED_BLOCK_MESSAGE,
      shipmentStatus,
      hasAwb,
      awbCode,
      hasPickupScheduled,
      refundPreview,
    };
  }

  if (activeCancellationReq && !opts?.forAdmin) {
    return {
      eligible: false,
      isDispatched: false,
      hasActiveRequest: true,
      mode: 'blocked_active_request',
      code: 'DUPLICATE_REQUEST',
      stageLabel,
      blockReason: `A cancellation request (${activeCancellationReq.request_number}) is already ${String(
        activeCancellationReq.status
      ).replace(/_/g, ' ')} for this order.`,
      adminBlockReason: null,
      shipmentStatus,
      hasAwb,
      awbCode,
      hasPickupScheduled,
      refundPreview,
    };
  }

  const needsShiprocketCancel = Boolean(
    activeShipment &&
      String(activeShipment.status || '').toLowerCase() !== 'cancelled' &&
      (activeShipment.provider_order_id ||
        activeShipment.provider_shipment_id ||
        activeShipment.awb_code ||
        orderStatus === 'pickup_scheduled')
  );

  return {
    eligible: true,
    isDispatched: false,
    hasActiveRequest: Boolean(activeCancellationReq),
    mode: needsShiprocketCancel ? 'shiprocket_cancel' : 'direct',
    code: needsShiprocketCancel ? 'ELIGIBLE_SHIPROCKET_PRE_DISPATCH' : 'ELIGIBLE_DIRECT',
    stageLabel,
    blockReason: null,
    adminBlockReason: null,
    shipmentStatus,
    hasAwb,
    awbCode,
    hasPickupScheduled,
    refundPreview,
  };
}

export async function attachCancellationMetaToOrders(
  serviceClient: ServiceClient | null,
  orders: any[],
  opts?: { includeAuditLogs?: boolean }
): Promise<any[]> {
  if (!Array.isArray(orders) || orders.length === 0) return [];
  if (!serviceClient) {
    return orders.map((o) => ({
      ...o,
      cancellation_eligibility: evaluateOrderCancellationEligibility(o),
    }));
  }

  const orderIds = orders.map((o) => o.id).filter(Boolean);
  const [{ data: reqRows }, { data: refRows }, auditRes] = await Promise.all([
    serviceClient
      .from('return_requests')
      .select('*')
      .in('order_id', orderIds)
      .order('created_at', { ascending: false }),
    serviceClient
      .from('refund_records')
      .select('*')
      .in('order_id', orderIds)
      .order('created_at', { ascending: false }),
    opts?.includeAuditLogs
      ? serviceClient
          .from('cancellation_audit_logs')
          .select('*')
          .in('order_id', orderIds)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: null, error: null }),
  ]);

  const reqByOrder = new Map<string, any[]>();
  for (const r of reqRows ?? []) {
    const arr = reqByOrder.get(r.order_id) || [];
    arr.push(hydrateCancellationRequestRow(r));
    reqByOrder.set(r.order_id, arr);
  }

  const refByOrder = new Map<string, any[]>();
  for (const r of refRows ?? []) {
    const arr = refByOrder.get(r.order_id) || [];
    arr.push(r);
    refByOrder.set(r.order_id, arr);
  }

  const auditByOrder = new Map<string, any[]>();
  if (auditRes && !auditRes.error && Array.isArray(auditRes.data)) {
    for (const a of auditRes.data) {
      const arr = auditByOrder.get(a.order_id) || [];
      arr.push(a);
      auditByOrder.set(a.order_id, arr);
    }
  }

  return orders.map((o) => {
    const merged = {
      ...o,
      return_requests: reqByOrder.get(o.id) ?? o.return_requests ?? [],
      refund_records: refByOrder.get(o.id) ?? o.refund_records ?? [],
      cancellation_audit_logs: auditByOrder.get(o.id) ?? o.cancellation_audit_logs ?? [],
    };
    return {
      ...merged,
      cancellation_eligibility: evaluateOrderCancellationEligibility(merged),
    };
  });
}

export async function fetchFullOrderForCancellation(
  serviceClient: ServiceClient,
  orderId: string,
  options?: { customerView?: boolean; includeAuditLogs?: boolean }
) {
  const { data } = await serviceClient
    .from('orders')
    .select(
      '*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)'
    )
    .eq('id', orderId)
    .maybeSingle();

  if (!data) return null;
  const [withGst] = await attachGstInvoicesToOrders(
    serviceClient,
    [sanitizeOrderForClient(data)],
    { customerView: Boolean(options?.customerView) }
  );
  const [withMeta] = await attachCancellationMetaToOrders(serviceClient, [withGst], {
    includeAuditLogs: options?.includeAuditLogs ?? true,
  });
  return withMeta;
}

async function writeAuditEntry(
  serviceClient: ServiceClient,
  entry: {
    orderId: string;
    returnRequestId?: string | null;
    actorId?: string | null;
    actorRole: 'customer' | 'admin' | 'system';
    eventType: string;
    previousOrderStatus?: string | null;
    nextOrderStatus?: string | null;
    shipmentStatus?: string | null;
    shiprocketResponse?: Record<string, unknown> | null;
    stockRestoredQty?: number;
    refundId?: string | null;
    message: string;
  }
) {
  try {
    const { error } = await serviceClient.from('cancellation_audit_logs').insert({
      order_id: entry.orderId,
      return_request_id: entry.returnRequestId ?? null,
      actor_id: entry.actorId ?? null,
      actor_role: entry.actorRole,
      event_type: entry.eventType,
      previous_order_status: entry.previousOrderStatus ?? null,
      next_order_status: entry.nextOrderStatus ?? null,
      shipment_status: entry.shipmentStatus ?? null,
      shiprocket_response: entry.shiprocketResponse ?? null,
      stock_restored_qty: entry.stockRestoredQty ?? 0,
      refund_id: entry.refundId ?? null,
      message: entry.message,
    });
    if (error && !isSchemaMissingError(error)) {
      console.warn('[Cancellation Audit Insert Warning]', error.message);
    }
  } catch {
    // fallback covered below
  }

  try {
    await serviceClient.from('admin_activity_logs').insert({
      admin_id: entry.actorId ?? null,
      action: `cancellation:${entry.eventType}`,
      entity_type: 'cancellation_audit',
      entity_id: entry.orderId,
      details: {
        return_request_id: entry.returnRequestId ?? null,
        actor_role: entry.actorRole,
        previous_order_status: entry.previousOrderStatus ?? null,
        next_order_status: entry.nextOrderStatus ?? null,
        shipment_status: entry.shipmentStatus ?? null,
        stock_restored_qty: entry.stockRestoredQty ?? 0,
        refund_id: entry.refundId ?? null,
        message: entry.message,
      },
    });
  } catch {
    // Non-fatal logging
  }
}

async function safeInsertCancellationRequest(
  serviceClient: ServiceClient,
  payload: Record<string, any>
): Promise<{ data: any; error: any }> {
  const { data, error } = await serviceClient
    .from('return_requests')
    .insert(payload)
    .select('*')
    .single();

  if (!error && data) {
    return { data: hydrateCancellationRequestRow(data), error: null };
  }

  if (!isSchemaMissingError(error) && !isStatusCheckConstraintError(error)) {
    return { data: null, error };
  }

  const fallbackStatus =
    payload.status === 'failed' || payload.status === 'pending_verification'
      ? 'requested'
      : payload.status;

  const fallbackPickupDetails = {
    ...(payload.pickup_details && typeof payload.pickup_details === 'object'
      ? payload.pickup_details
      : {}),
    cancellation_state: payload.status,
    cancellation_stage: payload.cancellation_stage ?? null,
    shiprocket_cancel_status: payload.shiprocket_cancel_status ?? null,
    shiprocket_error: payload.shiprocket_error ?? null,
    verified_shipment_status: payload.verified_shipment_status ?? null,
    cancelled_at: payload.cancelled_at ?? null,
    refund_status: payload.refund_status ?? null,
    timeline: payload.timeline ?? [],
  };

  const strippedPayload: Record<string, any> = {
    request_number: payload.request_number,
    order_id: payload.order_id,
    user_id: payload.user_id,
    type: payload.type,
    status: fallbackStatus,
    reason: payload.reason,
    customer_notes: payload.customer_notes ?? null,
    admin_notes: payload.admin_notes ?? null,
    rejection_reason: payload.rejection_reason ?? null,
    pickup_details: fallbackPickupDetails,
    resolution_type: payload.resolution_type ?? 'cancellation',
    requested_refund_amount: payload.requested_refund_amount ?? 0,
    approved_refund_amount: payload.approved_refund_amount ?? 0,
  };

  const res2 = await serviceClient
    .from('return_requests')
    .insert(strippedPayload)
    .select('*')
    .single();

  return {
    data: res2.data ? hydrateCancellationRequestRow(res2.data) : null,
    error: res2.error,
  };
}

async function safeUpdateCancellationRequest(
  serviceClient: ServiceClient,
  requestId: string,
  existingRow: any,
  updates: Record<string, any>
): Promise<{ data: any; error: any }> {
  const { data, error } = await serviceClient
    .from('return_requests')
    .update(updates)
    .eq('id', requestId)
    .select('*')
    .single();

  if (!error && data) {
    return { data: hydrateCancellationRequestRow(data), error: null };
  }

  if (!isSchemaMissingError(error) && !isStatusCheckConstraintError(error)) {
    return { data: null, error };
  }

  const prevPd = (existingRow?.pickup_details && typeof existingRow.pickup_details === 'object'
    ? existingRow.pickup_details
    : {}) as Record<string, any>;

  const nextStatus =
    updates.status === 'failed' || updates.status === 'pending_verification'
      ? 'requested'
      : updates.status ?? existingRow?.status;

  const mergedPickupDetails = {
    ...prevPd,
    ...(updates.pickup_details && typeof updates.pickup_details === 'object' ? updates.pickup_details : {}),
    cancellation_state: updates.status ?? prevPd.cancellation_state,
    ...(updates.cancellation_stage !== undefined ? { cancellation_stage: updates.cancellation_stage } : {}),
    ...(updates.shiprocket_cancel_status !== undefined
      ? { shiprocket_cancel_status: updates.shiprocket_cancel_status }
      : {}),
    ...(updates.shiprocket_error !== undefined ? { shiprocket_error: updates.shiprocket_error } : {}),
    ...(updates.verified_shipment_status !== undefined
      ? { verified_shipment_status: updates.verified_shipment_status }
      : {}),
    ...(updates.cancelled_at !== undefined ? { cancelled_at: updates.cancelled_at } : {}),
    ...(updates.refund_status !== undefined ? { refund_status: updates.refund_status } : {}),
    ...(updates.timeline !== undefined ? { timeline: updates.timeline } : {}),
  };

  const safePatch: Record<string, any> = {
    pickup_details: mergedPickupDetails,
  };
  if (nextStatus) safePatch.status = nextStatus;
  if (updates.admin_notes !== undefined) safePatch.admin_notes = updates.admin_notes;
  if (updates.rejection_reason !== undefined) safePatch.rejection_reason = updates.rejection_reason;
  if (updates.approved_refund_amount !== undefined) {
    safePatch.approved_refund_amount = updates.approved_refund_amount;
  }

  const res2 = await serviceClient
    .from('return_requests')
    .update(safePatch)
    .eq('id', requestId)
    .select('*')
    .single();

  return {
    data: res2.data ? hydrateCancellationRequestRow(res2.data) : null,
    error: res2.error,
  };
}

async function markOrderCancelledSafely(
  serviceClient: ServiceClient,
  params: {
    orderId: string;
    reason: string;
    actorId: string;
    nowIso: string;
  }
) {
  const { error } = await serviceClient
    .from('orders')
    .update({
      status: 'cancelled',
      cancelled_at: params.nowIso,
      cancellation_reason: params.reason,
      cancelled_by: params.actorId,
    })
    .eq('id', params.orderId);

  if (error && isSchemaMissingError(error)) {
    await serviceClient
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', params.orderId);
  }
}

export async function restoreOrderInventoryOnce(
  serviceClient: ServiceClient,
  order: any,
  actorId: string,
  reason: string
): Promise<{ restored: boolean; totalUnits: number; alreadyRestored: boolean; skippedReason?: string }> {
  const stockWasDeducted =
    order.payment_method === 'cod' ||
    (order.payments ?? []).some(
      (p: any) =>
        p.status === 'captured' ||
        p.status === 'refunded' ||
        p?.raw_payload?.stock_deducted === true
    );

  if (!stockWasDeducted) {
    return {
      restored: false,
      totalUnits: 0,
      alreadyRestored: false,
      skippedReason: 'Stock was not deducted for unpaid online order.',
    };
  }

  if (order.stock_restored === true) {
    return { restored: false, totalUnits: 0, alreadyRestored: true };
  }

  const { data: priorRestoreLog } = await serviceClient
    .from('admin_activity_logs')
    .select('id')
    .eq('action', 'cancellation_stock_restored')
    .eq('entity_id', order.id)
    .limit(1)
    .maybeSingle();

  if (priorRestoreLog) {
    return { restored: false, totalUnits: 0, alreadyRestored: true };
  }

  const nowIso = new Date().toISOString();
  const claimRes = await serviceClient
    .from('orders')
    .update({
      stock_restored: true,
      stock_restored_at: nowIso,
    })
    .eq('id', order.id)
    .eq('stock_restored', false)
    .select('id');

  if (!claimRes.error) {
    if (!claimRes.data || claimRes.data.length === 0) {
      return { restored: false, totalUnits: 0, alreadyRestored: true };
    }
  } else if (!isSchemaMissingError(claimRes.error)) {
    throw new Error(claimRes.error.message || 'Failed to claim inventory restoration lock.');
  }

  await serviceClient.from('admin_activity_logs').insert({
    admin_id: actorId,
    action: 'cancellation_stock_restored',
    entity_type: 'order',
    entity_id: order.id,
    details: {
      order_number: order.order_number,
      reason,
      restored_at: nowIso,
    },
  });

  let totalUnits = 0;
  for (const item of order.order_items ?? []) {
    const qty = Math.max(0, Number(item.quantity || 0));
    if (qty <= 0) continue;

    let invQuery = serviceClient
      .from('inventory')
      .select('id, stock_quantity')
      .eq('product_id', item.product_id);

    invQuery = item.variant_id
      ? invQuery.eq('variant_id', item.variant_id)
      : invQuery.is('variant_id', null);

    const { data: inv } = await invQuery.maybeSingle();
    if (!inv) continue;

    const prevQty = Number(inv.stock_quantity ?? 0);
    const nextQty = prevQty + qty;
    totalUnits += qty;

    await serviceClient
      .from('inventory')
      .update({
        stock_quantity: nextQty,
        last_adjusted_by: actorId,
        last_adjustment_reason: `Cancelled ${order.order_number} (+${qty}): ${sanitizeText(reason, 80)}`,
      })
      .eq('id', inv.id);

    if (nextQty > 0) {
      await serviceClient
        .from('products')
        .update({ status: 'published' })
        .eq('id', item.product_id)
        .eq('status', 'out_of_stock');
    }

    await serviceClient.from('admin_activity_logs').insert({
      admin_id: actorId,
      action: 'inventory_restored_on_cancel',
      entity_type: 'inventory',
      entity_id: item.product_id,
      details: {
        order_id: order.id,
        order_number: order.order_number,
        product_name: item.product_name,
        sku: item.sku,
        previous_stock: prevQty,
        new_stock: nextQty,
        delta: qty,
        reason,
      },
    });
  }

  return { restored: true, totalUnits, alreadyRestored: false };
}

export async function handleCancellationRefund(
  serviceClient: ServiceClient,
  params: {
    order: any;
    returnRequestId: string | null;
    actorId: string;
    reason: string;
    simulateRefundTest?: boolean;
  }
): Promise<{
  refundStatus: string;
  refundRecord: any | null;
  error: string | null;
}> {
  const { order, returnRequestId, actorId, reason, simulateRefundTest } = params;

  const isPaidRazorpay =
    order.payment_method === 'razorpay' &&
    (order.payment_status === 'paid' ||
      (order.payments ?? []).some((p: any) => p.status === 'captured'));

  if (!isPaidRazorpay) {
    if (order.payment_method === 'cod' && order.payment_status === 'paid') {
      return {
        refundStatus: 'manual_refund_required',
        refundRecord: null,
        error: null,
      };
    }
    return {
      refundStatus: 'not_applicable',
      refundRecord: null,
      error: null,
    };
  }

  // Prevent duplicate refunds
  const { data: existingRefunds } = await serviceClient
    .from('refund_records')
    .select('*')
    .eq('order_id', order.id)
    .in('status', ['pending', 'processing', 'completed'])
    .order('created_at', { ascending: false });

  if (existingRefunds && existingRefunds.length > 0) {
    const existing = existingRefunds[0];
    return {
      refundStatus: existing.status,
      refundRecord: existing,
      error: null,
    };
  }

  const capturedPayment = (order.payments ?? []).find(
    (p: any) => p.status === 'captured' && String(p.provider_payment_id || '').startsWith('pay_')
  );

  const amountRupees = Number(order.total_amount || 0);
  if (amountRupees <= 0) {
    return { refundStatus: 'not_applicable', refundRecord: null, error: null };
  }

  if (!capturedPayment) {
    return {
      refundStatus: 'failed',
      refundRecord: null,
      error: 'Paid order does not have a captured Razorpay payment ID for automatic refund.',
    };
  }

  const refundNumber = `RFND-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
  // Fetch raw_payload directly from DB because sanitizeOrderForClient strips raw_payload
  const { data: rawPaymentRow } = await serviceClient
    .from('payments')
    .select('id, raw_payload')
    .eq('id', capturedPayment.id)
    .maybeSingle();

  const isSyntheticTest =
    Boolean(simulateRefundTest) &&
    getRazorpayMode() === 'test' &&
    rawPaymentRow?.raw_payload?.is_synthetic_test === true;

  let gatewayRefundId: string | null = null;
  let gatewayStatus: 'processing' | 'completed' | 'failed' = 'processing';
  let gatewayPayload: Record<string, unknown> = {};
  let gatewayError: string | null = null;

  if (isSyntheticTest) {
    gatewayRefundId = `rfnd_TEST_${crypto.randomBytes(4).toString('hex')}`;
    gatewayStatus = 'processing';
    gatewayPayload = {
      id: gatewayRefundId,
      entity: 'refund',
      amount: Math.round(amountRupees * 100),
      currency: 'INR',
      payment_id: capturedPayment.provider_payment_id,
      status: 'pending',
      test_mode: true,
      note: 'TEST MODE simulated refund initiation (never marks order refunded until settled)',
    };
  } else {
    const rzpRes = await createRazorpayRefundApi({
      paymentId: capturedPayment.provider_payment_id,
      amountRupees,
      notes: {
        order_number: order.order_number,
        order_id: order.id,
        reason: sanitizeText(reason, 100),
      },
      receipt: refundNumber,
    });

    if (!rzpRes.ok) {
      gatewayStatus = 'failed';
      gatewayError = rzpRes.error;
      gatewayPayload = { error: rzpRes.error, rawSnippet: rzpRes.rawSnippet ?? null };
    } else {
      gatewayRefundId = String(rzpRes.data?.id || '');
      const rzpRefundStatus = String(rzpRes.data?.status || '').toLowerCase();
      // NEVER mark order refunded unless Razorpay confirms status === 'processed'
      gatewayStatus = rzpRefundStatus === 'processed' ? 'completed' : 'processing';
      gatewayPayload = rzpRes.data;
    }
  }

  const { data: refundRow } = await serviceClient
    .from('refund_records')
    .insert({
      refund_number: refundNumber,
      order_id: order.id,
      payment_id: capturedPayment.id,
      return_request_id: returnRequestId,
      user_id: order.user_id,
      gateway: 'razorpay',
      provider_refund_id: gatewayRefundId,
      amount: amountRupees,
      currency: 'INR',
      status: gatewayStatus,
      failure_reason: gatewayError,
      notes: `Order ${order.order_number} cancellation refund (${sanitizeText(reason, 120)})`,
      processed_by: actorId,
      processed_at: gatewayStatus === 'completed' ? new Date().toISOString() : null,
      raw_payload: gatewayPayload,
    })
    .select('*')
    .single();

  if (gatewayStatus === 'completed') {
    await serviceClient
      .from('payments')
      .update({
        refund_status: 'refunded',
        refund_amount: amountRupees,
        refund_reference: gatewayRefundId,
        refund_notes: 'Auto-refund completed on order cancellation',
      })
      .eq('id', capturedPayment.id);

    await serviceClient
      .from('orders')
      .update({ payment_status: 'refunded' })
      .eq('id', order.id);
  } else if (gatewayStatus === 'processing') {
    await serviceClient
      .from('payments')
      .update({
        refund_status: 'refund_processing',
        refund_amount: amountRupees,
        refund_reference: gatewayRefundId,
        refund_notes: `Refund initiated (${gatewayRefundId}); awaiting Razorpay settlement`,
      })
      .eq('id', capturedPayment.id);
  }

  return {
    refundStatus: gatewayStatus,
    refundRecord: refundRow ?? null,
    error: gatewayError,
  };
}

async function cancelLocalShipmentAndPickup(
  serviceClient: ServiceClient,
  order: any,
  shipment: any,
  description: string
) {
  if (!shipment) return;
  const nowIso = new Date().toISOString();

  await serviceClient
    .from('shipments')
    .update({ status: 'cancelled' })
    .eq('id', shipment.id);

  await serviceClient
    .from('pickup_requests')
    .update({ pickup_status: 'cancelled' })
    .eq('shipment_id', shipment.id);

  await serviceClient.from('shipment_events').insert({
    shipment_id: shipment.id,
    order_id: order.id,
    event_status: 'cancelled',
    location: 'Seller / Shiprocket',
    description,
    event_time: nowIso,
    raw_payload: { cancelled_at: nowIso, source: 'smart_cancellation' },
  });
}

async function notifyOrderCancellationOutcome(
  serviceClient: ServiceClient,
  params: {
    userId: string;
    orderId: string;
    orderNumber: string;
    title: string;
    message: string;
  }
) {
  try {
    await serviceClient.from('notifications').insert({
      user_id: params.userId,
      order_id: params.orderId,
      channel: 'in_app',
      title: params.title,
      message: params.message,
      status: 'sent',
      sent_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

export async function executeCustomerCancellation(params: {
  serviceClient: ServiceClient;
  userId: string;
  orderId: string;
  reason: string;
  notes?: string;
  simulateShiprocketFailure?: string | null;
  simulateRefundTest?: boolean;
}): Promise<
  | {
      ok: true;
      status: number;
      request: any;
      order: any;
      refundRecord: any | null;
      stockRestoredQty: number;
      pendingVerification?: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      request?: any;
      order?: any;
      canRetry?: boolean;
      blockedDispatched?: boolean;
    }
> {
  const { serviceClient, userId, orderId, reason, notes, simulateShiprocketFailure, simulateRefundTest } = params;

  if (!UUID_RE.test(orderId)) {
    return { ok: false, status: 400, error: 'Invalid order ID format.' };
  }

  const cleanReason = sanitizeText(reason, 160);
  if (cleanReason.length < 3) {
    return {
      ok: false,
      status: 400,
      error: 'Please select or enter a valid cancellation reason (at least 3 characters).',
    };
  }
  const cleanNotes = sanitizeText(notes, 400) || null;

  if (IN_FLIGHT_CANCEL_LOCKS.get(orderId)) {
    return {
      ok: false,
      status: 409,
      error: 'A cancellation is already in progress for this order. Please wait a moment.',
    };
  }
  IN_FLIGHT_CANCEL_LOCKS.set(orderId, true);

  try {
    const order = await fetchFullOrderForCancellation(serviceClient, orderId, {
      customerView: true,
      includeAuditLogs: false,
    });

    if (!order || order.user_id !== userId) {
      return { ok: false, status: 404, error: 'Order not found.' };
    }

    const eligibility = evaluateOrderCancellationEligibility(order);

    if (eligibility.code === 'ALREADY_DISPATCHED') {
      return {
        ok: false,
        status: 400,
        error: SHIPPED_BLOCK_MESSAGE,
        order,
        blockedDispatched: true,
      };
    }

    if (eligibility.code === 'ALREADY_CANCELLED') {
      return {
        ok: false,
        status: 400,
        error: 'This order is already cancelled.',
        order,
      };
    }

    if (eligibility.hasActiveRequest) {
      return {
        ok: false,
        status: 409,
        error: eligibility.blockReason || 'A cancellation request already exists for this order.',
        order,
      };
    }

    const activeShipment = getActiveShipmentForCancellation(order);
    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const requestNumber = `CAN-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const nowIso = new Date().toISOString();
    const idempotencyKey = `cancel_${order.id}_${order.status}`;
    const prevOrderStatus = order.status;

    const timeline: CancellationTimelineEntry[] = [
      {
        step: 'requested',
        label: 'Cancellation Requested',
        status: 'done',
        timestamp: nowIso,
        detail: cleanReason,
      },
    ];

    let shiprocketStatusResult: string | null = null;
    let shiprocketRawResponse: Record<string, unknown> | null = null;
    let verifiedShipmentStatus = activeShipment?.status || order.status;

    if (eligibility.mode === 'shiprocket_cancel' && activeShipment) {
      const verifyCheck = await verifyPreDispatchShipmentStatus({
        shipment: activeShipment,
        isTestMode: modeInfo.isTestMode,
        context: {
          orderId: order.id,
          shipmentId: activeShipment.id,
          adminId: userId,
        },
      });
      verifiedShipmentStatus = verifyCheck.verifiedStatus;

      if (verifyCheck.isDispatched) {
        if (!DISPATCHED_ORDER_STATUSES.has(order.status)) {
          await serviceClient
            .from('shipments')
            .update({ status: verifyCheck.verifiedStatus })
            .eq('id', activeShipment.id);
          await serviceClient
            .from('orders')
            .update({ status: verifyCheck.verifiedStatus === 'delivered' ? 'delivered' : 'shipped' })
            .eq('id', order.id);
        }
        await writeAuditEntry(serviceClient, {
          orderId: order.id,
          actorId: userId,
          actorRole: 'customer',
          eventType: 'blocked_dispatched_upstream',
          previousOrderStatus: prevOrderStatus,
          nextOrderStatus: prevOrderStatus,
          shipmentStatus: verifyCheck.verifiedStatus,
          message: `Blocked customer cancellation: courier status verified as "${verifyCheck.verifiedStatus}".`,
        });

        const updatedOrder = await fetchFullOrderForCancellation(serviceClient, order.id, { customerView: true });
        return {
          ok: false,
          status: 400,
          error: SHIPPED_BLOCK_MESSAGE,
          order: updatedOrder,
          blockedDispatched: true,
        };
      }

      if (verifyCheck.verificationError) {
        timeline.push({
          step: 'pending_verification',
          label: 'Shipment Verification Pending',
          status: 'pending',
          timestamp: nowIso,
          detail: verifyCheck.verificationError,
        });

        const { data: pendingReq } = await safeInsertCancellationRequest(serviceClient, {
          request_number: requestNumber,
          order_id: order.id,
          user_id: userId,
          type: 'cancellation',
          status: 'pending_verification',
          reason: cleanReason,
          customer_notes: cleanNotes,
          resolution_type: 'cancellation',
          requested_refund_amount: eligibility.refundPreview.amount,
          approved_refund_amount: 0,
          cancellation_stage: order.status,
          verified_shipment_status: verifiedShipmentStatus,
          shiprocket_cancel_status: 'pending_verification',
          shiprocket_error: verifyCheck.verificationError,
          timeline,
          idempotency_key: idempotencyKey,
        });

        await writeAuditEntry(serviceClient, {
          orderId: order.id,
          returnRequestId: pendingReq?.id ?? null,
          actorId: userId,
          actorRole: 'customer',
          eventType: 'pending_verification',
          previousOrderStatus: prevOrderStatus,
          nextOrderStatus: prevOrderStatus,
          shipmentStatus: verifiedShipmentStatus,
          message: `Courier verification pending: ${verifyCheck.verificationError}`,
        });

        await notifyOrderCancellationOutcome(serviceClient, {
          userId,
          orderId: order.id,
          orderNumber: order.order_number,
          title: `Cancellation Verification Needed · ${order.order_number}`,
          message: `We received your cancellation request (${requestNumber}). Our shipping team is verifying courier dispatch status before confirming.`,
        });

        const refreshedOrder = await fetchFullOrderForCancellation(serviceClient, order.id, { customerView: true });
        return {
          ok: true,
          status: 202,
          request: pendingReq,
          order: refreshedOrder,
          refundRecord: null,
          stockRestoredQty: 0,
          pendingVerification: true,
        };
      }

      const srCancel = await cancelShiprocketOrderOrAwb({
        shipment: activeShipment,
        simulateFailure: simulateShiprocketFailure,
        context: {
          orderId: order.id,
          shipmentId: activeShipment.id,
          adminId: userId,
        },
      });
      shiprocketRawResponse = srCancel.rawResponse;

      if (!srCancel.ok || !srCancel.verifiedCancelled) {
        const srErr = srCancel.error || 'Shiprocket cancellation could not be confirmed.';
        timeline.push({
          step: 'shiprocket_cancel_failed',
          label: 'Courier Cancellation Failed',
          status: 'failed',
          timestamp: nowIso,
          detail: srErr,
        });

        const { data: failedReq } = await safeInsertCancellationRequest(serviceClient, {
          request_number: requestNumber,
          order_id: order.id,
          user_id: userId,
          type: 'cancellation',
          status: 'failed',
          reason: cleanReason,
          customer_notes: cleanNotes,
          resolution_type: 'cancellation',
          requested_refund_amount: eligibility.refundPreview.amount,
          approved_refund_amount: 0,
          cancellation_stage: order.status,
          verified_shipment_status: verifiedShipmentStatus,
          shiprocket_cancel_status: 'failed',
          shiprocket_error: srErr,
          timeline,
          idempotency_key: idempotencyKey,
        });

        await writeAuditEntry(serviceClient, {
          orderId: order.id,
          returnRequestId: failedReq?.id ?? null,
          actorId: userId,
          actorRole: 'customer',
          eventType: 'shiprocket_cancel_failed',
          previousOrderStatus: prevOrderStatus,
          nextOrderStatus: prevOrderStatus,
          shipmentStatus: verifiedShipmentStatus,
          shiprocketResponse: srCancel.rawResponse,
          message: `Shiprocket cancellation failed (${srErr}); order kept safely in "${prevOrderStatus}".`,
        });

        await notifyOrderCancellationOutcome(serviceClient, {
          userId,
          orderId: order.id,
          orderNumber: order.order_number,
          title: `Cancellation Requires Review · ${order.order_number}`,
          message: `We could not confirm courier cancellation yet (${requestNumber}). Our team has been alerted to retry or assist you shortly.`,
        });

        const intactOrder = await fetchFullOrderForCancellation(serviceClient, order.id, { customerView: true });
        return {
          ok: false,
          status: 502,
          error: `Courier cancellation failed: ${srErr}. Order remains active for safe admin verification and retry.`,
          request: failedReq,
          order: intactOrder,
          canRetry: true,
        };
      }

      shiprocketStatusResult = srCancel.shiprocketStatus || 'CANCELLED';
      timeline.push({
        step: 'shiprocket_cancelled',
        label: srCancel.simulated
          ? 'Courier Shipment Cancelled (Safe Test Mode)'
          : 'Courier Shipment Cancelled',
        status: 'done',
        timestamp: nowIso,
        detail: `${activeShipment.awb_code ? `AWB ${activeShipment.awb_code} · ` : ''}${shiprocketStatusResult}`,
      });

      await cancelLocalShipmentAndPickup(
        serviceClient,
        order,
        activeShipment,
        `Shipment cancelled via ${srCancel.simulated ? 'Safe Test Mode' : 'Shiprocket API'} on customer cancellation (${cleanReason})`
      );
    }

    await markOrderCancelledSafely(serviceClient, {
      orderId: order.id,
      reason: cleanReason,
      actorId: userId,
      nowIso,
    });

    const stockRes = await restoreOrderInventoryOnce(
      serviceClient,
      order,
      userId,
      `Customer Cancelled (${cleanReason})`
    );

    if (stockRes.restored) {
      timeline.push({
        step: 'stock_restored',
        label: 'Inventory Restored',
        status: 'done',
        timestamp: nowIso,
        detail: `Restored ${stockRes.totalUnits} unit(s) to stock.`,
      });
    }

    try {
      await recordInvoiceCancellationOrCreditNote({
        orderId: order.id,
        reason: `Customer cancellation: ${cleanReason}`,
        issueCreditNote: order.payment_status === 'paid',
      });
    } catch {
      // Non-fatal
    }

    const refundOutcome = await handleCancellationRefund(serviceClient, {
      order,
      returnRequestId: null,
      actorId: userId,
      reason: cleanReason,
      simulateRefundTest,
    });

    if (refundOutcome.refundStatus === 'completed') {
      timeline.push({
        step: 'refund_completed',
        label: 'Refund Processed',
        status: 'done',
        timestamp: nowIso,
        detail: `₹${Number(order.total_amount).toLocaleString('en-IN')} refunded (${refundOutcome.refundRecord?.provider_refund_id || 'Confirmed'})`,
      });
    } else if (refundOutcome.refundStatus === 'processing') {
      timeline.push({
        step: 'refund_processing',
        label: 'Refund Initiated',
        status: 'done',
        timestamp: nowIso,
        detail: `₹${Number(order.total_amount).toLocaleString('en-IN')} initiated (${refundOutcome.refundRecord?.provider_refund_id || 'Razorpay'}); processing 3–5 business days.`,
      });
    } else if (refundOutcome.refundStatus === 'failed') {
      timeline.push({
        step: 'refund_failed',
        label: 'Refund Requires Admin Attention',
        status: 'failed',
        timestamp: nowIso,
        detail: refundOutcome.error || 'Refund gateway initiation failed.',
      });
    } else {
      timeline.push({
        step: 'no_refund_needed',
        label: 'Order Cancelled Cleanly',
        status: 'done',
        timestamp: nowIso,
        detail: 'No refund required (payment was not collected).',
      });
    }

    const requestStatus: ReturnRequestStatus =
      refundOutcome.refundStatus === 'processing' || refundOutcome.refundStatus === 'failed'
        ? 'approved'
        : 'completed';

    const { data: savedReq } = await safeInsertCancellationRequest(serviceClient, {
      request_number: requestNumber,
      order_id: order.id,
      user_id: userId,
      type: 'cancellation',
      status: requestStatus,
      reason: cleanReason,
      customer_notes: cleanNotes,
      resolution_type: 'cancellation',
      requested_refund_amount: eligibility.refundPreview.amount,
      approved_refund_amount: eligibility.refundPreview.amount,
      cancellation_stage: prevOrderStatus,
      shiprocket_cancel_status: shiprocketStatusResult || 'not_applicable',
      verified_shipment_status: verifiedShipmentStatus,
      cancelled_at: nowIso,
      refund_status: refundOutcome.refundStatus,
      timeline,
      idempotency_key: idempotencyKey,
    });

    if (refundOutcome.refundRecord?.id && savedReq?.id) {
      await serviceClient
        .from('refund_records')
        .update({ return_request_id: savedReq.id })
        .eq('id', refundOutcome.refundRecord.id);
    }

    await writeAuditEntry(serviceClient, {
      orderId: order.id,
      returnRequestId: savedReq?.id ?? null,
      actorId: userId,
      actorRole: 'customer',
      eventType: 'cancelled_by_customer',
      previousOrderStatus: prevOrderStatus,
      nextOrderStatus: 'cancelled',
      shipmentStatus: shiprocketStatusResult ? 'cancelled' : verifiedShipmentStatus,
      shiprocketResponse: shiprocketRawResponse,
      stockRestoredQty: stockRes.totalUnits,
      refundId: refundOutcome.refundRecord?.id ?? null,
      message: `Order ${order.order_number} cancelled by customer (${cleanReason}). Stock restored: ${stockRes.totalUnits}. Refund: ${refundOutcome.refundStatus}.`,
    });

    const notifMsg =
      refundOutcome.refundStatus === 'completed' || refundOutcome.refundStatus === 'processing'
        ? `Order ${order.order_number} cancelled (${cleanReason}). Refund of ₹${Number(order.total_amount).toLocaleString('en-IN')} is ${
            refundOutcome.refundStatus === 'completed' ? 'completed' : 'initiated and processing'
          }.`
        : `Order ${order.order_number} has been cancelled successfully (${cleanReason}).`;

    await notifyOrderCancellationOutcome(serviceClient, {
      userId,
      orderId: order.id,
      orderNumber: order.order_number,
      title: `Order Cancelled · ${order.order_number}`,
      message: notifMsg,
    });

    const updatedOrder = await fetchFullOrderForCancellation(serviceClient, order.id, {
      customerView: true,
      includeAuditLogs: true,
    });

    return {
      ok: true,
      status: 200,
      request: savedReq,
      order: updatedOrder,
      refundRecord: refundOutcome.refundRecord,
      stockRestoredQty: stockRes.totalUnits,
    };
  } finally {
    IN_FLIGHT_CANCEL_LOCKS.delete(orderId);
  }
}

export async function adminCancelOrderDirect(params: {
  serviceClient: ServiceClient;
  adminId: string;
  orderId: string;
  reason?: string;
  adminNotes?: string | null;
  ipAddress?: string | null;
  simulateShiprocketFailure?: string | null;
  simulateRefundTest?: boolean;
}) {
  const { serviceClient, adminId, orderId, reason, adminNotes, simulateShiprocketFailure, simulateRefundTest } = params;
  if (!UUID_RE.test(orderId)) return { ok: false as const, status: 400, error: 'Invalid order ID.' };

  const cleanReason = sanitizeText(reason, 160) || 'Cancelled by Admin prior to dispatch';
  const cleanNotes = sanitizeText(adminNotes ?? undefined, 400) || null;

  if (IN_FLIGHT_CANCEL_LOCKS.get(orderId)) {
    return { ok: false as const, status: 409, error: 'Cancellation already in progress for this order.' };
  }
  IN_FLIGHT_CANCEL_LOCKS.set(orderId, true);

  try {
    const order = await fetchFullOrderForCancellation(serviceClient, orderId, {
      customerView: false,
      includeAuditLogs: true,
    });
    if (!order) return { ok: false as const, status: 404, error: 'Order not found.' };

    const eligibility = evaluateOrderCancellationEligibility(order, { forAdmin: true });
    if (eligibility.isDispatched) {
      return {
        ok: false as const,
        status: 400,
        error: eligibility.adminBlockReason || ADMIN_DISPATCHED_BLOCK_MESSAGE,
        blockedDispatched: true,
      };
    }
    if (eligibility.code === 'ALREADY_CANCELLED') {
      return { ok: false as const, status: 400, error: 'This order is already cancelled.' };
    }

    const activeShipment = getActiveShipmentForCancellation(order);
    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const nowIso = new Date().toISOString();
    const prevOrderStatus = order.status;
    let shiprocketResultMeta: Record<string, unknown> | null = null;

    if (eligibility.mode === 'shiprocket_cancel' && activeShipment) {
      const verifyCheck = await verifyPreDispatchShipmentStatus({
        shipment: activeShipment,
        isTestMode: modeInfo.isTestMode,
        context: {
          orderId: order.id,
          shipmentId: activeShipment.id,
          adminId,
        },
      });
      if (verifyCheck.isDispatched) {
        return {
          ok: false as const,
          status: 400,
          error: ADMIN_DISPATCHED_BLOCK_MESSAGE,
          blockedDispatched: true,
        };
      }

      const srCancel = await cancelShiprocketOrderOrAwb({
        shipment: activeShipment,
        simulateFailure: simulateShiprocketFailure,
        context: {
          orderId: order.id,
          shipmentId: activeShipment.id,
          adminId,
        },
      });
      shiprocketResultMeta = {
        ok: srCancel.ok,
        simulated: srCancel.simulated,
        shiprocketStatus: srCancel.shiprocketStatus,
      };
      if (!srCancel.ok || !srCancel.verifiedCancelled) {
        const srErr = srCancel.error || 'Unable to confirm courier cancellation.';
        return {
          ok: false as const,
          status: 502,
          error: `Shiprocket cancellation failed: ${srErr}`,
          shiprocketFailed: true,
          shiprocketError: srErr,
        };
      }

      await cancelLocalShipmentAndPickup(
        serviceClient,
        order,
        activeShipment,
        `Admin cancelled shipment (${cleanReason})`
      );
    }

    await markOrderCancelledSafely(serviceClient, {
      orderId: order.id,
      reason: cleanReason,
      actorId: adminId,
      nowIso,
    });

    const stockRes = await restoreOrderInventoryOnce(
      serviceClient,
      order,
      adminId,
      `Admin Cancelled (${cleanReason})`
    );

    try {
      await recordInvoiceCancellationOrCreditNote({
        orderId: order.id,
        reason: cleanReason,
        issueCreditNote: order.payment_status === 'paid',
      });
    } catch {
      // Non-fatal
    }

    const openReq = (order.return_requests ?? []).find(
      (r: any) =>
        r.type === 'cancellation' &&
        ['requested', 'pending_verification', 'failed'].includes(r.status)
    );

    const refundOutcome = await handleCancellationRefund(serviceClient, {
      order,
      returnRequestId: openReq?.id ?? null,
      actorId: adminId,
      reason: cleanReason,
      simulateRefundTest,
    });

    if (openReq) {
      const nextTimeline = [
        ...(Array.isArray(openReq.timeline) ? openReq.timeline : []),
        {
          step: 'admin_approved',
          label: 'Cancelled by Admin',
          status: 'done',
          timestamp: nowIso,
          detail: cleanNotes || cleanReason,
        },
      ];
      await safeUpdateCancellationRequest(serviceClient, openReq.id, openReq, {
        status: refundOutcome.refundStatus === 'processing' ? 'approved' : 'completed',
        admin_notes: cleanNotes,
        approved_refund_amount: eligibility.refundPreview.amount,
        shiprocket_cancel_status: activeShipment ? 'CANCELLED' : 'not_applicable',
        shiprocket_error: null,
        cancelled_at: nowIso,
        refund_status: refundOutcome.refundStatus,
        timeline: nextTimeline,
      });
    } else {
      const requestNumber = `CAN-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
      const { data: createdReq } = await safeInsertCancellationRequest(serviceClient, {
        request_number: requestNumber,
        order_id: order.id,
        user_id: order.user_id,
        type: 'cancellation',
        status: refundOutcome.refundStatus === 'processing' ? 'approved' : 'completed',
        reason: cleanReason,
        admin_notes: cleanNotes,
        resolution_type: 'cancellation',
        requested_refund_amount: eligibility.refundPreview.amount,
        approved_refund_amount: eligibility.refundPreview.amount,
        cancellation_stage: prevOrderStatus,
        shiprocket_cancel_status: activeShipment ? 'CANCELLED' : 'not_applicable',
        verified_shipment_status: activeShipment?.status || prevOrderStatus,
        cancelled_at: nowIso,
        refund_status: refundOutcome.refundStatus,
        timeline: [
          {
            step: 'admin_cancelled',
            label: 'Cancelled by Admin',
            status: 'done',
            timestamp: nowIso,
            detail: cleanReason,
          },
        ],
      });
      if (refundOutcome.refundRecord?.id && createdReq?.id) {
        await serviceClient
          .from('refund_records')
          .update({ return_request_id: createdReq.id })
          .eq('id', refundOutcome.refundRecord.id);
      }
    }

    await writeAuditEntry(serviceClient, {
      orderId: order.id,
      returnRequestId: openReq?.id ?? null,
      actorId: adminId,
      actorRole: 'admin',
      eventType: 'cancelled_by_admin',
      previousOrderStatus: prevOrderStatus,
      nextOrderStatus: 'cancelled',
      shipmentStatus: activeShipment ? 'cancelled' : prevOrderStatus,
      stockRestoredQty: stockRes.totalUnits,
      refundId: refundOutcome.refundRecord?.id ?? null,
      message: `Admin cancelled order ${order.order_number} (${cleanReason}). Stock restored: ${stockRes.totalUnits}. Refund: ${refundOutcome.refundStatus}.`,
    });

    await notifyOrderCancellationOutcome(serviceClient, {
      userId: order.user_id,
      orderId: order.id,
      orderNumber: order.order_number,
      title: `Order Cancelled · ${order.order_number}`,
      message:
        refundOutcome.refundStatus === 'completed' || refundOutcome.refundStatus === 'processing'
          ? `Your order ${order.order_number} has been cancelled (${cleanReason}). Refund of ₹${Number(order.total_amount).toLocaleString('en-IN')} has been ${
              refundOutcome.refundStatus === 'completed' ? 'completed' : 'initiated'
            }.`
          : `Your order ${order.order_number} has been cancelled (${cleanReason}).`,
    });

    const updated = await fetchFullOrderForCancellation(serviceClient, order.id, {
      customerView: false,
      includeAuditLogs: true,
    });
    return {
      ok: true as const,
      status: 200,
      order: updated,
      refundRecord: refundOutcome.refundRecord,
      stockRestoredQty: stockRes.totalUnits,
      shiprocketResult: shiprocketResultMeta,
      message: `Order ${order.order_number} cancelled safely.`,
    };
  } finally {
    IN_FLIGHT_CANCEL_LOCKS.delete(orderId);
  }
}

export async function adminApproveOrRetryCancellationRequest(params: {
  serviceClient: ServiceClient;
  adminId: string;
  requestId: string;
  adminNotes?: string;
  mode: 'approve' | 'retry';
  simulateShiprocketFailure?: string | null;
  simulateRefundTest?: boolean;
}) {
  const { serviceClient, adminId, requestId, adminNotes, mode, simulateShiprocketFailure, simulateRefundTest } = params;
  if (!UUID_RE.test(requestId)) return { ok: false as const, status: 400, error: 'Invalid request ID.' };

  const { data: rawReq, error: reqErr } = await serviceClient
    .from('return_requests')
    .select('*')
    .eq('id', requestId)
    .maybeSingle();

  if (reqErr || !rawReq) return { ok: false as const, status: 404, error: 'Cancellation request not found.' };
  const reqRow = hydrateCancellationRequestRow(rawReq);
  if (reqRow.type !== 'cancellation') {
    return { ok: false as const, status: 400, error: 'Selected record is not a cancellation request.' };
  }

  const order = await fetchFullOrderForCancellation(serviceClient, reqRow.order_id, {
    customerView: false,
    includeAuditLogs: true,
  });
  if (!order) return { ok: false as const, status: 404, error: 'Associated order not found.' };

  if (IN_FLIGHT_CANCEL_LOCKS.get(order.id)) {
    return { ok: false as const, status: 409, error: 'Order cancellation action already in progress.' };
  }
  IN_FLIGHT_CANCEL_LOCKS.set(order.id, true);

  try {
    const eligibility = evaluateOrderCancellationEligibility(order, { forAdmin: true });
    if (eligibility.isDispatched) {
      await writeAuditEntry(serviceClient, {
        orderId: order.id,
        returnRequestId: reqRow.id,
        actorId: adminId,
        actorRole: 'admin',
        eventType: 'admin_blocked_dispatched',
        previousOrderStatus: order.status,
        nextOrderStatus: order.status,
        shipmentStatus: eligibility.shipmentStatus,
        message: `Admin ${mode} blocked: shipment already dispatched (${eligibility.shipmentStatus || order.status}).`,
      });
      return {
        ok: false as const,
        status: 400,
        error: eligibility.adminBlockReason || ADMIN_DISPATCHED_BLOCK_MESSAGE,
        blockedDispatched: true,
      };
    }

    const activeShipment = getActiveShipmentForCancellation(order);
    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const nowIso = new Date().toISOString();
    const prevOrderStatus = order.status;
    const timeline: CancellationTimelineEntry[] = Array.isArray(reqRow.timeline) ? [...reqRow.timeline] : [];

    let shiprocketStatusResult = reqRow.shiprocket_cancel_status || 'not_applicable';
    let shiprocketRawResponse: Record<string, unknown> | null = null;

    if (order.status !== 'cancelled' && eligibility.mode === 'shiprocket_cancel' && activeShipment) {
      const verifyCheck = await verifyPreDispatchShipmentStatus({
        shipment: activeShipment,
        isTestMode: modeInfo.isTestMode,
        context: {
          orderId: order.id,
          shipmentId: activeShipment.id,
          adminId,
        },
      });
      if (verifyCheck.isDispatched) {
        return {
          ok: false as const,
          status: 400,
          error: ADMIN_DISPATCHED_BLOCK_MESSAGE,
          blockedDispatched: true,
        };
      }

      const srCancel = await cancelShiprocketOrderOrAwb({
        shipment: activeShipment,
        simulateFailure: simulateShiprocketFailure,
        context: {
          orderId: order.id,
          shipmentId: activeShipment.id,
          adminId,
        },
      });
      shiprocketRawResponse = srCancel.rawResponse;

      if (!srCancel.ok || !srCancel.verifiedCancelled) {
        const srErr = srCancel.error || 'Shiprocket cancellation retry failed.';
        timeline.push({
          step: 'retry_failed',
          label: mode === 'retry' ? 'Shiprocket Retry Failed' : 'Shiprocket Cancellation Failed',
          status: 'failed',
          timestamp: nowIso,
          detail: srErr,
        });

        const { data: failedUpdated } = await safeUpdateCancellationRequest(serviceClient, reqRow.id, reqRow, {
          status: 'failed',
          admin_notes: sanitizeText(adminNotes, 400) || reqRow.admin_notes,
          shiprocket_cancel_status: 'failed',
          shiprocket_error: srErr,
          verified_shipment_status: verifyCheck.verifiedStatus,
          timeline,
        });

        await writeAuditEntry(serviceClient, {
          orderId: order.id,
          returnRequestId: reqRow.id,
          actorId: adminId,
          actorRole: 'admin',
          eventType: 'shiprocket_retry_failed',
          previousOrderStatus: prevOrderStatus,
          nextOrderStatus: prevOrderStatus,
          shipmentStatus: verifyCheck.verifiedStatus,
          shiprocketResponse: srCancel.rawResponse,
          message: `Admin ${mode} Shiprocket failure: ${srErr}`,
        });

        return {
          ok: false as const,
          status: 502,
          error: srErr,
          request: failedUpdated,
          order,
        };
      }

      shiprocketStatusResult = srCancel.shiprocketStatus || 'CANCELLED';
      timeline.push({
        step: mode === 'retry' ? 'shiprocket_retry_ok' : 'shiprocket_cancelled',
        label: srCancel.simulated
          ? 'Courier Cancellation Verified (Safe Test Mode)'
          : 'Courier Cancellation Confirmed',
        status: 'done',
        timestamp: nowIso,
        detail: shiprocketStatusResult,
      });

      await cancelLocalShipmentAndPickup(
        serviceClient,
        order,
        activeShipment,
        `Admin ${mode} cancelled shipment (${reqRow.reason})`
      );
    }

    if (order.status !== 'cancelled') {
      await markOrderCancelledSafely(serviceClient, {
        orderId: order.id,
        reason: reqRow.reason,
        actorId: adminId,
        nowIso,
      });
    }

    const stockRes = await restoreOrderInventoryOnce(
      serviceClient,
      order,
      adminId,
      `Admin ${mode} cancellation ${reqRow.request_number}`
    );

    if (stockRes.restored) {
      timeline.push({
        step: 'stock_restored',
        label: 'Inventory Restored',
        status: 'done',
        timestamp: nowIso,
        detail: `Restored ${stockRes.totalUnits} unit(s).`,
      });
    }

    try {
      await recordInvoiceCancellationOrCreditNote({
        orderId: order.id,
        reason: `Admin approved cancellation: ${reqRow.reason}`,
        issueCreditNote: order.payment_status === 'paid',
      });
    } catch {
      // Non-fatal
    }

    const refundOutcome = await handleCancellationRefund(serviceClient, {
      order,
      returnRequestId: reqRow.id,
      actorId: adminId,
      reason: reqRow.reason,
      simulateRefundTest,
    });

    if (refundOutcome.refundStatus === 'completed' || refundOutcome.refundStatus === 'processing') {
      timeline.push({
        step: 'refund',
        label: refundOutcome.refundStatus === 'completed' ? 'Refund Processed' : 'Refund Initiated',
        status: 'done',
        timestamp: nowIso,
        detail: `Ref: ${refundOutcome.refundRecord?.provider_refund_id || 'Initiated'}`,
      });
    }

    timeline.push({
      step: 'completed',
      label: mode === 'retry' ? 'Retry Succeeded · Order Cancelled' : 'Approved by Admin',
      status: 'done',
      timestamp: nowIso,
      detail: sanitizeText(adminNotes, 200) || undefined,
    });

    const finalReqStatus: ReturnRequestStatus =
      refundOutcome.refundStatus === 'processing' || refundOutcome.refundStatus === 'failed'
        ? 'approved'
        : 'completed';

    const { data: updatedReq } = await safeUpdateCancellationRequest(serviceClient, reqRow.id, reqRow, {
      status: finalReqStatus,
      admin_notes: sanitizeText(adminNotes, 400) || reqRow.admin_notes,
      approved_refund_amount: eligibility.refundPreview.amount,
      shiprocket_cancel_status: shiprocketStatusResult,
      shiprocket_error: null,
      cancelled_at: nowIso,
      refund_status: refundOutcome.refundStatus,
      timeline,
    });

    await writeAuditEntry(serviceClient, {
      orderId: order.id,
      returnRequestId: reqRow.id,
      actorId: adminId,
      actorRole: 'admin',
      eventType: mode === 'retry' ? 'admin_retry_succeeded' : 'admin_approved',
      previousOrderStatus: prevOrderStatus,
      nextOrderStatus: 'cancelled',
      shipmentStatus: activeShipment ? 'cancelled' : prevOrderStatus,
      shiprocketResponse: shiprocketRawResponse,
      stockRestoredQty: stockRes.totalUnits,
      refundId: refundOutcome.refundRecord?.id ?? null,
      message: `Admin ${mode} confirmed cancellation for ${order.order_number}. Stock restored: ${stockRes.totalUnits}. Refund: ${refundOutcome.refundStatus}.`,
    });

    await notifyOrderCancellationOutcome(serviceClient, {
      userId: order.user_id,
      orderId: order.id,
      orderNumber: order.order_number,
      title: `Cancellation Confirmed · ${order.order_number}`,
      message:
        refundOutcome.refundStatus === 'completed' || refundOutcome.refundStatus === 'processing'
          ? `Your cancellation request (${reqRow.request_number}) has been confirmed. Refund of ₹${Number(order.total_amount).toLocaleString('en-IN')} is ${
              refundOutcome.refundStatus === 'completed' ? 'completed' : 'initiated'
            }.`
          : `Your cancellation request (${reqRow.request_number}) for order ${order.order_number} has been approved and cancelled.`,
    });

    const refreshedOrder = await fetchFullOrderForCancellation(serviceClient, order.id, {
      customerView: false,
      includeAuditLogs: true,
    });

    return {
      ok: true as const,
      status: 200,
      request: updatedReq,
      order: refreshedOrder,
      refundRecord: refundOutcome.refundRecord,
      stockRestoredQty: stockRes.totalUnits,
    };
  } finally {
    IN_FLIGHT_CANCEL_LOCKS.delete(order.id);
  }
}

export async function adminRejectCancellationRequest(params: {
  serviceClient: ServiceClient;
  adminId: string;
  requestId: string;
  rejectionReason: string;
  adminNotes?: string;
}) {
  const { serviceClient, adminId, requestId, rejectionReason, adminNotes } = params;
  if (!UUID_RE.test(requestId)) return { ok: false as const, status: 400, error: 'Invalid request ID.' };

  const cleanRejection = sanitizeText(rejectionReason, 300);
  if (cleanRejection.length < 3) {
    return { ok: false as const, status: 400, error: 'Please provide a rejection reason for the customer.' };
  }

  const { data: rawReq } = await serviceClient
    .from('return_requests')
    .select('*')
    .eq('id', requestId)
    .maybeSingle();

  if (!rawReq) return { ok: false as const, status: 404, error: 'Cancellation request not found.' };
  const reqRow = hydrateCancellationRequestRow(rawReq);
  if (reqRow.type !== 'cancellation') {
    return { ok: false as const, status: 400, error: 'Not a cancellation request.' };
  }

  const nowIso = new Date().toISOString();
  const timeline: CancellationTimelineEntry[] = [
    ...(Array.isArray(reqRow.timeline) ? reqRow.timeline : []),
    {
      step: 'rejected',
      label: 'Cancellation Rejected by Store',
      status: 'blocked',
      timestamp: nowIso,
      detail: cleanRejection,
    },
  ];

  const { data: updatedReq, error } = await safeUpdateCancellationRequest(serviceClient, reqRow.id, reqRow, {
    status: 'rejected',
    rejection_reason: cleanRejection,
    admin_notes: sanitizeText(adminNotes, 400) || reqRow.admin_notes,
    timeline,
  });

  if (error) return { ok: false as const, status: 500, error: error.message };

  await writeAuditEntry(serviceClient, {
    orderId: reqRow.order_id,
    returnRequestId: reqRow.id,
    actorId: adminId,
    actorRole: 'admin',
    eventType: 'admin_rejected',
    message: `Cancellation request ${reqRow.request_number} rejected: ${cleanRejection}`,
  });

  const { data: orderRow } = await serviceClient
    .from('orders')
    .select('id, order_number, user_id')
    .eq('id', reqRow.order_id)
    .maybeSingle();

  await notifyOrderCancellationOutcome(serviceClient, {
    userId: reqRow.user_id,
    orderId: reqRow.order_id,
    orderNumber: orderRow?.order_number || reqRow.order_id,
    title: `Cancellation Declined · ${orderRow?.order_number || reqRow.request_number}`,
    message: `Your cancellation request (${reqRow.request_number}) could not be approved. Reason: ${cleanRejection}`,
  });

  return { ok: true as const, status: 200, request: updatedReq };
}

export async function getAdminCancellationsPayload(serviceClient: ServiceClient) {
  const [{ data: reqRows }, { data: cancelledOrderRows }, { data: refundRows }] = await Promise.all([
    serviceClient
      .from('return_requests')
      .select(
        '*, orders (*, order_items (*), payments (*), shipments (*), pickup_requests (*)), profiles:user_id (id, full_name, email, phone)'
      )
      .eq('type', 'cancellation')
      .order('created_at', { ascending: false })
      .limit(120),
    serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*)')
      .eq('status', 'cancelled')
      .order('updated_at', { ascending: false })
      .limit(120),
    serviceClient
      .from('refund_records')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(150),
  ]);

  let auditLogs: CancellationAuditLogRecord[] = [];
  const { data: directAudit, error: auditErr } = await serviceClient
    .from('cancellation_audit_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(80);

  if (!auditErr && Array.isArray(directAudit)) {
    auditLogs = directAudit as CancellationAuditLogRecord[];
  } else {
    const { data: fallbackAudit } = await serviceClient
      .from('admin_activity_logs')
      .select('*')
      .eq('entity_type', 'cancellation_audit')
      .order('created_at', { ascending: false })
      .limit(80);

    auditLogs = (fallbackAudit ?? []).map((row: any) => ({
      id: row.id,
      order_id: row.entity_id,
      return_request_id: row.details?.return_request_id ?? null,
      actor_id: row.admin_id,
      actor_role: row.details?.actor_role || 'system',
      event_type: String(row.action || '').replace(/^cancellation:/, ''),
      previous_order_status: row.details?.previous_order_status ?? null,
      next_order_status: row.details?.next_order_status ?? null,
      shipment_status: row.details?.shipment_status ?? null,
      shiprocket_response: null,
      stock_restored_qty: Number(row.details?.stock_restored_qty ?? 0),
      refund_id: row.details?.refund_id ?? null,
      message: row.details?.message || row.action,
      created_at: row.created_at,
    }));
  }

  const refundsByOrder = new Map<string, any[]>();
  for (const rf of refundRows ?? []) {
    const arr = refundsByOrder.get(rf.order_id) || [];
    arr.push(rf);
    refundsByOrder.set(rf.order_id, arr);
  }

  const hydratedRequests = (reqRows ?? []).map((raw: any) => {
    const r = hydrateCancellationRequestRow(raw);
    const order = r.orders ? sanitizeOrderForClient(r.orders) : null;
    const orderRefunds = r.order_id ? refundsByOrder.get(r.order_id) ?? [] : [];
    return {
      ...r,
      order: order
        ? {
            ...order,
            refund_records: orderRefunds,
          }
        : null,
      user_name: r.profiles?.full_name || order?.address_snapshot?.full_name || 'Customer',
      user_email: r.profiles?.email || null,
      user_phone: r.profiles?.phone || order?.address_snapshot?.phone || null,
      refund_record: orderRefunds[0] || null,
    };
  });

  const hydratedCancelledOrders = await attachCancellationMetaToOrders(
    serviceClient,
    (cancelledOrderRows ?? []).map((o: any) => sanitizeOrderForClient(o)),
    { includeAuditLogs: true }
  );

  const userIds = Array.from(new Set(hydratedCancelledOrders.map((o: any) => o.user_id).filter(Boolean)));
  const profileMap = new Map<string, any>();
  if (userIds.length > 0) {
    const { data: profs } = await serviceClient
      .from('profiles')
      .select('id, full_name, email, phone')
      .in('id', userIds);
    for (const p of profs ?? []) profileMap.set(p.id, p);
  }

  const enrichedCancelledOrders = hydratedCancelledOrders.map((o: any) => ({
    ...o,
    customer_profile: profileMap.get(o.user_id) || null,
  }));

  const pendingChecks = hydratedRequests.filter(
    (r: any) => r.status === 'requested' || r.status === 'pending_verification'
  );
  const failedAttempts = hydratedRequests.filter(
    (r: any) => r.status === 'failed' || r.refund_record?.status === 'failed'
  );

  return {
    requests: hydratedRequests,
    cancelledOrders: enrichedCancelledOrders,
    pendingChecks,
    failedAttempts,
    auditLogs,
    stats: {
      totalRequests: hydratedRequests.length,
      pendingChecks: pendingChecks.length,
      failedAttempts: failedAttempts.length,
      cancelledOrders: enrichedCancelledOrders.length,
    },
  };
}
