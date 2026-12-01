import { type Response, Router } from 'express';
import { type AdminAuthedRequest, requireAdmin } from './adminRoutes.js';
import {
  isValidIndianPhone,
  isValidIndianPincode,
  sanitizeText,
} from './security.js';
import {
  assignShiprocketAwb,
  checkShiprocketServiceability,
  createShiprocketOrder,
  fetchShiprocketPickupLocations,
  generateShiprocketLabel,
  generateShiprocketManifest,
  isAllowedShiprocketDocumentUrl,
  isShiprocketConfigured,
  mapShiprocketStatus,
  requestShiprocketPickup,
  trackShiprocketAwb,
} from './shiprocketService.js';
import { createServiceSupabaseClient, createUserSupabaseClient } from './supabaseClient.js';

const IN_FLIGHT_SHIPMENT_LOCKS = new Map<string, boolean>();

function computePackageMetrics(orderItems: any[], productRows: any[]) {
  const byId = new Map<string, any>(productRows.map((p) => [p.id, p]));
  let totalWeightGrams = 0;
  let maxLength = 15;
  let maxBreadth = 15;
  let totalHeight = 0;

  for (const item of orderItems) {
    const prod = byId.get(item.product_id);
    const qty = Math.max(1, Number(item.quantity || 1));
    const unitWeight = Math.max(50, Number(prod?.weight_grams ?? 500));
    totalWeightGrams += unitWeight * qty;

    const l = Number(prod?.length_cm ?? 15);
    const b = Number(prod?.breadth_cm ?? 15);
    const h = Number(prod?.height_cm ?? 10);

    if (l > maxLength) maxLength = l;
    if (b > maxBreadth) maxBreadth = b;
    totalHeight += h * Math.min(qty, 3);
  }

  return {
    weightGrams: Math.max(100, Math.round(totalWeightGrams)),
    weightKg: Math.max(0.1, Number((totalWeightGrams / 1000).toFixed(2))),
    lengthCm: Math.max(1, Math.round(maxLength)),
    breadthCm: Math.max(1, Math.round(maxBreadth)),
    heightCm: Math.max(1, Math.round(Math.min(100, totalHeight || 10))),
    productMap: byId,
  };
}

async function getSellerSettings(serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>) {
  const [{ data: settings }, { data: courierAcc }] = await Promise.all([
    serviceClient.from('store_settings').select('*').limit(1).maybeSingle(),
    serviceClient
      .from('courier_accounts')
      .select('*')
      .eq('provider', 'shiprocket')
      .maybeSingle(),
  ]);

  const pickup = (settings?.pickup_address as Record<string, any>) || {};
  const returnAddr = (settings?.return_address as Record<string, any>) || {};

  const pickupLocationName =
    sanitizeText(pickup.pickup_location_name, 80) ||
    sanitizeText(courierAcc?.pickup_location_name, 80) ||
    sanitizeText(process.env.SHIPROCKET_PICKUP_LOCATION, 80) ||
    'Primary';

  return {
    settingsId: settings?.id ?? null,
    storeName: settings?.store_name || 'VexoKart',
    gstin: settings?.gstin || '',
    supportPhone: settings?.support_phone || '',
    supportEmail: settings?.support_email || '',
    pickupLocationName,
    pickupAddress: {
      pickup_location_name: pickupLocationName,
      contact_name: pickup.contact_name || settings?.store_name || 'VexoKart Dispatch',
      phone: pickup.phone || settings?.support_phone || '',
      address_line1: pickup.address_line1 || '',
      address_line2: pickup.address_line2 || '',
      city: pickup.city || '',
      state: pickup.state || '',
      pincode: pickup.pincode || courierAcc?.pickup_pincode || '',
      email: pickup.email || settings?.support_email || '',
    },
    returnAddress: {
      contact_name: returnAddr.contact_name || pickup.contact_name || settings?.store_name || 'VexoKart Returns',
      phone: returnAddr.phone || pickup.phone || settings?.support_phone || '',
      address_line1: returnAddr.address_line1 || pickup.address_line1 || '',
      address_line2: returnAddr.address_line2 || pickup.address_line2 || '',
      city: returnAddr.city || pickup.city || '',
      state: returnAddr.state || pickup.state || '',
      pincode: returnAddr.pincode || pickup.pincode || '',
    },
  };
}

async function fetchHydratedOrder(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>,
  orderId: string
) {
  const { data } = await serviceClient
    .from('orders')
    .select(
      '*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)'
    )
    .eq('id', orderId)
    .maybeSingle();
  return data;
}

