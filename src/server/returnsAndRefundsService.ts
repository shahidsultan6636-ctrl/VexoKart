import { createServiceSupabaseClient, createUserSupabaseClient } from './supabaseClient.js';
import { sanitizeText } from './security.js';
import { createRazorpayRefundApi } from './razorpayService.js';
import { recordInvoiceCancellationOrCreditNote } from './gstInvoiceService.js';
import {
  adminApproveOrRetryCancellationRequest,
  adminRejectCancellationRequest,
} from './cancellationService.js';
import type {
  OrderRecord,
  RefundRecord,
  ReturnItemRecord,
  ReturnPolicyConfig,
  ReturnRequestRecord,
  ReturnRequestStatus,
  ReturnRequestType,
} from '../types/vexokart.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getReturnPolicy(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>
): Promise<ReturnPolicyConfig> {
  const { data: settings } = await serviceClient
    .from('store_settings')
    .select('return_window_days, cancellation_window_hours, replacement_enabled, return_eligible_categories')
    .limit(1)
    .maybeSingle();

  return {
    return_window_days: Number(settings?.return_window_days ?? 7),
    cancellation_window_hours: Number(settings?.cancellation_window_hours ?? 24),
    replacement_enabled: settings?.replacement_enabled !== false,
    return_eligible_categories: Array.isArray(settings?.return_eligible_categories)
      ? settings.return_eligible_categories
      : [],
  };
}

export async function updateReturnPolicy(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>,
  config: Partial<ReturnPolicyConfig>
): Promise<ReturnPolicyConfig> {
  const { data: current } = await serviceClient
    .from('store_settings')
    .select('id')
    .limit(1)
    .maybeSingle();

  if (!current) throw new Error('Store settings record missing.');

  const updates: Record<string, unknown> = {};
  if (config.return_window_days !== undefined) {
    const d = Math.max(0, Math.min(90, Math.round(Number(config.return_window_days))));
    updates.return_window_days = d;
  }
  if (config.cancellation_window_hours !== undefined) {
    const h = Math.max(0, Math.min(168, Math.round(Number(config.cancellation_window_hours))));
    updates.cancellation_window_hours = h;
  }
  if (config.replacement_enabled !== undefined) {
    updates.replacement_enabled = Boolean(config.replacement_enabled);
  }
  if (Array.isArray(config.return_eligible_categories)) {
    updates.return_eligible_categories = config.return_eligible_categories.map((c) => String(c).trim());
  }

  await serviceClient.from('store_settings').update(updates).eq('id', current.id);
  return getReturnPolicy(serviceClient);
}

// ─────────────────────────────────────────────────────────────────────────────
// CUSTOMER ACTIONS
// ─────────────────────────────────────────────────────────────────────────────

export async function createCustomerCancellationRequest(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  userId: string;
  orderId: string;
  reason: string;
  notes?: string;
}): Promise<{ ok: true; request: ReturnRequestRecord; order: any } | { ok: false; status: number; error: string }> {
  const { serviceClient, userId, orderId, reason, notes } = params;

  if (!UUID_RE.test(orderId)) {
    return { ok: false, status: 400, error: 'Invalid order ID format.' };
  }
  const cleanReason = sanitizeText(reason, 120);
  if (cleanReason.length < 3) {
    return { ok: false, status: 400, error: 'Please provide a valid cancellation reason (at least 3 characters).' };
  }

  const { data: order, error: ordErr } = await serviceClient
    .from('orders')
    .select('*, order_items (*), payments (*), shipments (*)')
    .eq('id', orderId)
    .eq('user_id', userId)
    .maybeSingle();

  if (ordErr || !order) {
    return { ok: false, status: 404, error: 'Order not found.' };
  }

  // Prevent cancellation if already dispatched or terminal
  const nonCancellableStatuses = [
    'shipped',
    'in_transit',
    'out_for_delivery',
    'delivered',
    'cancelled',
    'rto',
    'returned',
  ];
  if (nonCancellableStatuses.includes(order.status)) {
    return {
      ok: false,
      status: 400,
      error: `Order ${order.order_number} is in "${order.status.replace(/_/g, ' ')}" stage and can no longer be cancelled.`,
    };
  }

  // Check if active cancellation request already exists
  const { data: existingReq } = await serviceClient
    .from('return_requests')
    .select('id, request_number, status')
    .eq('order_id', orderId)
    .eq('type', 'cancellation')
    .not('status', 'in', '("rejected","cancelled")')
    .maybeSingle();

  if (existingReq) {
    return {
      ok: false,
      status: 409,
      error: `A cancellation request (${existingReq.request_number}) is already ${existingReq.status.replace(/_/g, ' ')} for this order.`,
    };
  }

  const requestNumber = `CAN-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

  // Policy check: if order is brand new ('new') and unpaid or COD, approve immediately!
  const isInstantApprove =
    order.status === 'new' && (order.payment_method === 'cod' || order.payment_status !== 'paid');

  const initialStatus: ReturnRequestStatus = isInstantApprove ? 'approved' : 'requested';

  const { data: newReq, error: reqErr } = await serviceClient
    .from('return_requests')
    .insert({
      request_number: requestNumber,
      order_id: order.id,
      user_id: userId,
      type: 'cancellation',
      status: initialStatus,
      reason: cleanReason,
      customer_notes: sanitizeText(notes, 400) || null,
      resolution_type: 'cancellation',
      requested_refund_amount: order.payment_status === 'paid' ? Number(order.total_amount) : 0,
      approved_refund_amount: isInstantApprove ? 0 : 0,
    })
    .select('*')
    .single();

  if (reqErr || !newReq) {
    return { ok: false, status: 500, error: reqErr?.message || 'Failed to create cancellation request.' };
  }

  if (isInstantApprove) {
    await serviceClient.from('orders').update({ status: 'cancelled' }).eq('id', order.id);

    // Restore stock if needed
    await safelyRestoreOrderStock(serviceClient, order, userId, `Instant Cancellation ${requestNumber}`);

    // Update invoice if one exists
    try {
      await recordInvoiceCancellationOrCreditNote({
        orderId: order.id,
        reason: `Instant cancellation: ${cleanReason}`,
        issueCreditNote: false,
      });
    } catch {
      // non-fatal
    }
  }

  await serviceClient.from('notifications').insert({
    user_id: userId,
    order_id: order.id,
    channel: 'in_app',
    title: isInstantApprove ? `Order Cancelled · ${order.order_number}` : `Cancellation Requested · ${order.order_number}`,
    message: isInstantApprove
      ? `Your order ${order.order_number} has been cancelled successfully.`
      : `Your cancellation request (${requestNumber}) has been submitted for store review.`,
    status: 'sent',
    sent_at: new Date().toISOString(),
  });

  const { data: refreshedOrder } = await serviceClient
    .from('orders')
    .select('*, order_items (*), payments (*), shipments (*)')
    .eq('id', order.id)
    .single();

  return { ok: true, request: newReq, order: refreshedOrder };
}

export async function createCustomerReturnRequest(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  userId: string;
  orderId: string;
  type: 'return' | 'replacement';
  reason: string;
  customerNotes?: string;
  images?: string[];
  items: Array<{ orderItemId: string; quantity: number; reason?: string }>;
}): Promise<{ ok: true; request: ReturnRequestRecord } | { ok: false; status: number; error: string }> {
  const { serviceClient, userId, orderId, type, reason, customerNotes, images, items } = params;

  if (!UUID_RE.test(orderId)) return { ok: false, status: 400, error: 'Invalid order ID.' };
  if (!['return', 'replacement'].includes(type)) {
    return { ok: false, status: 400, error: 'Request type must be return or replacement.' };
  }
  const cleanReason = sanitizeText(reason, 120);
  if (cleanReason.length < 3) {
    return { ok: false, status: 400, error: 'Please select or provide a valid reason.' };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, status: 400, error: 'Select at least one item to return/replace.' };
  }

  const policy = await getReturnPolicy(serviceClient);
  if (type === 'replacement' && !policy.replacement_enabled) {
    return { ok: false, status: 400, error: 'Product replacements are currently disabled by store policy.' };
  }

  const { data: order, error: ordErr } = await serviceClient
    .from('orders')
    .select('*, order_items (*)')
    .eq('id', orderId)
    .eq('user_id', userId)
    .maybeSingle();

  if (ordErr || !order) return { ok: false, status: 404, error: 'Order not found.' };

  if (order.status !== 'delivered') {
    return {
      ok: false,
      status: 400,
      error: `Returns and replacements can only be requested on delivered orders. Current order status: "${order.status}".`,
    };
  }

  // Check return window
  const deliveredDate = new Date(order.updated_at || order.created_at);
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - deliveredDate.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays > policy.return_window_days) {
    return {
      ok: false,
      status: 400,
      error: `The return/replacement window of ${policy.return_window_days} days for this order has expired (${diffDays} days since delivery).`,
    };
  }

  // Check existing active return/replacement for this order
  const { data: existingReq } = await serviceClient
    .from('return_requests')
    .select('id, request_number, status, type')
    .eq('order_id', orderId)
    .eq('type', type)
    .not('status', 'in', '("rejected","cancelled")')
    .maybeSingle();

  if (existingReq) {
    return {
      ok: false,
      status: 409,
      error: `An active ${existingReq.type} request (${existingReq.request_number}) is already ${existingReq.status.replace(/_/g, ' ')} for this order.`,
    };
  }

  // Validate items
  const validOrderItems = new Map<string, any>((order.order_items ?? []).map((i: any) => [i.id, i]));
  const returnItemsToInsert: Array<{
    order_item_id: string;
    product_id: string;
    variant_id: string | null;
    product_name: string;
    sku: string;
    quantity: number;
    unit_price: number;
    refund_amount: number;
    reason: string | null;
  }> = [];

  let totalRequestedRefund = 0;

  for (const itemInput of items) {
    const oi = validOrderItems.get(itemInput.orderItemId);
    if (!oi) {
      return { ok: false, status: 400, error: `Invalid item selected (ID ${itemInput.orderItemId}).` };
    }
    const qty = Math.max(1, Math.min(Number(oi.quantity), Math.round(Number(itemInput.quantity || 1))));
    const itemRefund = Number(oi.unit_price) * qty;
    totalRequestedRefund += itemRefund;

    returnItemsToInsert.push({
      order_item_id: oi.id,
      product_id: oi.product_id,
      variant_id: oi.variant_id ?? null,
      product_name: oi.product_name,
      sku: oi.sku,
      quantity: qty,
      unit_price: Number(oi.unit_price),
      refund_amount: itemRefund,
      reason: sanitizeText(itemInput.reason || cleanReason, 120),
    });
  }

  const prefix = type === 'replacement' ? 'REP' : 'RET';
  const requestNumber = `${prefix}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

  const safeImages = Array.isArray(images)
    ? images.map((img) => sanitizeText(img, 400)).filter((u) => u.startsWith('http://') || u.startsWith('https://'))
    : [];

  const { data: newReq, error: reqErr } = await serviceClient
    .from('return_requests')
    .insert({
      request_number: requestNumber,
      order_id: order.id,
      user_id: userId,
      type,
      status: 'requested',
      reason: cleanReason,
      customer_notes: sanitizeText(customerNotes, 400) || null,
      images: safeImages,
      resolution_type: type === 'replacement' ? 'replacement' : 'refund',
      requested_refund_amount: totalRequestedRefund,
      approved_refund_amount: 0,
    })
    .select('*')
    .single();

  if (reqErr || !newReq) {
    return { ok: false, status: 500, error: reqErr?.message || 'Failed to submit return request.' };
  }

  // Insert items
  const itemsWithParent = returnItemsToInsert.map((item) => ({
    ...item,
    return_request_id: newReq.id,
  }));
  const { data: savedItems, error: itemsErr } = await serviceClient
    .from('return_items')
    .insert(itemsWithParent)
    .select('*');

  if (itemsErr) {
    await serviceClient.from('return_requests').delete().eq('id', newReq.id);
    return { ok: false, status: 500, error: itemsErr.message || 'Failed to record return items.' };
  }

  await serviceClient.from('notifications').insert({
    user_id: userId,
    order_id: order.id,
    channel: 'in_app',
    title: `${type === 'replacement' ? 'Replacement' : 'Return'} Requested · ${order.order_number}`,
    message: `Your ${type} request (${requestNumber}) for ${items.length} item(s) has been received and is under review.`,
    status: 'sent',
    sent_at: new Date().toISOString(),
  });

  return {
    ok: true,
    request: {
      ...newReq,
      return_items: savedItems,
      order,
    },
  };
}