export function createShippingRouter(): Router {
  const router = Router();
  router.use(requireAdmin);

  // 1. Shipping Provider Status, Seller Pickup/Return Config & Logs
  router.get('/status', async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const configured = isShiprocketConfigured();
    const seller = await getSellerSettings(serviceClient);

    let pickupLocations: any[] = [];
    let pickupLocationsError: string | null = null;
    if (configured) {
      const locRes = await fetchShiprocketPickupLocations({ adminId: req.userId! });
      if (locRes.ok) pickupLocations = locRes.locations;
      else pickupLocationsError = locRes.error;
    }

    let apiLogs: any[] = [];
    try {
      const { data, error } = await serviceClient
        .from('shipping_api_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(25);
      if (!error && data) {
        apiLogs = data;
      } else {
        const { data: fallback } = await serviceClient
          .from('admin_activity_logs')
          .select('id, action, entity_id, details, created_at')
          .eq('entity_type', 'shipping_api')
          .order('created_at', { ascending: false })
          .limit(25);
        apiLogs = (fallback ?? []).map((row: any) => ({
          id: row.id,
          order_id: row.entity_id,
          shipment_id: null,
          endpoint: String(row.action || '').replace(/^shiprocket:\w+\s*/, ''),
          method: String(row.action || '').includes('GET') ? 'GET' : 'POST',
          http_status: row.details?.http_status ?? null,
          success: Boolean(row.details?.success),
          error_message: row.details?.error_message ?? null,
          duration_ms: row.details?.duration_ms ?? null,
          created_at: row.created_at,
          request_summary: row.details?.request_summary,
          response_summary: row.details?.response_summary,
        }));
      }
    } catch {
      apiLogs = [];
    }

    return res.json({
      shiprocketConfigured: configured,
      webhookSecretConfigured: Boolean(process.env.SHIPROCKET_WEBHOOK_SECRET?.trim()),
      seller,
      pickupLocations,
      pickupLocationsError,
      apiLogs,
    });
  });

  // Save Seller Pickup / Return Warehouse Details & GSTIN
  router.patch('/seller-settings', async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!serviceClient || !userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const p = req.body?.pickupAddress || {};
    const r = req.body?.returnAddress || {};

    const pickupLocName = sanitizeText(p.pickup_location_name, 80) || 'Primary';
    const pickupPincode = sanitizeText(p.pincode, 10);
    const pickupPhone = sanitizeText(p.phone, 15);

    if (pickupPincode && !isValidIndianPincode(pickupPincode)) {
      return res.status(400).json({ error: 'Enter a valid 6-digit Indian warehouse pickup pincode.' });
    }
    if (pickupPhone && !isValidIndianPhone(pickupPhone)) {
      return res.status(400).json({ error: 'Enter a valid 10-digit Indian phone number for pickup.' });
    }

    const pickupAddress = {
      pickup_location_name: pickupLocName,
      contact_name: sanitizeText(p.contact_name, 80),
      phone: pickupPhone,
      address_line1: sanitizeText(p.address_line1, 200),
      address_line2: sanitizeText(p.address_line2, 200),
      city: sanitizeText(p.city, 80),
      state: sanitizeText(p.state, 80),
      pincode: pickupPincode,
      email: sanitizeText(p.email, 120),
    };

    const returnPincode = sanitizeText(r.pincode, 10) || pickupPincode;
    if (returnPincode && !isValidIndianPincode(returnPincode)) {
      return res.status(400).json({ error: 'Enter a valid 6-digit Indian return pincode.' });
    }

    const returnAddress = {
      contact_name: sanitizeText(r.contact_name, 80) || pickupAddress.contact_name,
      phone: sanitizeText(r.phone, 15) || pickupPhone,
      address_line1: sanitizeText(r.address_line1, 200) || pickupAddress.address_line1,
      address_line2: sanitizeText(r.address_line2, 200) || pickupAddress.address_line2,
      city: sanitizeText(r.city, 80) || pickupAddress.city,
      state: sanitizeText(r.state, 80) || pickupAddress.state,
      pincode: returnPincode,
    };

    const { data: current } = await serviceClient.from('store_settings').select('id').limit(1).maybeSingle();
    if (!current) return res.status(404).json({ error: 'Store settings row missing.' });

    const updates: Record<string, unknown> = {
      pickup_address: pickupAddress,
      return_address: returnAddress,
    };
    if (req.body?.gstin !== undefined) {
      updates.gstin = sanitizeText(req.body.gstin, 20).toUpperCase() || null;
    }
    if (req.body?.storeName !== undefined && sanitizeText(req.body.storeName, 80)) {
      updates.store_name = sanitizeText(req.body.storeName, 80);
    }

    const { error } = await userClient.from('store_settings').update(updates).eq('id', current.id);
    if (error) return res.status(400).json({ error: error.message });

    await serviceClient.from('courier_accounts').upsert(
      {
        provider: 'shiprocket',
        display_name: 'Shiprocket',
        is_active: isShiprocketConfigured(),
        is_sandbox: false,
        pickup_location_name: pickupLocName,
        pickup_pincode: pickupPincode || null,
      },
      { onConflict: 'provider' }
    );

    const seller = await getSellerSettings(serviceClient);
    return res.json({ seller });
  });

  // 2. Admin Orders List (All 10 Meesho-Style Workflow Tabs + Live Counts)
  router.get('/orders', async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const statusFilter = sanitizeText(req.query.status, 40);

    const { data, error } = await serviceClient
      .from('orders')
      .select(
        '*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)'
      )
      .order('created_at', { ascending: false })
      .limit(120);

    if (error) return res.status(400).json({ error: error.message });

    const allOrders = (data ?? []).map((o: any) => ({
      ...o,
      shipment_events: [...(o.shipment_events ?? [])].sort(
        (a: any, b: any) => new Date(b.event_time).getTime() - new Date(a.event_time).getTime()
      ),
    }));

    const counts: Record<string, number> = {
      new: 0,
      confirmed: 0,
      ready_to_ship: 0,
      pickup_scheduled: 0,
      shipped: 0,
      in_transit: 0,
      out_for_delivery: 0,
      delivered: 0,
      cancelled: 0,
      rto_returns: 0,
    };

    for (const o of allOrders) {
      if (o.status === 'rto' || o.status === 'returned') counts.rto_returns += 1;
      else if (o.status in counts) counts[o.status] += 1;
    }

    const filtered = !statusFilter || statusFilter === 'all'
      ? allOrders
      : statusFilter === 'rto_returns'
      ? allOrders.filter((o: any) => o.status === 'rto' || o.status === 'returned')
      : allOrders.filter((o: any) => o.status === statusFilter);

    return res.json({ orders: filtered, counts });
  });

  // 3. Confirm Order (Verify stock + address -> Save & Move to Ready to Ship)
  router.post('/orders/:id/confirm', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    if (order.status !== 'new' && order.status !== 'confirmed') {
      return res.status(400).json({
        error: `Order ${order.order_number} is already in "${order.status.replace(/_/g, ' ')}" stage.`,
      });
    }

    // Verify customer delivery address completeness
    const addr = order.address_snapshot || {};
    if (
      !addr.full_name ||
      !isValidIndianPhone(String(addr.phone || '')) ||
      !addr.address_line1 ||
      !addr.city ||
      !addr.state ||
      !isValidIndianPincode(String(addr.pincode || ''))
    ) {
      return res.status(400).json({
        error: 'Customer delivery address is incomplete or has an invalid 6-digit Indian pincode / phone.',
      });
    }

    // Verify stock / active product state for each order item
    const items = order.order_items ?? [];
    if (items.length === 0) {
      return res.status(400).json({ error: 'Order has no line items to confirm.' });
    }
    const productIds = items.map((i: any) => i.product_id);
    const { data: prodRows } = await serviceClient
      .from('products')
      .select('id, name, status, inventory (stock_quantity, variant_id)')
      .in('id', productIds);

    const prodMap = new Map<string, any>((prodRows ?? []).map((p: any) => [p.id, p]));
    for (const item of items) {
      const prod = prodMap.get(item.product_id);
      if (!prod) {
        return res.status(400).json({ error: `Product "${item.product_name}" was not found in catalog.` });
      }
      if (prod.status === 'disabled') {
        return res.status(400).json({
          error: `Product "${prod.name}" is disabled. Verify stock before confirming.`,
        });
      }
    }

    const { error: updErr } = await serviceClient
      .from('orders')
      .update({ status: 'ready_to_ship' })
      .eq('id', order.id);

    if (updErr) return res.status(400).json({ error: updErr.message });

    await serviceClient.from('notifications').insert({
      user_id: order.user_id,
      order_id: order.id,
      channel: 'in_app',
      title: `Order ${order.order_number} Confirmed`,
      message: 'Your order has been verified by the seller and is Ready to Ship.',
      status: 'sent',
      sent_at: new Date().toISOString(),
    });

    await serviceClient.from('admin_activity_logs').insert({
      admin_id: req.userId!,
      action: 'confirm_order_ready_to_ship',
      entity_type: 'order',
      entity_id: order.id,
      details: { order_number: order.order_number, previous_status: order.status, new_status: 'ready_to_ship' },
      ip_address: req.ip || null,
    });

    const updated = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updated });
  });

  // Admin cancel order before shipping (restores inventory safely)
  router.post('/orders/:id/cancel', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if (!['new', 'confirmed', 'ready_to_ship'].includes(order.status)) {
      return res.status(400).json({
        error: 'Orders already picked up or in transit cannot be cancelled directly from Ready to Ship.',
      });
    }

    await serviceClient.from('orders').update({ status: 'cancelled' }).eq('id', order.id);

    for (const item of order.order_items ?? []) {
      const { data: inv } = await serviceClient
        .from('inventory')
        .select('id, stock_quantity')
        .eq('product_id', item.product_id)
        .is('variant_id', null)
        .maybeSingle();

      if (inv) {
        await serviceClient
          .from('inventory')
          .update({
            stock_quantity: inv.stock_quantity + Number(item.quantity),
            last_adjusted_by: req.userId!,
            last_adjustment_reason: `Admin Cancelled ${order.order_number} (+${item.quantity})`,
          })
          .eq('id', inv.id);

        await serviceClient
          .from('products')
          .update({ status: 'published' })
          .eq('id', item.product_id)
          .eq('status', 'out_of_stock');
      }
    }

    const updated = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updated });
  });

  // 4. Check Delivery Pincode Serviceability & Live Courier Charges
  router.post('/orders/:id/serviceability', async (req: AdminAuthedRequest, res: Response) => {
    if (!isShiprocketConfigured()) {
      return res.status(503).json({
        error: 'Shipping Provider Not Connected. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in Secrets.',
        code: 'SHIPROCKET_NOT_CONFIGURED',
      });
    }

    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const seller = await getSellerSettings(serviceClient);
    const pickupPostcode = sanitizeText(req.body?.pickupPincode, 10) || seller.pickupAddress.pincode;
    const deliveryPostcode = String(order.address_snapshot?.pincode || '');

    if (!isValidIndianPincode(pickupPostcode)) {
      return res.status(400).json({
        error: 'Configure your warehouse 6-digit pickup pincode in Shipping Setup before checking courier rates.',
      });
    }
    if (!isValidIndianPincode(deliveryPostcode)) {
      return res.status(400).json({ error: 'Customer delivery pincode is invalid.' });
    }

    const productIds = (order.order_items ?? []).map((i: any) => i.product_id);
    const { data: prodRows } = await serviceClient
      .from('products')
      .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
      .in('id', productIds);

    const metrics = computePackageMetrics(order.order_items ?? [], prodRows ?? []);

    const svc = await checkShiprocketServiceability({
      pickupPostcode,
      deliveryPostcode,
      weightKg: metrics.weightKg,
      cod: order.payment_method === 'cod',
      declaredValue: Number(order.total_amount),
      lengthCm: metrics.lengthCm,
      breadthCm: metrics.breadthCm,
      heightCm: metrics.heightCm,
      context: { orderId: order.id, adminId: req.userId! },
    });

    if (!svc.ok) {
      return res.status(502).json({
        error: svc.error || 'Unable to fetch courier rates from Shiprocket.',
      });
    }

    return res.json({
      pickupPostcode,
      deliveryPostcode,
      packageMetrics: {
        weightGrams: metrics.weightGrams,
        weightKg: metrics.weightKg,
        lengthCm: metrics.lengthCm,
        breadthCm: metrics.breadthCm,
        heightCm: metrics.heightCm,
      },
      couriers: svc.couriers,
    });
  });

  // Helper: Create Shiprocket Order & Local Shipment Row (with duplicate prevention)
  async function ensureShiprocketShipment(params: {
    serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
    order: any;
    adminId: string;
  }): Promise<{ ok: true; shipment: any; alreadyExisted: boolean } | { ok: false; status: number; error: string }> {
    const activeExisting = (params.order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (activeExisting?.provider_shipment_id) {
      return { ok: true, shipment: activeExisting, alreadyExisted: true };
    }

    if (!isShiprocketConfigured()) {
      return {
        ok: false,
        status: 503,
        error: 'Shipping Provider Not Connected. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in Secrets.',
      };
    }

    const seller = await getSellerSettings(params.serviceClient);
    if (!seller.pickupAddress.pincode || !seller.pickupLocationName) {
      return {
        ok: false,
        status: 400,
        error: 'Save your Shiprocket Pickup Location name and 6-digit pickup pincode in Shipping Setup first.',
      };
    }

    const productIds = (params.order.order_items ?? []).map((i: any) => i.product_id);
    const { data: prodRows } = await params.serviceClient
      .from('products')
      .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
      .in('id', productIds);

    const metrics = computePackageMetrics(params.order.order_items ?? [], prodRows ?? []);
    const addr = params.order.address_snapshot || {};
    const nameParts = String(addr.full_name || 'Customer').trim().split(/\s+/);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.slice(1).join(' ') || '.';

    const { data: customerProf } = await params.serviceClient
      .from('profiles')
      .select('email')
      .eq('id', params.order.user_id)
      .maybeSingle();

    const orderDate = new Date(params.order.created_at).toISOString().slice(0, 16).replace('T', ' ');

    const payload = {
      order_id: params.order.order_number,
      order_date: orderDate,
      pickup_location: seller.pickupLocationName,
      billing_customer_name: firstName,
      billing_last_name: lastName,
      billing_address: addr.address_line1,
      billing_address_2: addr.address_line2 || addr.landmark || '',
      billing_city: addr.city,
      billing_pincode: String(addr.pincode),
      billing_state: addr.state,
      billing_country: 'India',
      billing_email: customerProf?.email || seller.supportEmail || 'orders@vexokart.in',
      billing_phone: String(addr.phone),
      shipping_is_billing: true,
      order_items: (params.order.order_items ?? []).map((item: any) => ({
        name: item.product_name,
        sku: item.sku,
        units: Number(item.quantity),
        selling_price: Number(item.unit_price),
        discount: 0,
        tax: Number(item.gst_rate || 0),
        hsn: metrics.productMap.get(item.product_id)?.hsn_code || '',
      })),
      payment_method: params.order.payment_method === 'cod' ? 'COD' : 'Prepaid',
      shipping_charges: Number(params.order.delivery_fee || 0),
      total_discount: Number(params.order.discount_amount || 0),
      sub_total: Number(params.order.total_amount),
      length: metrics.lengthCm,
      breadth: metrics.breadthCm,
      height: metrics.heightCm,
      weight: metrics.weightKg,
    };

    const createRes = await createShiprocketOrder({
      payload,
      context: { orderId: params.order.id, adminId: params.adminId },
    });

    if (!createRes.ok || !createRes.data?.shipment_id) {
      return {
        ok: false,
        status: 502,
        error:
          createRes.errorMessage ||
          'Shiprocket rejected shipment creation. Verify your pickup_location name matches your Shiprocket panel.',
      };
    }

    const shipmentRowPayload: Record<string, unknown> = {
      order_id: params.order.id,
      provider: 'shiprocket',
      provider_order_id: String(createRes.data.order_id),
      provider_shipment_id: String(createRes.data.shipment_id),
      courier_company_id: createRes.data.courier_company_id ? Number(createRes.data.courier_company_id) : null,
      courier_name: createRes.data.courier_name || null,
      awb_code: createRes.data.awb_code || null,
      status: createRes.data.awb_code ? 'awb_assigned' : 'shipment_created',
      weight_grams: metrics.weightGrams,
      declared_value: Number(params.order.total_amount),
      cod_amount: params.order.payment_method === 'cod' ? Number(params.order.total_amount) : 0,
      raw_response: createRes.data,
    };

    const { data: inserted, error: insErr } = await params.serviceClient
      .from('shipments')
      .insert(shipmentRowPayload)
      .select('*')
      .single();

    if (insErr || !inserted) {
      return {
        ok: false,
        status: 500,
        error: insErr?.message || 'Shipment created in Shiprocket, but failed to save locally.',
      };
    }

    await params.serviceClient.from('shipment_events').insert({
      shipment_id: inserted.id,
      order_id: params.order.id,
      event_status: 'Shipment Created',
      location: seller.pickupAddress.city || seller.pickupLocationName,
      description: `Shiprocket Order #${createRes.data.order_id} / Shipment #${createRes.data.shipment_id} created.`,
      event_time: new Date().toISOString(),
    });

    return { ok: true, shipment: inserted, alreadyExisted: false };
  }

  // 5. Create Shipment in Shiprocket (without duplicate booking)
  router.post('/orders/:id/create-shipment', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (IN_FLIGHT_SHIPMENT_LOCKS.get(orderId)) {
      return res.status(409).json({ error: 'Shipment booking already in progress for this order.' });
    }
    IN_FLIGHT_SHIPMENT_LOCKS.set(orderId, true);

    try {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const order = await fetchHydratedOrder(serviceClient, orderId);
      if (!order) return res.status(404).json({ error: 'Order not found.' });
      if (!['confirmed', 'ready_to_ship'].includes(order.status)) {
        return res.status(400).json({ error: 'Confirm the order into Ready to Ship before creating a shipment.' });
      }

      const result = await ensureShiprocketShipment({
        serviceClient,
        order,
        adminId: req.userId!,
      });

      if (result.ok === false) {
        return res.status(result.status).json({ error: result.error });
      }

      const updated = await fetchHydratedOrder(serviceClient, orderId);
      return res.status(result.alreadyExisted ? 200 : 201).json({
        order: updated,
        shipment: result.shipment,
        duplicatePrevented: result.alreadyExisted,
      });
    } finally {
      IN_FLIGHT_SHIPMENT_LOCKS.delete(orderId);
    }
  });

  // 6. Generate Real AWB (creates shipment if needed, assigns courier & AWB strictly from Shiprocket)
  router.post('/orders/:id/generate-awb', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const courierCompanyId = req.body?.courierCompanyId ? Number(req.body.courierCompanyId) : undefined;

    if (IN_FLIGHT_SHIPMENT_LOCKS.get(orderId)) {
      return res.status(409).json({ error: 'AWB generation already in progress for this order.' });
    }
    IN_FLIGHT_SHIPMENT_LOCKS.set(orderId, true);

    try {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const order = await fetchHydratedOrder(serviceClient, orderId);
      if (!order) return res.status(404).json({ error: 'Order not found.' });
      if (!['confirmed', 'ready_to_ship'].includes(order.status)) {
        return res.status(400).json({ error: 'Order must be Ready to Ship before generating an AWB.' });
      }

      const ensureRes = await ensureShiprocketShipment({
        serviceClient,
        order,
        adminId: req.userId!,
      });
      if (ensureRes.ok === false) {
        return res.status(ensureRes.status).json({ error: ensureRes.error });
      }

      const shipment = ensureRes.shipment;
      if (shipment.awb_code) {
        const updated = await fetchHydratedOrder(serviceClient, orderId);
        return res.json({ order: updated, shipment, duplicatePrevented: true });
      }

      const awbRes = await assignShiprocketAwb({
        shipmentId: shipment.provider_shipment_id,
        courierId: courierCompanyId,
        context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
      });

      const awbData = awbRes.data?.response?.data;
      const awbCode = awbData?.awb_code ? String(awbData.awb_code).trim() : '';

      if (!awbRes.ok || awbRes.data?.awb_assign_status !== 1 || !awbCode) {
        return res.status(502).json({
          error:
            awbRes.errorMessage ||
            awbRes.data?.response?.data?.awb_assign_error ||
            awbRes.data?.message ||
            'Shiprocket did not assign an AWB. Check courier balance, serviceability, or pickup location.',
        });
      }

      const courierName = awbData?.courier_name || shipment.courier_name || 'Courier Partner';
      const assignedCourierId = awbData?.courier_company_id
        ? Number(awbData.courier_company_id)
        : courierCompanyId || shipment.courier_company_id || null;

      const { data: updatedShipment, error: updErr } = await serviceClient
        .from('shipments')
        .update({
          awb_code: awbCode,
          courier_company_id: assignedCourierId,
          courier_name: courierName,
          status: 'awb_assigned',
          raw_response: awbRes.data,
        })
        .eq('id', shipment.id)
        .select('*')
        .single();

      if (updErr) return res.status(400).json({ error: updErr.message });

      await serviceClient.from('shipment_events').insert({
        shipment_id: shipment.id,
        order_id: order.id,
        event_status: 'AWB Assigned',
        description: `AWB ${awbCode} assigned via ${courierName}.`,
        event_time: new Date().toISOString(),
        raw_payload: awbRes.data,
      });

      const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
      return res.json({ order: updatedOrder, shipment: updatedShipment });
    } finally {
      IN_FLIGHT_SHIPMENT_LOCKS.delete(orderId);
    }
  });

  // 7. Generate Official Courier Shipping Label PDF
  router.post('/orders/:id/generate-label', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = (order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (!shipment?.provider_shipment_id || !shipment?.awb_code) {
      return res.status(400).json({
        error: 'Generate a real AWB from Shiprocket before generating the official shipping label.',
      });
    }

    const labelRes = await generateShiprocketLabel({
      shipmentId: shipment.provider_shipment_id,
      context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
    });

    const labelUrl = labelRes.data?.label_url ? String(labelRes.data.label_url).trim() : '';
    if (!labelRes.ok || !labelUrl) {
      return res.status(502).json({
        error: labelRes.errorMessage || 'Shiprocket did not return an official shipping label PDF URL.',
      });
    }

    const existingLabel = (order.shipping_labels ?? []).find((l: any) => l.shipment_id === shipment.id);
    if (existingLabel) {
      await serviceClient
        .from('shipping_labels')
        .update({
          label_url: labelUrl,
          barcode_value: shipment.awb_code,
          qr_payload: shipment.tracking_url || shipment.awb_code,
          reprint_count: Number(existingLabel.reprint_count || 0) + 1,
          generated_at: new Date().toISOString(),
        })
        .eq('id', existingLabel.id);
    } else {
      await serviceClient.from('shipping_labels').insert({
        shipment_id: shipment.id,
        order_id: order.id,
        label_url: labelUrl,
        barcode_value: shipment.awb_code,
        qr_payload: shipment.tracking_url || shipment.awb_code,
        format: 'pdf',
      });
    }

    const seller = await getSellerSettings(serviceClient);
    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updatedOrder, labelUrl, seller });
  });

  // Stream Official Shiprocket Label PDF safely (Admin-only + SSRF host allowlist)
  router.get('/orders/:id/label/pdf', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const isDownload = req.query.download === '1';
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const label = (order.shipping_labels ?? [])[0];
    if (!label?.label_url) {
      return res.status(404).json({ error: 'Official shipping label has not been generated yet.' });
    }
    if (!isAllowedShiprocketDocumentUrl(label.label_url)) {
      return res.status(400).json({ error: 'Blocked untrusted label document URL.' });
    }

    const pdfRes = await fetch(label.label_url, { signal: AbortSignal.timeout(20000) });
    if (!pdfRes.ok) {
      return res.status(502).json({ error: `Unable to fetch official label PDF (${pdfRes.status}).` });
    }

    const buf = Buffer.from(await pdfRes.arrayBuffer());
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="VexoKart-Label-${order.order_number}.pdf"`
    );
    return res.send(buf);
  });

  // 8. Request Courier Pickup (strictly requires courier confirmation)
  router.post('/orders/:id/request-pickup', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const pickupDate = sanitizeText(req.body?.pickupDate, 20) || undefined;
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = (order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (!shipment?.provider_shipment_id || !shipment?.awb_code) {
      return res.status(400).json({
        error: 'Generate a valid AWB before requesting a courier pickup.',
      });
    }

    const activePickup = (order.pickup_requests ?? []).find(
      (p: any) => p.shipment_id === shipment.id && p.pickup_status === 'scheduled'
    );
    if (activePickup) {
      return res.json({ order, pickupRequest: activePickup, duplicatePrevented: true });
    }

    const pickupRes = await requestShiprocketPickup({
      shipmentId: shipment.provider_shipment_id,
      pickupDate,
      context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
    });

    const pickupInfo = pickupRes.data?.response || {};
    const tokenNum = pickupInfo.pickup_token_number ? String(pickupInfo.pickup_token_number) : null;
    const scheduledDate = pickupInfo.pickup_scheduled_date || pickupDate || null;
    const confirmed = Boolean(
      pickupRes.ok &&
        (pickupRes.data?.pickup_status === 1 ||
          pickupRes.data?.Status === true ||
          tokenNum ||
          scheduledDate)
    );

    const priorAttempts = (order.pickup_requests ?? []).filter((p: any) => p.shipment_id === shipment.id);

    if (!confirmed) {
      const failReason =
        pickupRes.errorMessage ||
        pickupInfo?.data ||
        pickupRes.data?.message ||
        'Courier pickup booking failed without confirmation.';

      const { data: failedRow } = await serviceClient
        .from('pickup_requests')
        .insert({
          shipment_id: shipment.id,
          order_id: order.id,
          pickup_status: 'failed',
          failure_reason: String(failReason),
          retry_count: priorAttempts.length + 1,
          raw_response: pickupRes.data,
        })
        .select('*')
        .single();

      return res.status(502).json({
        error: String(failReason),
        pickupRequest: failedRow,
      });
    }

    const { data: pickupRow } = await serviceClient
      .from('pickup_requests')
      .insert({
        shipment_id: shipment.id,
        order_id: order.id,
        provider_pickup_id: tokenNum || String(shipment.provider_shipment_id),
        pickup_status: 'scheduled',
        scheduled_date: scheduledDate ? new Date(scheduledDate).toISOString() : null,
        pickup_token_number: tokenNum,
        retry_count: priorAttempts.length,
        raw_response: pickupRes.data,
      })
      .select('*')
      .single();

    await serviceClient
      .from('shipments')
      .update({ status: 'pickup_scheduled' })
      .eq('id', shipment.id);

    await serviceClient
      .from('orders')
      .update({ status: 'pickup_scheduled' })
      .eq('id', order.id);

    await serviceClient.from('shipment_events').insert({
      shipment_id: shipment.id,
      order_id: order.id,
      event_status: 'Pickup Scheduled',
      description: `Courier pickup scheduled${tokenNum ? ` (Token: ${tokenNum})` : ''}${
        scheduledDate ? ` for ${scheduledDate}` : ''
      }.`,
      event_time: new Date().toISOString(),
      raw_payload: pickupRes.data,
    });

    await serviceClient.from('notifications').insert({
      user_id: order.user_id,
      order_id: order.id,
      channel: 'in_app',
      title: `Pickup Scheduled for ${order.order_number}`,
      message: `${shipment.courier_name || 'Courier'} pickup booked (AWB: ${shipment.awb_code}).`,
      status: 'sent',
      sent_at: new Date().toISOString(),
    });

    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updatedOrder, pickupRequest: pickupRow });
  });

  // 9. Generate & Stream Pickup Manifest PDF
  router.post('/orders/:id/manifest', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = (order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (!shipment?.provider_shipment_id || !shipment?.awb_code) {
      return res.status(400).json({ error: 'AWB is required before generating a pickup manifest.' });
    }

    const manRes = await generateShiprocketManifest({
      shipmentId: shipment.provider_shipment_id,
      context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
    });

    const manifestUrl = manRes.data?.manifest_url ? String(manRes.data.manifest_url).trim() : '';
    if (!manRes.ok || !manifestUrl) {
      return res.status(502).json({
        error: manRes.errorMessage || 'Shiprocket did not return a manifest PDF URL.',
      });
    }

    const existingLabel = (order.shipping_labels ?? []).find((l: any) => l.shipment_id === shipment.id);
    if (existingLabel) {
      await serviceClient
        .from('shipping_labels')
        .update({ manifest_url: manifestUrl })
        .eq('id', existingLabel.id);
    } else {
      await serviceClient.from('shipping_labels').insert({
        shipment_id: shipment.id,
        order_id: order.id,
        manifest_url: manifestUrl,
        barcode_value: shipment.awb_code,
        format: 'pdf',
      });
    }

    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updatedOrder, manifestUrl });
  });

  router.get('/orders/:id/manifest/pdf', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const label = (order.shipping_labels ?? [])[0];
    if (!label?.manifest_url) {
      return res.status(404).json({ error: 'Pickup manifest has not been generated yet.' });
    }
    if (!isAllowedShiprocketDocumentUrl(label.manifest_url)) {
      return res.status(400).json({ error: 'Blocked untrusted manifest URL.' });
    }

    const pdfRes = await fetch(label.manifest_url, { signal: AbortSignal.timeout(20000) });
    if (!pdfRes.ok) {
      return res.status(502).json({ error: `Unable to fetch manifest PDF (${pdfRes.status}).` });
    }

    const buf = Buffer.from(await pdfRes.arrayBuffer());
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="VexoKart-Manifest-${order.order_number}.pdf"`
    );
    return res.send(buf);
  });

  // 10. Live Track Shipment via Shiprocket & Sync Customer Tracking Events
  router.post('/orders/:id/track', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = (order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (!shipment?.awb_code) {
      return res.status(400).json({ error: 'AWB has not been assigned for this order yet.' });
    }

    const trackRes = await trackShiprocketAwb({
      awbCode: shipment.awb_code,
      context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
    });

    if (!trackRes.ok) {
      return res.status(502).json({
        error: trackRes.errorMessage || 'Unable to fetch live tracking from Shiprocket.',
      });
    }

    const td = trackRes.data?.tracking_data || {};
    const srTrack = Array.isArray(td.shipment_track) ? td.shipment_track[0] : null;
    const rawStatus = srTrack?.current_status || td.shipment_status_label || '';
    const mapped = mapShiprocketStatus(rawStatus, Number(td.shipment_status || 0));

    await serviceClient
      .from('shipments')
      .update({
        status: mapped.shipmentStatus,
        tracking_url: td.track_url || shipment.tracking_url || null,
        estimated_delivery_date: td.etd ? new Date(td.etd).toISOString() : shipment.estimated_delivery_date,
        raw_response: trackRes.data,
      })
      .eq('id', shipment.id);

    if (mapped.orderStatus !== order.status && order.status !== 'cancelled') {
      await serviceClient
        .from('orders')
        .update({ status: mapped.orderStatus })
        .eq('id', order.id);

      await serviceClient.from('notifications').insert({
        user_id: order.user_id,
        order_id: order.id,
        channel: 'in_app',
        title: `Order ${order.order_number}: ${mapped.displayLabel}`,
        message: `Latest update from ${shipment.courier_name || 'courier'}: ${rawStatus || mapped.displayLabel}.`,
        status: 'sent',
        sent_at: new Date().toISOString(),
      });
    }

    // Deduplicate & insert scan activities
    const existingKeys = new Set(
      (order.shipment_events ?? []).map(
        (ev: any) => `${ev.event_status}|${ev.description || ''}|${ev.location || ''}`
      )
    );
    const activities = Array.isArray(td.shipment_track_activities) ? td.shipment_track_activities : [];
    const newEvents: any[] = [];

    for (const act of activities) {
      const actStatus = mapShiprocketStatus(act['sr-status-label'] || act.status).displayLabel;
      const desc = act.activity || act.status || actStatus;
      const loc = act.location || null;
      const key = `${actStatus}|${desc}|${loc || ''}`;
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        newEvents.push({
          shipment_id: shipment.id,
          order_id: order.id,
          event_status: actStatus,
          location: loc,
          description: desc,
          event_time: act.date ? new Date(act.date).toISOString() : new Date().toISOString(),
          raw_payload: act,
        });
      }
    }

    if (newEvents.length > 0) {
      await serviceClient.from('shipment_events').insert(newEvents);
    }

    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updatedOrder, trackingData: td });
  });

  return router;
}