export async function cancelCustomerReturnRequest(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  userId: string;
  requestId: string;
}): Promise<{ ok: true; message: string } | { ok: false; status: number; error: string }> {
  const { serviceClient, userId, requestId } = params;

  if (!UUID_RE.test(requestId)) return { ok: false, status: 400, error: 'Invalid request ID.' };

  const { data: reqRow, error: reqErr } = await serviceClient
    .from('return_requests')
    .select('id, request_number, status, order_id')
    .eq('id', requestId)
    .eq('user_id', userId)
    .maybeSingle();

  if (reqErr || !reqRow) return { ok: false, status: 404, error: 'Request not found.' };

  if (reqRow.status !== 'requested') {
    return {
      ok: false,
      status: 400,
      error: `Only pending requests can be cancelled. Current request status: "${reqRow.status.replace(/_/g, ' ')}".`,
    };
  }

  await serviceClient.from('return_requests').update({ status: 'cancelled' }).eq('id', reqRow.id);

  return { ok: true, message: `Request ${reqRow.request_number} has been cancelled.` };
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN ACTIONS
// ─────────────────────────────────────────────────────────────────────────────

export async function adminUpdateReturnRequestStatus(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  adminId: string;
  requestId: string;
  status: ReturnRequestStatus;
  rejectionReason?: string;
  adminNotes?: string;
  inspectionNotes?: string;
  pickupDetails?: Record<string, unknown>;
  restockItemIds?: string[];
}): Promise<{ ok: true; request: ReturnRequestRecord; order?: any } | { ok: false; status: number; error: string }> {
  const {
    serviceClient,
    adminId,
    requestId,
    status: newStatus,
    rejectionReason,
    adminNotes,
    inspectionNotes,
    pickupDetails,
    restockItemIds,
  } = params;

  if (!UUID_RE.test(requestId)) return { ok: false, status: 400, error: 'Invalid request ID.' };

  const { data: request, error: reqErr } = await serviceClient
    .from('return_requests')
    .select('*, return_items (*), orders (*, order_items (*), payments (*))')
    .eq('id', requestId)
    .maybeSingle();

  if (reqErr || !request) return { ok: false, status: 404, error: 'Return request not found.' };

  const order = request.orders;
  const updates: Record<string, unknown> = { status: newStatus };

  if (adminNotes !== undefined) updates.admin_notes = sanitizeText(adminNotes, 500) || null;
  if (inspectionNotes !== undefined) updates.inspection_notes = sanitizeText(inspectionNotes, 500) || null;
  if (rejectionReason !== undefined) updates.rejection_reason = sanitizeText(rejectionReason, 300) || null;
  if (pickupDetails && typeof pickupDetails === 'object') {
    updates.pickup_details = { ...(request.pickup_details ?? {}), ...pickupDetails };
  }

  // APPROVING OR REJECTING CANCELLATION VIA PHASE 11 SMART ENGINE
  if (request.type === 'cancellation' && newStatus === 'approved') {
    const res = await adminApproveOrRetryCancellationRequest({
      serviceClient,
      adminId,
      requestId,
      adminNotes,
      mode: 'approve',
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };
    return { ok: true, request: res.request, order: res.order };
  }

  if (request.type === 'cancellation' && newStatus === 'rejected') {
    const res = await adminRejectCancellationRequest({
      serviceClient,
      adminId,
      requestId,
      rejectionReason: rejectionReason || 'Rejected by store administrator',
      adminNotes,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };
    return { ok: true, request: res.request, order };
  }

  // RESTOCKING ON 'RECEIVED' or 'COMPLETED'
  if ((newStatus === 'received' || newStatus === 'completed') && Array.isArray(request.return_items)) {
    const itemsToRestock = Array.isArray(restockItemIds) && restockItemIds.length > 0
      ? request.return_items.filter((item: any) => restockItemIds.includes(item.id))
      : request.return_items.filter((item: any) => !item.restocked);

    for (const rItem of itemsToRestock) {
      if (!rItem.restocked) {
        const { data: inv } = await serviceClient
          .from('inventory')
          .select('id, stock_quantity')
          .eq('product_id', rItem.product_id)
          .is('variant_id', rItem.variant_id ?? null)
          .maybeSingle();

        if (inv) {
          const newQty = inv.stock_quantity + Number(rItem.quantity);
          await serviceClient
            .from('inventory')
            .update({
              stock_quantity: newQty,
              last_adjusted_by: adminId,
              last_adjustment_reason: `Restocked Return ${request.request_number} (+${rItem.quantity})`,
            })
            .eq('id', inv.id);

          await serviceClient
            .from('products')
            .update({ status: 'published' })
            .eq('id', rItem.product_id)
            .eq('status', 'out_of_stock');
        }

        await serviceClient
          .from('return_items')
          .update({ restocked: true, restocked_at: new Date().toISOString() })
          .eq('id', rItem.id);
      }
    }
  }

  const { data: updatedReq, error: updErr } = await serviceClient
    .from('return_requests')
    .update(updates)
    .eq('id', request.id)
    .select('*, return_items (*)')
    .single();

  if (updErr || !updatedReq) {
    return { ok: false, status: 500, error: updErr?.message || 'Failed to update request.' };
  }

  // Notify customer
  const statusDisplay = newStatus.replace(/_/g, ' ');
  await serviceClient.from('notifications').insert({
    user_id: request.user_id,
    order_id: request.order_id,
    channel: 'in_app',
    title: `Update on Request ${request.request_number}`,
    message: `Your ${request.type} request has been marked as "${statusDisplay}".${
      rejectionReason ? ` Reason: ${rejectionReason}` : ''
    }`,
    status: 'sent',
    sent_at: new Date().toISOString(),
  });

  // Log admin activity
  await serviceClient.from('admin_activity_logs').insert({
    admin_id: adminId,
    action: `return_request:${newStatus}`,
    entity_type: 'return_request',
    entity_id: request.id,
    details: {
      request_number: request.request_number,
      order_id: request.order_id,
      new_status: newStatus,
      rejection_reason: rejectionReason ?? null,
    },
  });

  return { ok: true, request: updatedReq, order };
}

export async function adminCreateReplacementOrder(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  adminId: string;
  requestId: string;
}): Promise<{ ok: true; replacementOrder: any } | { ok: false; status: number; error: string }> {
  const { serviceClient, adminId, requestId } = params;

  if (!UUID_RE.test(requestId)) return { ok: false, status: 400, error: 'Invalid request ID.' };

  const { data: reqRow, error: reqErr } = await serviceClient
    .from('return_requests')
    .select('*, return_items (*), orders (*, order_items (*))')
    .eq('id', requestId)
    .maybeSingle();

  if (reqErr || !reqRow) return { ok: false, status: 404, error: 'Request not found.' };
  if (reqRow.type !== 'replacement') {
    return { ok: false, status: 400, error: 'This request is not a replacement request.' };
  }
  if (reqRow.replacement_order_id) {
    return {
      ok: false,
      status: 409,
      error: `A replacement order has already been created for this request (Order #${reqRow.replacement_order_id}).`,
    };
  }

  const originalOrder = reqRow.orders;
  if (!originalOrder) return { ok: false, status: 404, error: 'Original order record not found.' };

  const replacementOrderNumber = `REP-${originalOrder.order_number}-${Math.floor(100 + Math.random() * 900)}`;

  // Deduct stock for replacement items
  for (const item of reqRow.return_items ?? []) {
    const { data: inv } = await serviceClient
      .from('inventory')
      .select('id, stock_quantity')
      .eq('product_id', item.product_id)
      .is('variant_id', item.variant_id ?? null)
      .maybeSingle();

    if (!inv || inv.stock_quantity < item.quantity) {
      return {
        ok: false,
        status: 400,
        error: `Insufficient stock to dispatch replacement for "${item.product_name}". Only ${inv?.stock_quantity ?? 0} available.`,
      };
    }
  }

  // Create zero-cost replacement order
  const { data: newOrder, error: ordErr } = await serviceClient
    .from('orders')
    .insert({
      order_number: replacementOrderNumber,
      user_id: originalOrder.user_id,
      address_snapshot: originalOrder.address_snapshot,
      status: 'confirmed',
      payment_method: 'cod',
      payment_status: 'paid',
      subtotal: 0,
      discount_amount: 0,
      delivery_fee: 0,
      tax_amount: 0,
      total_amount: 0,
      notes: `Replacement for original order ${originalOrder.order_number} (Req ${reqRow.request_number})`,
    })
    .select('*')
    .single();

  if (ordErr || !newOrder) {
    return { ok: false, status: 500, error: ordErr?.message || 'Failed to create replacement order.' };
  }

  // Insert replacement order items
  const newOrderItems = (reqRow.return_items ?? []).map((item: any) => ({
    order_id: newOrder.id,
    product_id: item.product_id,
    variant_id: item.variant_id,
    sku: item.sku,
    product_name: `[Replacement] ${item.product_name}`,
    quantity: item.quantity,
    unit_mrp: item.unit_price,
    unit_price: 0,
    gst_rate: 0,
    tax_amount: 0,
    line_total: 0,
  }));

  await serviceClient.from('order_items').insert(newOrderItems);

  // Deduct inventory
  for (const item of reqRow.return_items ?? []) {
    const { data: inv } = await serviceClient
      .from('inventory')
      .select('id, stock_quantity')
      .eq('product_id', item.product_id)
      .is('variant_id', item.variant_id ?? null)
      .maybeSingle();

    if (inv) {
      const nextStock = Math.max(0, inv.stock_quantity - Number(item.quantity));
      await serviceClient
        .from('inventory')
        .update({
          stock_quantity: nextStock,
          last_adjusted_by: adminId,
          last_adjustment_reason: `Dispatched Replacement ${replacementOrderNumber} (-${item.quantity})`,
        })
        .eq('id', inv.id);

      if (nextStock === 0) {
        await serviceClient.from('products').update({ status: 'out_of_stock' }).eq('id', item.product_id);
      }
    }
  }

  // Link replacement order to request
  await serviceClient
    .from('return_requests')
    .update({ replacement_order_id: newOrder.id, status: 'completed' })
    .eq('id', reqRow.id);

  // Notify customer
  await serviceClient.from('notifications').insert({
    user_id: originalOrder.user_id,
    order_id: newOrder.id,
    channel: 'in_app',
    title: `Replacement Dispatched · ${replacementOrderNumber}`,
    message: `Your replacement order ${replacementOrderNumber} has been created and confirmed for delivery.`,
    status: 'sent',
    sent_at: new Date().toISOString(),
  });

  return { ok: true, replacementOrder: newOrder };
}

// ─────────────────────────────────────────────────────────────────────────────
// REFUND ACTIONS (Razorpay & COD)
// ─────────────────────────────────────────────────────────────────────────────

export async function processOrderRefund(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  adminId: string;
  orderId: string;
  returnRequestId?: string | null;
  amountRupees: number;
  refundGateway: 'razorpay' | 'cod_manual';
  providerReference?: string;
  notes?: string;
}): Promise<{ ok: true; refundRecord: RefundRecord; order: any } | { ok: false; status: number; error: string }> {
  const {
    serviceClient,
    adminId,
    orderId,
    returnRequestId,
    amountRupees,
    refundGateway,
    providerReference,
    notes,
  } = params;

  if (!UUID_RE.test(orderId)) return { ok: false, status: 400, error: 'Invalid order ID.' };

  const parsedAmount = Math.round(Number(amountRupees) * 100) / 100;
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return { ok: false, status: 400, error: 'Enter a valid refund amount greater than ₹0.' };
  }

  const { data: order, error: ordErr } = await serviceClient
    .from('orders')
    .select('*, order_items (*), payments (*)')
    .eq('id', orderId)
    .maybeSingle();

  if (ordErr || !order) return { ok: false, status: 404, error: 'Order not found.' };

  // Calculate remaining balance from existing completed refunds
  const { data: priorRefunds } = await serviceClient
    .from('refund_records')
    .select('amount')
    .eq('order_id', orderId)
    .eq('status', 'completed');

  const previouslyRefunded = (priorRefunds ?? []).reduce((acc: number, r: any) => acc + Number(r.amount || 0), 0);
  const remainingRefundable = Math.max(0, Number(order.total_amount) - previouslyRefunded);

  if (parsedAmount > remainingRefundable + 0.05) {
    return {
      ok: false,
      status: 400,
      error: `Refund amount ₹${parsedAmount} exceeds remaining refundable balance (₹${remainingRefundable.toFixed(
        2
      )} remaining of ₹${Number(order.total_amount).toFixed(2)}).`,
    };
  }

  let finalRefundId = '';
  let paymentRow: any = null;
  let rawGatewayPayload: Record<string, unknown> = {};

  if (refundGateway === 'razorpay') {
    paymentRow = (order.payments ?? []).find(
      (p: any) => p.status === 'captured' && p.provider_payment_id?.startsWith('pay_')
    );

    if (!paymentRow) {
      return {
        ok: false,
        status: 400,
        error: 'No verified captured Razorpay payment found for this order. Check payment status or choose COD Manual Refund.',
      };
    }

    const rzpRes = await createRazorpayRefundApi({
      paymentId: paymentRow.provider_payment_id,
      amountRupees: parsedAmount,
      notes: {
        order_number: order.order_number,
        order_id: order.id,
        reason: sanitizeText(notes || 'Customer Return/Cancellation Refund', 100),
      },
    });

    if (!rzpRes.ok) {
      return {
        ok: false,
        status: rzpRes.status,
        error: `Razorpay Refund Failed: ${rzpRes.error}`,
      };
    }

    finalRefundId = String(rzpRes.data?.id || `rfnd_${Date.now()}`);
    rawGatewayPayload = rzpRes.data;
  } else {
    // COD Manual refund
    const cleanRef = sanitizeText(providerReference, 80);
    if (!cleanRef || cleanRef.length < 3) {
      return {
        ok: false,
        status: 400,
        error: 'Enter a valid transaction / UTR / Cash voucher reference number for manual COD refund.',
      };
    }
    finalRefundId = cleanRef;
    paymentRow = (order.payments ?? [])[0] || null;
    rawGatewayPayload = {
      manual_reference: cleanRef,
      admin_notes: sanitizeText(notes, 400),
      payment_method: 'cod',
    };
  }

  const refundNumber = `RFND-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

  const { data: refundRow, error: refErr } = await serviceClient
    .from('refund_records')
    .insert({
      refund_number: refundNumber,
      order_id: order.id,
      payment_id: paymentRow?.id ?? null,
      return_request_id: returnRequestId ?? null,
      user_id: order.user_id,
      gateway: refundGateway,
      provider_refund_id: finalRefundId,
      amount: parsedAmount,
      currency: 'INR',
      status: 'completed',
      notes: sanitizeText(notes, 400) || null,
      processed_by: adminId,
      processed_at: new Date().toISOString(),
      raw_payload: rawGatewayPayload,
    })
    .select('*')
    .single();

  if (refErr || !refundRow) {
    return { ok: false, status: 500, error: refErr?.message || 'Failed to record refund in database.' };
  }

  // Update payment record
  const newTotalRefunded = previouslyRefunded + parsedAmount;
  const isFullRefund = newTotalRefunded >= Number(order.total_amount) - 0.05;
  const nextPaymentStatus = isFullRefund ? 'refunded' : 'partially_refunded';

  if (paymentRow) {
    await serviceClient
      .from('payments')
      .update({
        refund_status: nextPaymentStatus,
        refund_amount: newTotalRefunded,
        refund_reference: finalRefundId,
        refund_notes: sanitizeText(notes, 400) || null,
      })
      .eq('id', paymentRow.id);
  }

  // Update order status
  await serviceClient
    .from('orders')
    .update({ payment_status: nextPaymentStatus })
    .eq('id', order.id);

  // If return request linked, update it
  if (returnRequestId) {
    await serviceClient
      .from('return_requests')
      .update({ approved_refund_amount: parsedAmount, status: 'completed' })
      .eq('id', returnRequestId);
  }

  // Issue GST Credit Note
  try {
    await recordInvoiceCancellationOrCreditNote({
      orderId: order.id,
      reason: `Refund issued: ₹${parsedAmount} (${refundGateway})`,
      issueCreditNote: true,
    });
  } catch {
    // Non-fatal if GST config pending
  }

  // Customer notification
  await serviceClient.from('notifications').insert({
    user_id: order.user_id,
    order_id: order.id,
    channel: 'in_app',
    title: `Refund Processed · ₹${parsedAmount.toLocaleString('en-IN')}`,
    message: `A refund of ₹${parsedAmount.toLocaleString('en-IN')} for order ${order.order_number} has been processed (${
      refundGateway === 'razorpay' ? 'Razorpay' : 'Bank/Cash'
    } Ref: ${finalRefundId}).`,
    status: 'sent',
    sent_at: new Date().toISOString(),
  });

  const { data: updatedOrder } = await serviceClient
    .from('orders')
    .select('*, order_items (*), payments (*), shipments (*)')
    .eq('id', order.id)
    .single();

  return { ok: true, refundRecord: refundRow, order: updatedOrder };
}

// ─────────────────────────────────────────────────────────────────────────────
// STOCK RESTORATION HELPER
// ─────────────────────────────────────────────────────────────────────────────

async function safelyRestoreOrderStock(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>,
  order: any,
  adjustedByUserId: string,
  reason: string
) {
  for (const item of order.order_items ?? []) {
    const { data: inv } = await serviceClient
      .from('inventory')
      .select('id, stock_quantity')
      .eq('product_id', item.product_id)
      .is('variant_id', item.variant_id ?? null)
      .maybeSingle();

    if (inv) {
      const restored = inv.stock_quantity + Number(item.quantity);
      await serviceClient
        .from('inventory')
        .update({
          stock_quantity: restored,
          last_adjusted_by: adjustedByUserId,
          last_adjustment_reason: `${reason} (+${item.quantity})`,
        })
        .eq('id', inv.id);

      await serviceClient
        .from('products')
        .update({ status: 'published' })
        .eq('id', item.product_id)
        .eq('status', 'out_of_stock');
    }
  }
}

export const adminProcessRefund = processOrderRefund;

