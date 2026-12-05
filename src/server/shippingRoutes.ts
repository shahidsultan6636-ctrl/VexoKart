import { type Response, Router } from 'express';
import { type AdminAuthedRequest, requireAdmin } from './adminRoutes.js';
import {
  isValidIndianPhone,
  isValidIndianPincode,
  sanitizeText,
} from './security.js';
import {
  assignShiprocketAwb,
  buildSimulatedCouriers,
  buildSimulatedShippingIdentifiers,
  checkShiprocketServiceability,
  createShiprocketOrder,
  fetchShiprocketOrderById,
  fetchShiprocketPickupLocations,
  generateShiprocketLabel,
  generateShiprocketManifest,
  hasOfficialShiprocketSandbox,
  isAllowedShiprocketDocumentUrl,
  isEnvLockedToShiprocketTestMode,
  isShiprocketConfigured,
  isTestLabelRecord,
  isTestShipmentRecord,
  logShippingApiCall,
  mapShiprocketStatus,
  parseIsoDateOrNull,
  parseShiprocketAwbResponse,
  parseShiprocketCreateOrderResponse,
  parseShiprocketLabelResponse,
  requestShiprocketPickup,
  resolveEffectiveShiprocketMode,
  setRuntimeShiprocketTestMode,
  trackShiprocketAwb,
  verifyShiprocketConnection,
} from './shiprocketService.js';
import {
  detectOrderFragileAndMetadata,
  generateTestShippingLabelPdfBuffer,
  generateVexoKartShippingLabelPdfBuffer,
} from './shippingTestPdfService.js';
import { sanitizeOrderForClient } from './razorpayService.js';
import { createServiceSupabaseClient, createUserSupabaseClient } from './supabaseClient.js';
import {
  attachGstInvoicesToOrders,
  ensureGstInvoiceForOrder,
  recordInvoiceCancellationOrCreditNote,
} from './gstInvoiceService.js';
import {
  adminCancelOrderDirect,
  attachCancellationMetaToOrders,
} from './cancellationService.js';

const IN_FLIGHT_SHIPMENT_LOCKS = new Map<string, boolean>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function wrapAsync(
  fn: (req: AdminAuthedRequest, res: Response) => Promise<unknown>
): (req: AdminAuthedRequest, res: Response) => void {
  return (req, res) => {
    Promise.resolve(fn(req, res)).catch((err: any) => {
      console.error(`[Shipping Route Unhandled Error] ${req.method} ${req.originalUrl}:`, err);
      if (res.headersSent) return;
      return res.status(500).json({
        error: err?.message || 'Unexpected error in shipping service.',
        diagnostic: {
          stage: 'route_unhandled',
          errorType: err?.name || 'Error',
          networkCode: err?.cause?.code || err?.code || null,
        },
      });
    });
  };
}

function parsePositiveInt(val: unknown): number | null {
  const raw = String(val ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const num = Number.parseInt(raw, 10);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function extractShiprocketSafeSnippet(data: any): string | null {
  if (!data || typeof data !== 'object') return null;
  try {
    const raw = JSON.stringify(data)
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]');
    return raw.slice(0, 260);
  } catch {
    return null;
  }
}

function buildDiagnostic(params: {
  stage: string;
  upstreamStatus?: number | null;
  upstreamBody?: string | null;
  networkCode?: string | null;
  isTimeout?: boolean;
  shipmentId?: number | string | null;
  courierId?: number | null;
  courierName?: string | null;
  orderNumber?: string | null;
  warning?: string | null;
}) {
  return {
    stage: params.stage,
    upstreamStatus: params.upstreamStatus ?? null,
    upstreamBody: params.upstreamBody ? String(params.upstreamBody).slice(0, 260) : null,
    networkCode: params.networkCode ?? null,
    isTimeout: Boolean(params.isTimeout),
    shipmentId: params.shipmentId ?? null,
    courierId: params.courierId ?? null,
    courierName: params.courierName ?? null,
    orderNumber: params.orderNumber ?? null,
    warning: params.warning ?? null,
  };
}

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

async function getSellerSettings(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>
) {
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
  const envPickupLocation = sanitizeText(process.env.SHIPROCKET_PICKUP_LOCATION, 80);

  const pickupLocationName =
    sanitizeText(pickup.pickup_location_name, 80) ||
    envPickupLocation ||
    sanitizeText(courierAcc?.pickup_location_name, 80) ||
    'Primary';

  return {
    settingsId: settings?.id ?? null,
    storeName: settings?.store_name || 'VexoKart',
    legalBusinessName: settings?.legal_business_name || settings?.store_name || 'VexoKart',
    gstin: settings?.gstin || '',
    supportPhone: settings?.support_phone || '',
    supportEmail: settings?.support_email || '',
    envPickupLocation: envPickupLocation || null,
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
      contact_name:
        returnAddr.contact_name || pickup.contact_name || settings?.store_name || 'VexoKart Returns',
      phone: returnAddr.phone || pickup.phone || settings?.support_phone || '',
      address_line1: returnAddr.address_line1 || pickup.address_line1 || '',
      address_line2: returnAddr.address_line2 || pickup.address_line2 || '',
      city: returnAddr.city || pickup.city || '',
      state: returnAddr.state || pickup.state || '',
      pincode: returnAddr.pincode || pickup.pincode || '',
    },
  };
}

async function fetchRecentApiLogs(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>
) {
  try {
    const { data, error } = await serviceClient
      .from('shipping_api_logs')
      .select(
        'id, order_id, shipment_id, endpoint, method, http_status, success, error_message, duration_ms, created_at, request_summary, response_summary'
      )
      .order('created_at', { ascending: false })
      .limit(30);
    if (!error && data) {
      return data;
    }

    const { data: fallback } = await serviceClient
      .from('admin_activity_logs')
      .select('id, action, entity_id, details, created_at')
      .eq('entity_type', 'shipping_api')
      .order('created_at', { ascending: false })
      .limit(30);
    return (fallback ?? []).map((row: any) => ({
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
  } catch {
    return [];
  }
}

const OPTIONAL_SHIPMENT_COLUMNS = [
  'length_cm',
  'breadth_cm',
  'height_cm',
  'pickup_location_name',
  'provider_status_code',
] as const;

let cachedMissingShipmentCols: { cols: Set<string>; checkedAt: number } | null = null;

function isMissingShipmentColumnError(err: any): string | null {
  const msg = String(err?.message || err?.details || '');
  const code = String(err?.code || '');
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column of 'shipments'/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column "([^"]+)" of relation "shipments" does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];
  if (code === 'PGRST204' || code === '42703') return '__unknown__';
  return null;
}

function hydrateShipmentOptionalFields<T extends Record<string, any>>(shipment: T): T {
  if (!shipment || typeof shipment !== 'object') return shipment;
  const raw =
    shipment.raw_response && typeof shipment.raw_response === 'object'
      ? (shipment.raw_response as Record<string, any>)
      : null;
  const pm =
    raw?.package_metrics && typeof raw.package_metrics === 'object'
      ? (raw.package_metrics as Record<string, any>)
      : null;
  if (!pm) return shipment;
  return {
    ...shipment,
    length_cm: shipment.length_cm ?? pm.length_cm ?? null,
    breadth_cm: shipment.breadth_cm ?? pm.breadth_cm ?? null,
    height_cm: shipment.height_cm ?? pm.height_cm ?? null,
    pickup_location_name: shipment.pickup_location_name ?? pm.pickup_location_name ?? null,
  };
}

function hydrateOrderShipments<T extends Record<string, any>>(order: T): T {
  if (!order || !Array.isArray(order.shipments)) return order;
  return {
    ...order,
    shipments: order.shipments.map((s: any) => hydrateShipmentOptionalFields(s)),
  };
}

async function insertShipmentWithSchemaFallback(
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>,
  payload: Record<string, unknown>
): Promise<{ data: any; error: any; strippedColumns: string[] }> {
  const strippedColumns: string[] = [];
  const candidate: Record<string, unknown> = { ...payload };

  const baseRaw =
    candidate.raw_response && typeof candidate.raw_response === 'object'
      ? { ...(candidate.raw_response as Record<string, unknown>) }
      : {};
  baseRaw.package_metrics = {
    weight_grams: candidate.weight_grams ?? null,
    length_cm: candidate.length_cm ?? null,
    breadth_cm: candidate.breadth_cm ?? null,
    height_cm: candidate.height_cm ?? null,
    pickup_location_name: candidate.pickup_location_name ?? null,
  };
  candidate.raw_response = baseRaw;

  const now = Date.now();
  if (cachedMissingShipmentCols && now - cachedMissingShipmentCols.checkedAt < 60_000) {
    for (const col of cachedMissingShipmentCols.cols) {
      if (col in candidate) {
        delete candidate[col];
        strippedColumns.push(col);
      }
    }
  } else {
    cachedMissingShipmentCols = null;
  }

  for (let attempt = 0; attempt <= OPTIONAL_SHIPMENT_COLUMNS.length; attempt++) {
    const { data, error } = await serviceClient
      .from('shipments')
      .insert(candidate)
      .select('*')
      .single();

    if (!error && data) {
      if (strippedColumns.length === 0) {
        cachedMissingShipmentCols = null;
      }
      return {
        data: hydrateShipmentOptionalFields(data),
        error: null,
        strippedColumns,
      };
    }

    const missingCol = isMissingShipmentColumnError(error);
    if (!missingCol) {
      return { data: null, error, strippedColumns };
    }

    const nextMissing = cachedMissingShipmentCols?.cols
      ? new Set(cachedMissingShipmentCols.cols)
      : new Set<string>();

    if (
      missingCol !== '__unknown__' &&
      (OPTIONAL_SHIPMENT_COLUMNS as readonly string[]).includes(missingCol) &&
      missingCol in candidate
    ) {
      delete candidate[missingCol];
      strippedColumns.push(missingCol);
      nextMissing.add(missingCol);
      cachedMissingShipmentCols = { cols: nextMissing, checkedAt: Date.now() };
      continue;
    }

    let removedAny = false;
    for (const col of OPTIONAL_SHIPMENT_COLUMNS) {
      if (col in candidate) {
        delete candidate[col];
        strippedColumns.push(col);
        nextMissing.add(col);
        removedAny = true;
      }
    }
    cachedMissingShipmentCols = { cols: nextMissing, checkedAt: Date.now() };
    if (!removedAny) {
      return { data: null, error, strippedColumns };
    }
  }

  return {
    data: null,
    error: new Error('Unable to insert shipment record after schema fallback.'),
    strippedColumns,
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

  if (!data) return null;
  const [withInvoice] = await attachGstInvoicesToOrders(
    serviceClient,
    [hydrateOrderShipments(sanitizeOrderForClient(data))],
    { customerView: false }
  );
  const [withCancellation] = await attachCancellationMetaToOrders(serviceClient, [withInvoice], {
    includeAuditLogs: true,
  });
  return withCancellation;
}

function hasAssignedAwb(order: any): boolean {
  return Boolean((order.shipments ?? []).find((s: any) => s.status !== 'cancelled' && s.awb_code));
}

function getActiveShipment(order: any): any | null {
  const active = (order?.shipments ?? []).filter((s: any) => s.status !== 'cancelled');
  if (active.length === 0) return null;
  return active.find((s: any) => Boolean(s.awb_code)) || active[0];
}

function getActiveLabelForShipment(
  order: any,
  shipmentId?: string | null,
  field: 'label_url' | 'manifest_url' = 'label_url'
): any | null {
  const labels = [...(order?.shipping_labels ?? [])].sort((a: any, b: any) => {
    const tA = new Date(a.generated_at || 0).getTime();
    const tB = new Date(b.generated_at || 0).getTime();
    return tB - tA;
  });
  if (shipmentId) {
    const matchWithField = labels.find((l: any) => l.shipment_id === shipmentId && Boolean(l[field]));
    if (matchWithField) return matchWithField;
  }
  const anyWithField = labels.find((l: any) => Boolean(l[field]));
  if (anyWithField) return anyWithField;
  if (shipmentId) {
    const matchAny = labels.find((l: any) => l.shipment_id === shipmentId);
    if (matchAny) return matchAny;
  }
  return labels[0] || null;
}

async function resolvePickupPostcode(params: {
  seller: Awaited<ReturnType<typeof getSellerSettings>>;
  orderId: string;
  adminId: string;
  explicitPostcode?: string;
}): Promise<{
  pincode: string;
  upstreamFailed: boolean;
  error: string | null;
  upstreamStatus: number | null;
  rawSnippet: string | null;
  networkCode: string | null;
  isTimeout: boolean;
}> {
  const candidate = sanitizeText(params.explicitPostcode, 10) || params.seller.pickupAddress.pincode;
  if (isValidIndianPincode(candidate)) {
    return {
      pincode: candidate,
      upstreamFailed: false,
      error: null,
      upstreamStatus: null,
      rawSnippet: null,
      networkCode: null,
      isTimeout: false,
    };
  }

  const locRes = await fetchShiprocketPickupLocations({
    orderId: params.orderId,
    adminId: params.adminId,
  });
  if (locRes.ok && Array.isArray(locRes.locations)) {
    const matched =
      locRes.locations.find(
        (l: any) =>
          String(l.pickup_location || '').trim().toLowerCase() ===
          params.seller.pickupLocationName.toLowerCase()
      ) || locRes.locations[0];
    const resolvedPin = matched?.pin_code ? String(matched.pin_code).trim() : '';
    if (isValidIndianPincode(resolvedPin)) {
      return {
        pincode: resolvedPin,
        upstreamFailed: false,
        error: null,
        upstreamStatus: locRes.status,
        rawSnippet: locRes.rawSnippet,
        networkCode: null,
        isTimeout: false,
      };
    }
    return {
      pincode: '',
      upstreamFailed: false,
      error: null,
      upstreamStatus: locRes.status,
      rawSnippet: null,
      networkCode: null,
      isTimeout: false,
    };
  }

  return {
    pincode: '',
    upstreamFailed: !locRes.ok,
    error: locRes.error || 'Failed to fetch Shiprocket pickup locations.',
    upstreamStatus: locRes.status ?? 502,
    rawSnippet: locRes.rawSnippet ?? null,
    networkCode: locRes.networkCode ?? null,
    isTimeout: Boolean(locRes.isTimeout),
  };
}

async function upsertShippingLabelUrl(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  order: any;
  shipment: any;
  labelUrl: string;
  incrementReprint?: boolean;
  rawResponse?: Record<string, unknown> | null;
}) {
  const existingLabel = (params.order?.shipping_labels ?? []).find(
    (l: any) => l.shipment_id === params.shipment.id
  );
  if (existingLabel) {
    await params.serviceClient
      .from('shipping_labels')
      .update({
        label_url: params.labelUrl,
        barcode_value: params.shipment.awb_code,
        qr_payload: params.shipment.tracking_url || params.shipment.awb_code,
        reprint_count: params.incrementReprint
          ? Number(existingLabel.reprint_count || 0) + 1
          : Number(existingLabel.reprint_count || 0),
        ...(params.rawResponse !== undefined ? { raw_response: params.rawResponse } : {}),
        generated_at: new Date().toISOString(),
      })
      .eq('id', existingLabel.id);
  } else {
    await params.serviceClient.from('shipping_labels').insert({
      shipment_id: params.shipment.id,
      order_id: params.order.id,
      label_url: params.labelUrl,
      barcode_value: params.shipment.awb_code,
      qr_payload: params.shipment.tracking_url || params.shipment.awb_code,
      format: 'pdf',
      ...(params.rawResponse !== undefined ? { raw_response: params.rawResponse } : {}),
    });
  }
}

async function generateAndSaveShiprocketLabel(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  order: any;
  shipment: any;
  adminId: string;
  incrementReprint?: boolean;
  isTestMode?: boolean;
}): Promise<{ ok: true; labelUrl: string; simulated?: boolean } | { ok: false; status: number; error: string }> {
  if (!params.shipment?.provider_shipment_id || !params.shipment?.awb_code) {
    return {
      ok: false,
      status: 400,
      error: 'Assign an AWB before generating the shipping label PDF.',
    };
  }

  if (params.isTestMode || isTestShipmentRecord(params.shipment)) {
    const testLabelUrl = `test://simulated-label/${params.order.id}?awb=${encodeURIComponent(
      String(params.shipment.awb_code)
    )}`;
    await upsertShippingLabelUrl({
      serviceClient: params.serviceClient,
      order: params.order,
      shipment: params.shipment,
      labelUrl: testLabelUrl,
      incrementReprint: params.incrementReprint,
      rawResponse: {
        test_mode: true,
        simulated: true,
        label_only_sample: true,
        awb_code: params.shipment.awb_code,
        generated_at: new Date().toISOString(),
      },
    });
    return { ok: true, labelUrl: testLabelUrl, simulated: true };
  }

  const labelRes = await generateShiprocketLabel({
    shipmentId: params.shipment.provider_shipment_id,
    context: {
      orderId: params.order.id,
      shipmentId: params.shipment.id,
      adminId: params.adminId,
    },
  });

  const parsedLabel = parseShiprocketLabelResponse(labelRes, params.shipment.provider_shipment_id);
  if (parsedLabel.ok === false) {
    return { ok: false, status: 502, error: parsedLabel.error };
  }

  await upsertShippingLabelUrl({
    serviceClient: params.serviceClient,
    order: params.order,
    shipment: params.shipment,
    labelUrl: parsedLabel.labelUrl,
    incrementReprint: params.incrementReprint,
    rawResponse: labelRes.data ?? null,
  });

  return { ok: true, labelUrl: parsedLabel.labelUrl, simulated: false };
}

export function createShippingRouter(): Router {
  const router = Router();
  router.use(requireAdmin);
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-VexoKart-API', 'admin-shipping');
    const startedAt = Date.now();
    res.on('finish', () => {
      const contentType = String(res.getHeader('content-type') || 'unknown');
      console.log(
        `[Admin Shipping API] ${req.method} ${req.originalUrl} -> HTTP ${res.statusCode} (${contentType}) in ${
          Date.now() - startedAt
        }ms`
      );
    });
    next();
  });

  // 1. Shiprocket Connection Status, Safe Test Mode State, Warehouse Config & Sanitized API Logs
  router.get('/status', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const seller = await getSellerSettings(serviceClient);
    const apiLogs = await fetchRecentApiLogs(serviceClient);

    if (modeInfo.isTestMode) {
      return res.json({
        shiprocketMode: modeInfo.mode,
        isTestMode: true,
        sandboxAvailable: hasOfficialShiprocketSandbox(),
        envLockedToTestMode: modeInfo.envLockedToTestMode,
        liveApisDisabled: true,
        shiprocketConfigured: isShiprocketConfigured(),
        connected: true,
        statusLabel: 'Safe Test Mode Active',
        authError: null,
        warnings: [
          'Safe Test Mode is active. Official Shiprocket API v2 does not provide a separate public sandbox; simulated TEST AWBs and TEST ONLY label PDFs are enabled while real shipments, couriers, charges, and pickups are disabled.',
        ],
        missingEnvVars: [],
        pickupLocationConfigured: Boolean(seller.pickupLocationName),
        webhookSecretConfigured: Boolean(process.env.SHIPROCKET_WEBHOOK_SECRET?.trim()),
        matchedPickupLocation: null,
        checkedAt: new Date().toISOString(),
        seller,
        pickupLocations: [],
        pickupLocationsError: null,
        apiLogs,
      });
    }

    const conn = await verifyShiprocketConnection({
      forceFreshAuth: false,
      configuredPickupName: seller.pickupLocationName,
      context: { adminId: req.userId! },
    });

    return res.json({
      shiprocketMode: modeInfo.mode,
      isTestMode: false,
      sandboxAvailable: hasOfficialShiprocketSandbox(),
      envLockedToTestMode: modeInfo.envLockedToTestMode,
      liveApisDisabled: false,
      shiprocketConfigured: isShiprocketConfigured(),
      connected: conn.connected,
      statusLabel: conn.statusLabel,
      authError: conn.error,
      warnings: conn.warnings,
      missingEnvVars: conn.missingEnvVars,
      pickupLocationConfigured: conn.pickupLocationConfigured,
      webhookSecretConfigured: conn.webhookSecretConfigured,
      matchedPickupLocation: conn.matchedPickupLocation,
      checkedAt: conn.checkedAt,
      seller,
      pickupLocations: conn.pickupLocations,
      pickupLocationsError: conn.error,
      apiLogs,
    });
  }));

  // 1a. Switch between Safe Test Mode and Live Production Mode (strictly gated)
  router.post('/mode', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const requestedMode = sanitizeText(req.body?.mode, 20).toLowerCase();
    if (requestedMode !== 'test' && requestedMode !== 'production') {
      return res.status(400).json({ error: 'Mode must be "test" or "production".' });
    }

    if (requestedMode === 'production') {
      if (isEnvLockedToShiprocketTestMode()) {
        return res.status(403).json({
          error:
            'SHIPROCKET_TEST_MODE=true is enforced in server environment variables. Production Shiprocket mode cannot be enabled from UI while locked.',
        });
      }
      if (!req.body?.confirmProduction) {
        return res.status(400).json({
          error: 'Explicit confirmation is required before enabling Production Shiprocket API calls.',
        });
      }
      if (!isShiprocketConfigured()) {
        return res.status(400).json({
          error: 'Shiprocket live credentials are not configured in server Secrets.',
        });
      }
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const seller = await getSellerSettings(serviceClient);
    const { data: existing } = await serviceClient
      .from('courier_accounts')
      .select('config_meta')
      .eq('provider', 'shiprocket')
      .maybeSingle();

    const prevMeta =
      existing?.config_meta && typeof existing.config_meta === 'object' ? existing.config_meta : {};

    await serviceClient.from('courier_accounts').upsert(
      {
        provider: 'shiprocket',
        display_name: 'Shiprocket',
        is_active: requestedMode === 'test' ? true : isShiprocketConfigured(),
        is_sandbox: requestedMode === 'test',
        pickup_location_name: seller.pickupLocationName,
        pickup_pincode: seller.pickupAddress.pincode || null,
        config_meta: {
          ...prevMeta,
          shipping_mode: requestedMode,
          mode_updated_at: new Date().toISOString(),
          mode_updated_by: req.userId!,
        },
      },
      { onConflict: 'provider' }
    );

    setRuntimeShiprocketTestMode(requestedMode === 'test');

    try {
      await serviceClient.from('admin_activity_logs').insert({
        admin_id: req.userId!,
        action: `shiprocket_mode:${requestedMode}`,
        entity_type: 'courier_accounts',
        entity_id: null,
        details: { shipping_mode: requestedMode },
        ip_address: req.ip || null,
      });
    } catch {
      // Non-fatal audit insert
    }

    return res.json({
      ok: true,
      shiprocketMode: requestedMode,
      isTestMode: requestedMode === 'test',
      sandboxAvailable: hasOfficialShiprocketSandbox(),
      envLockedToTestMode: isEnvLockedToShiprocketTestMode(),
      liveApisDisabled: requestedMode === 'test',
      message:
        requestedMode === 'test'
          ? 'Switched to Safe Test Mode. Real Shiprocket shipment creation, AWB charges, and courier pickups are disabled.'
          : 'Switched to Live Production Shiprocket Mode.',
    });
  }));

  // 1b. Explicit "Test Shiprocket Connection" endpoint (Safe Test Mode aware)
  router.post('/test-connection', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const seller = await getSellerSettings(serviceClient);

    if (modeInfo.isTestMode) {
      await logShippingApiCall({
        context: { adminId: req.userId! },
        endpoint: '/test-mode/check',
        method: 'POST',
        httpStatus: 200,
        success: true,
        requestSummary: { mode: 'test', live_api_called: false },
        responseSummary: { simulated_ready: true, sandbox_available: false },
        durationMs: 1,
      });

      const apiLogs = await fetchRecentApiLogs(serviceClient);
      return res.json({
        shiprocketMode: 'test',
        isTestMode: true,
        sandboxAvailable: false,
        envLockedToTestMode: modeInfo.envLockedToTestMode,
        liveApisDisabled: true,
        shiprocketConfigured: isShiprocketConfigured(),
        connected: true,
        statusLabel: 'Safe Test Mode Active',
        authError: null,
        warnings: [
          'Safe Test Mode verified locally without calling Shiprocket production shipment or pickup APIs. No official Shiprocket sandbox is provided on this account.',
        ],
        missingEnvVars: [],
        pickupLocationConfigured: Boolean(seller.pickupLocationName),
        webhookSecretConfigured: Boolean(process.env.SHIPROCKET_WEBHOOK_SECRET?.trim()),
        matchedPickupLocation: null,
        checkedAt: new Date().toISOString(),
        pickupLocations: [],
        apiLogs,
      });
    }

    const conn = await verifyShiprocketConnection({
      forceFreshAuth: true,
      configuredPickupName: seller.pickupLocationName,
      context: { adminId: req.userId! },
    });

    try {
      const { data: existingAcc } = await serviceClient
        .from('courier_accounts')
        .select('config_meta')
        .eq('provider', 'shiprocket')
        .maybeSingle();
      const prevMeta =
        existingAcc?.config_meta && typeof existingAcc.config_meta === 'object'
          ? existingAcc.config_meta
          : {};

      await serviceClient.from('courier_accounts').upsert(
        {
          provider: 'shiprocket',
          display_name: 'Shiprocket',
          is_active: conn.connected,
          is_sandbox: false,
          pickup_location_name: seller.pickupLocationName,
          pickup_pincode:
            seller.pickupAddress.pincode ||
            (conn.matchedPickupLocation?.pin_code ? String(conn.matchedPickupLocation.pin_code) : null),
          config_meta: { ...prevMeta, shipping_mode: 'production' },
        },
        { onConflict: 'provider' }
      );
    } catch {
      // Non-fatal metadata sync
    }

    const apiLogs = await fetchRecentApiLogs(serviceClient);

    return res.status(conn.connected ? 200 : 502).json({
      shiprocketMode: 'production',
      isTestMode: false,
      sandboxAvailable: false,
      envLockedToTestMode: modeInfo.envLockedToTestMode,
      liveApisDisabled: false,
      shiprocketConfigured: isShiprocketConfigured(),
      connected: conn.connected,
      statusLabel: conn.statusLabel,
      authError: conn.error,
      warnings: conn.warnings,
      missingEnvVars: conn.missingEnvVars,
      pickupLocationConfigured: conn.pickupLocationConfigured,
      webhookSecretConfigured: conn.webhookSecretConfigured,
      matchedPickupLocation: conn.matchedPickupLocation,
      checkedAt: conn.checkedAt,
      pickupLocations: conn.pickupLocations,
      apiLogs,
    });
  }));

  // Save Seller Pickup / Return Warehouse Details & GSTIN
  router.patch('/seller-settings', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!serviceClient || !userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);

    const p = req.body?.pickupAddress || {};
    const r = req.body?.returnAddress || {};

    const pickupLocName =
      sanitizeText(p.pickup_location_name, 80) ||
      sanitizeText(process.env.SHIPROCKET_PICKUP_LOCATION, 80) ||
      'Primary';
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

    const { data: existingAcc } = await serviceClient
      .from('courier_accounts')
      .select('config_meta')
      .eq('provider', 'shiprocket')
      .maybeSingle();
    const prevMeta =
      existingAcc?.config_meta && typeof existingAcc.config_meta === 'object'
        ? existingAcc.config_meta
        : {};

    await serviceClient.from('courier_accounts').upsert(
      {
        provider: 'shiprocket',
        display_name: 'Shiprocket',
        is_active: modeInfo.isTestMode ? true : isShiprocketConfigured(),
        is_sandbox: modeInfo.isTestMode,
        pickup_location_name: pickupLocName,
        pickup_pincode: pickupPincode || null,
        config_meta: { ...prevMeta, shipping_mode: modeInfo.mode },
      },
      { onConflict: 'provider' }
    );

    const seller = await getSellerSettings(serviceClient);
    return res.json({ seller });
  }));

  // 2. Admin Orders List (All 11 Meesho-Style + AWB Workflow Tabs + Live Counts)
  router.get('/orders', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const statusFilter = sanitizeText(req.query.status, 40);
    const paymentMethodFilter = sanitizeText(req.query.paymentMethod, 20).toLowerCase();
    const paymentStatusFilter = sanitizeText(req.query.paymentStatus, 30).toLowerCase();

    const { data, error } = await serviceClient
      .from('orders')
      .select(
        '*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)'
      )
      .order('created_at', { ascending: false })
      .limit(120);

    if (error) return res.status(400).json({ error: error.message });

    const sanitizedOrders = (data ?? []).map((o: any) =>
      hydrateOrderShipments(sanitizeOrderForClient(o))
    );
    const withInvoices = await attachGstInvoicesToOrders(serviceClient, sanitizedOrders, {
      customerView: false,
    });
    const allOrders = await attachCancellationMetaToOrders(serviceClient, withInvoices, {
      includeAuditLogs: true,
    });

    const counts: Record<string, number> = {
      new: 0,
      confirmed: 0,
      ready_to_ship: 0,
      awb_generated: 0,
      pickup_scheduled: 0,
      shipped: 0,
      in_transit: 0,
      out_for_delivery: 0,
      delivered: 0,
      rto_returns: 0,
      cancelled: 0,
    };

    const paymentSummary = {
      totalCount: allOrders.length,
      codCount: 0,
      razorpayCount: 0,
      paidCount: 0,
      pendingPaymentCount: 0,
      failedPaymentCount: 0,
      refundedCount: 0,
    };

    for (const o of allOrders) {
      if (o.status === 'rto' || o.status === 'returned') {
        counts.rto_returns += 1;
      } else if (o.status === 'ready_to_ship') {
        if (hasAssignedAwb(o)) counts.awb_generated += 1;
        else counts.ready_to_ship += 1;
      } else if (o.status in counts) {
        counts[o.status] += 1;
      }

      if (o.payment_method === 'cod') paymentSummary.codCount += 1;
      if (o.payment_method === 'razorpay') paymentSummary.razorpayCount += 1;
      if (o.payment_status === 'paid') paymentSummary.paidCount += 1;
      if (o.payment_status === 'pending') paymentSummary.pendingPaymentCount += 1;
      if (o.payment_status === 'failed') paymentSummary.failedPaymentCount += 1;
      if (o.payment_status === 'refunded' || o.payment_status === 'partially_refunded') {
        paymentSummary.refundedCount += 1;
      }
    }

    let filtered =
      !statusFilter || statusFilter === 'all'
        ? allOrders
        : statusFilter === 'rto_returns'
        ? allOrders.filter((o: any) => o.status === 'rto' || o.status === 'returned')
        : statusFilter === 'awb_generated'
        ? allOrders.filter((o: any) => o.status === 'ready_to_ship' && hasAssignedAwb(o))
        : statusFilter === 'ready_to_ship'
        ? allOrders.filter((o: any) => o.status === 'ready_to_ship' && !hasAssignedAwb(o))
        : allOrders.filter((o: any) => o.status === statusFilter);

    if (paymentMethodFilter && paymentMethodFilter !== 'all') {
      filtered = filtered.filter((o: any) => o.payment_method === paymentMethodFilter);
    }
    if (paymentStatusFilter && paymentStatusFilter !== 'all') {
      filtered = filtered.filter((o: any) => o.payment_status === paymentStatusFilter);
    }

    return res.json({ orders: filtered, counts, paymentSummary });
  }));

  // 3. Confirm Order (Verify stock + address -> Save & Move to Ready to Ship)
  router.post('/orders/:id/confirm', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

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

    // Phase 6: Generate GST tax invoice at/before dispatch (COD dispatch rule + paid prepaid fallback)
    if (order.payment_method === 'cod' || order.payment_status === 'paid') {
      try {
        await ensureGstInvoiceForOrder({
          orderId: order.id,
          triggerEvent: order.payment_method === 'cod' ? 'cod_dispatch' : 'razorpay_verified',
          allowPendingPlaceholder: true,
        });
      } catch {
        // Non-fatal if GST config or migration 007 pending
      }
    }

    const updated = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updated });
  }));

  // Admin cancel order before shipping (enforces Shiprocket pre-dispatch safety, refund safety, & idempotent stock restoration)
  router.post('/orders/:id/cancel', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const reason = sanitizeText(req.body?.reason, 220) || 'Cancelled by admin prior to dispatch';
    const notes = sanitizeText(req.body?.notes || req.body?.adminNotes, 500) || null;

    const result = await adminCancelOrderDirect({
      serviceClient,
      orderId,
      adminId: req.userId!,
      reason,
      adminNotes: notes,
      ipAddress: req.ip || null,
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({
        error: result.error || 'Unable to cancel order.',
        blockedDispatched: Boolean('blockedDispatched' in result && result.blockedDispatched),
        shiprocketFailed: Boolean('shiprocketFailed' in result && result.shiprocketFailed),
        shiprocketError: 'shiprocketError' in result ? result.shiprocketError || null : null,
      });
    }

    const updated = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({
      order: updated || result.order,
      refundRecord: result.refundRecord || null,
      stockRestoredQty: result.stockRestoredQty || 0,
      shiprocketResult: result.shiprocketResult || null,
      message: result.message,
    });
  }));

  // 4. Check Delivery Pincode Serviceability & Live Courier Charges (Safe Test Mode aware)
  router.post(
    '/orders/:id/serviceability',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const order = await fetchHydratedOrder(serviceClient, orderId);
      if (!order) return res.status(404).json({ error: 'Order not found.' });

      const seller = await getSellerSettings(serviceClient);
      const productIds = (order.order_items ?? []).map((i: any) => i.product_id);
      const { data: prodRows } = await serviceClient
        .from('products')
        .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
        .in('id', productIds);
      const metrics = computePackageMetrics(order.order_items ?? [], prodRows ?? []);
      const deliveryPostcode = String(order.address_snapshot?.pincode || '');

      if (modeInfo.isTestMode) {
        const pickupPostcode = isValidIndianPincode(seller.pickupAddress.pincode)
          ? seller.pickupAddress.pincode
          : '110001';
        if (!isValidIndianPincode(deliveryPostcode)) {
          return res.status(400).json({ error: 'Customer delivery pincode is invalid.' });
        }

        const simCouriers = buildSimulatedCouriers({
          cod: order.payment_method === 'cod',
          pickupPostcode,
          deliveryPostcode,
        });
        await logShippingApiCall({
          context: { orderId: order.id, adminId: req.userId! },
          endpoint: '/test-mode/serviceability',
          method: 'POST',
          httpStatus: 200,
          success: true,
          requestSummary: { mode: 'test', pickupPostcode, deliveryPostcode, weightKg: metrics.weightKg },
          responseSummary: { simulated: true, courierCount: simCouriers.length },
          durationMs: 1,
        });
        return res.json({
          serviceable: true,
          isTestMode: true,
          simulated: true,
          message: 'Safe Test Mode: Simulated courier options shown (₹0 shipping fee, no live API call).',
          pickupPostcode,
          deliveryPostcode,
          packageMetrics: {
            weightGrams: metrics.weightGrams,
            weightKg: metrics.weightKg,
            lengthCm: metrics.lengthCm,
            breadthCm: metrics.breadthCm,
            heightCm: metrics.heightCm,
          },
          couriers: simCouriers,
        });
      }

      if (!isShiprocketConfigured()) {
        return res.status(503).json({
          error: 'Not Connected. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in AI Studio Secrets.',
          code: 'SHIPROCKET_NOT_CONFIGURED',
        });
      }

      const pickupRes = await resolvePickupPostcode({
        seller,
        orderId: order.id,
        adminId: req.userId!,
        explicitPostcode: req.body?.pickupPincode,
      });

      if (!pickupRes.pincode && pickupRes.upstreamFailed) {
        return res.status(pickupRes.isTimeout ? 504 : 502).json({
          error:
            pickupRes.error ||
            'Unable to fetch pickup warehouse details from Shiprocket before checking courier rates.',
          diagnostic: buildDiagnostic({
            stage: 'resolve_pickup_pincode',
            upstreamStatus: pickupRes.upstreamStatus,
            upstreamBody: pickupRes.rawSnippet,
            networkCode: pickupRes.networkCode,
            isTimeout: pickupRes.isTimeout,
            orderNumber: order.order_number,
          }),
        });
      }

      const pickupPostcode = pickupRes.pincode;

      if (!isValidIndianPincode(pickupPostcode)) {
        return res.status(400).json({
          error:
            'Configure your 6-digit seller pickup pincode in Pickup & Return Address (or add a verified pickup address in Shiprocket) before checking courier rates.',
        });
      }
      if (!isValidIndianPincode(deliveryPostcode)) {
        return res.status(400).json({ error: 'Customer delivery pincode is invalid.' });
      }

      const existingShipment = getActiveShipment(order);

      const svc = await checkShiprocketServiceability({
        shiprocketOrderId: existingShipment?.provider_order_id ?? null,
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
          diagnostic: buildDiagnostic({
            stage: 'check_serviceability',
            upstreamStatus: svc.upstreamStatus,
            upstreamBody: svc.rawSnippet,
            networkCode: svc.networkCode,
            orderNumber: order.order_number,
          }),
        });
      }

      return res.json({
        serviceable: svc.serviceable,
        isTestMode: false,
        simulated: false,
        message: svc.message,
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
    })
  );

  // Helper: Create Shiprocket Order & Local Shipment Row (strict duplicate prevention & Safe Test Mode guard)
  async function ensureShiprocketShipment(params: {
    serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
    order: any;
    adminId: string;
  }): Promise<
    | { ok: true; shipment: any; alreadyExisted: boolean; pickupPostcodeHint?: string; simulated?: boolean }
    | { ok: false; status: number; error: string; diagnostic?: Record<string, unknown> }
  > {
    const modeInfo = await resolveEffectiveShiprocketMode(params.serviceClient);

    // Authoritative DB check against duplicate active shipments
    const { data: existingRows } = await params.serviceClient
      .from('shipments')
      .select('*')
      .eq('order_id', params.order.id)
      .neq('status', 'cancelled')
      .limit(1);

    const activeExisting =
      existingRows?.[0] ||
      (params.order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (activeExisting?.provider_shipment_id) {
      return {
        ok: true,
        shipment: activeExisting,
        alreadyExisted: true,
        simulated: isTestShipmentRecord(activeExisting),
      };
    }

    const seller = await getSellerSettings(params.serviceClient);
    const addr = params.order.address_snapshot || {};
    const productIds = (params.order.order_items ?? []).map((i: any) => i.product_id);
    const { data: prodRows } = await params.serviceClient
      .from('products')
      .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
      .in('id', productIds);
    const metrics = computePackageMetrics(params.order.order_items ?? [], prodRows ?? []);

    if (modeInfo.isTestMode) {
      if (!isValidIndianPincode(String(addr.pincode || ''))) {
        return {
          ok: false,
          status: 400,
          error: 'Customer delivery address is missing a valid 6-digit Indian pincode.',
        };
      }
      const testIds = buildSimulatedShippingIdentifiers(params.order.order_number);
      const testPayload = {
        test_mode: true,
        simulated: true,
        shiprocket_api_called: false,
        note: 'Simulated TEST shipment — no real Shiprocket order created or fee charged.',
        created_at: new Date().toISOString(),
      };
      const { data: insertedTest, error: insTestErr } = await insertShipmentWithSchemaFallback(
        params.serviceClient,
        {
          order_id: params.order.id,
          provider: 'shiprocket',
          provider_order_id: testIds.providerOrderId,
          provider_shipment_id: testIds.providerShipmentId,
          status: 'shipment_created',
          weight_grams: metrics.weightGrams,
          length_cm: metrics.lengthCm,
          breadth_cm: metrics.breadthCm,
          height_cm: metrics.heightCm,
          pickup_location_name: seller.pickupLocationName || 'TEST-WAREHOUSE',
          declared_value: Number(params.order.total_amount),
          cod_amount: params.order.payment_method === 'cod' ? Number(params.order.total_amount) : 0,
          raw_response: testPayload,
        }
      );

      if (insTestErr || !insertedTest) {
        return {
          ok: false,
          status: 500,
          error: insTestErr?.message || 'Unable to save simulated TEST shipment record.',
        };
      }

      await params.serviceClient.from('shipment_events').insert({
        shipment_id: insertedTest.id,
        order_id: params.order.id,
        event_status: '[TEST] Simulated Shipment Created',
        location: seller.pickupAddress.city || seller.pickupLocationName || 'Test Warehouse',
        description: `TEST ONLY simulated shipment ${testIds.providerShipmentId} created locally (no real Shiprocket order created).`,
        event_time: new Date().toISOString(),
        raw_payload: testPayload,
      });

      await logShippingApiCall({
        context: { orderId: params.order.id, shipmentId: insertedTest.id, adminId: params.adminId },
        endpoint: '/test-mode/create-shipment',
        method: 'POST',
        httpStatus: 201,
        success: true,
        requestSummary: { mode: 'test', order_number: params.order.order_number },
        responseSummary: { simulated: true, test_shipment_id: testIds.providerShipmentId },
        durationMs: 1,
      });

      return {
        ok: true,
        shipment: insertedTest,
        alreadyExisted: false,
        pickupPostcodeHint: seller.pickupAddress.pincode || '110001',
        simulated: true,
      };
    }

    if (!isShiprocketConfigured()) {
      return {
        ok: false,
        status: 503,
        error: 'Not Connected. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in AI Studio Secrets.',
      };
    }

    let pickupLocationName = seller.pickupLocationName;
    if (!pickupLocationName) {
      return {
        ok: false,
        status: 400,
        error: 'Set SHIPROCKET_PICKUP_LOCATION (e.g. home) or configure Pickup & Return Address first.',
      };
    }

    // Verify pickup location against live Shiprocket pickup addresses so casing/default mismatches don't reject order creation
    let resolvedPickupPostcode = seller.pickupAddress.pincode || '';
    const locRes = await fetchShiprocketPickupLocations({
      orderId: params.order.id,
      adminId: params.adminId,
    });
    if (!locRes.ok) {
      return {
        ok: false,
        status: locRes.isTimeout ? 504 : locRes.status === 401 || locRes.status === 403 ? 502 : 502,
        error:
          locRes.error ||
          'Unable to verify Shiprocket pickup locations before creating shipment.',
        diagnostic: buildDiagnostic({
          stage: 'verify_pickup_location',
          upstreamStatus: locRes.status,
          upstreamBody: locRes.rawSnippet,
          networkCode: locRes.networkCode,
          isTimeout: locRes.isTimeout,
          orderNumber: params.order.order_number,
        }),
      };
    }

    const srLocations = Array.isArray(locRes.locations) ? locRes.locations : [];
    if (srLocations.length === 0) {
      return {
        ok: false,
        status: 400,
        error:
          'No verified pickup warehouse addresses exist in your Shiprocket account. Add one in Shiprocket Dashboard first.',
      };
    }

    const findMatchingLoc = (nameToMatch: string | null | undefined) => {
      if (!nameToMatch) return null;
      const needle = nameToMatch.trim().toLowerCase();
      return (
        srLocations.find((l: any) => String(l.pickup_location || '').trim().toLowerCase() === needle) ||
        null
      );
    };

    const matchedLoc =
      findMatchingLoc(pickupLocationName) ||
      findMatchingLoc(seller.envPickupLocation) ||
      (pickupLocationName.toLowerCase() === 'primary'
        ? srLocations.find((l: any) => Number(l.status) === 1) || srLocations[0]
        : null);

    if (!matchedLoc) {
      const availableNames = srLocations.map((l: any) => `"${l.pickup_location}"`).join(', ');
      return {
        ok: false,
        status: 400,
        error: `Configured pickup location "${pickupLocationName}" was not found in Shiprocket. Available active locations: ${availableNames}.`,
      };
    }

    pickupLocationName = String(matchedLoc.pickup_location).trim();
    if (!isValidIndianPincode(resolvedPickupPostcode) && matchedLoc.pin_code) {
      const pinStr = String(matchedLoc.pin_code).trim();
      if (isValidIndianPincode(pinStr)) resolvedPickupPostcode = pinStr;
    }

    // Verify address completeness before calling Shiprocket
    const cleanPhone = String(addr.phone || '').replace(/\D/g, '').slice(-10);
    if (!isValidIndianPincode(String(addr.pincode || '')) || !isValidIndianPhone(cleanPhone)) {
      return {
        ok: false,
        status: 400,
        error: 'Customer address is missing a valid 10-digit Indian phone or 6-digit pincode.',
      };
    }
    const nameParts = String(addr.full_name || 'Customer').trim().split(/\s+/);
    const firstName = nameParts[0] || 'Customer';
    const lastName = nameParts.slice(1).join(' ') || firstName;

    const { data: customerProf } = await params.serviceClient
      .from('profiles')
      .select('email')
      .eq('id', params.order.user_id)
      .maybeSingle();

    const orderDate = new Date(params.order.created_at).toISOString().slice(0, 16).replace('T', ' ');
    const itemSubtotal = Number(params.order.subtotal || params.order.total_amount);

    const payload = {
      order_id: params.order.order_number,
      order_date: orderDate,
      pickup_location: pickupLocationName,
      billing_customer_name: firstName,
      billing_last_name: lastName,
      billing_address: addr.address_line1,
      billing_address_2: addr.address_line2 || addr.landmark || '',
      billing_city: addr.city,
      billing_pincode: String(addr.pincode),
      billing_state: addr.state,
      billing_country: 'India',
      billing_email: customerProf?.email || seller.supportEmail || 'orders@vexokart.in',
      billing_phone: cleanPhone,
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
      sub_total: itemSubtotal,
      length: metrics.lengthCm,
      breadth: metrics.breadthCm,
      height: metrics.heightCm,
      weight: metrics.weightKg,
    };

    const createRes = await createShiprocketOrder({
      payload,
      context: { orderId: params.order.id, adminId: params.adminId },
    });

    const parsedCreate = parseShiprocketCreateOrderResponse(createRes);
    if (parsedCreate.ok === false) {
      return {
        ok: false,
        status: createRes.isTimeout ? 504 : 502,
        error:
          parsedCreate.error ||
          `Shiprocket rejected shipment creation. Verify pickup location "${pickupLocationName}" exists and KYC/API access is active in Shiprocket.`,
        diagnostic: buildDiagnostic({
          stage: 'create_order',
          upstreamStatus: createRes.status,
          upstreamBody: createRes.rawSnippet || extractShiprocketSafeSnippet(createRes.data),
          networkCode: createRes.networkCode,
          isTimeout: createRes.isTimeout,
          orderNumber: params.order.order_number,
        }),
      };
    }

    const shipmentRowPayload: Record<string, unknown> = {
      order_id: params.order.id,
      provider: 'shiprocket',
      provider_order_id: parsedCreate.orderId,
      provider_shipment_id: parsedCreate.shipmentId,
      courier_company_id: parsedCreate.courierCompanyId,
      courier_name: parsedCreate.courierName,
      awb_code: parsedCreate.awbCode,
      status: parsedCreate.awbCode ? 'awb_assigned' : 'shipment_created',
      weight_grams: metrics.weightGrams,
      length_cm: metrics.lengthCm,
      breadth_cm: metrics.breadthCm,
      height_cm: metrics.heightCm,
      pickup_location_name: pickupLocationName,
      declared_value: Number(params.order.total_amount),
      cod_amount: params.order.payment_method === 'cod' ? Number(params.order.total_amount) : 0,
      raw_response: createRes.data,
    };

    const { data: inserted, error: insErr } = await insertShipmentWithSchemaFallback(
      params.serviceClient,
      shipmentRowPayload
    );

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
      event_status: parsedCreate.awbCode ? 'Shipment Created & AWB Assigned' : 'Shipment Created',
      location: seller.pickupAddress.city || pickupLocationName,
      description: `Shiprocket Order #${parsedCreate.orderId} / Shipment #${parsedCreate.shipmentId} created${
        parsedCreate.awbCode ? ` (AWB: ${parsedCreate.awbCode})` : ''
      }.`,
      event_time: new Date().toISOString(),
    });

    return {
      ok: true,
      shipment: inserted,
      alreadyExisted: false,
      pickupPostcodeHint: resolvedPickupPostcode || undefined,
    };
  }

  // 5. Create Shipment in Shiprocket (without duplicate booking)
  router.post(
    '/orders/:id/create-shipment',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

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

        const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
        const result = await ensureShiprocketShipment({
          serviceClient,
          order,
          adminId: req.userId!,
        });

        if (result.ok === false) {
          return res.status(result.status).json({
            error: result.error,
            diagnostic: buildDiagnostic({ stage: 'create_shipment', orderNumber: order.order_number }),
          });
        }

        if (order.payment_method === 'cod' || order.payment_status === 'paid') {
          try {
            await ensureGstInvoiceForOrder({
              orderId: order.id,
              triggerEvent: order.payment_method === 'cod' ? 'cod_dispatch' : 'razorpay_verified',
              allowPendingPlaceholder: true,
            });
          } catch {
            // Non-fatal
          }
        }

        const updated = await fetchHydratedOrder(serviceClient, orderId);
        const simulated = Boolean(result.simulated || isTestShipmentRecord(result.shipment));
        return res.status(result.alreadyExisted ? 200 : 201).json({
          order: updated,
          shipment: result.shipment,
          duplicatePrevented: result.alreadyExisted,
          isTestMode: modeInfo.isTestMode || simulated,
          simulated,
          shiprocketMode: modeInfo.mode,
        });
      } catch (err: any) {
        console.error('[Create Shipment Error]', err);
        return res.status(500).json({
          error: err?.message || 'Unexpected error creating shipment with Shiprocket.',
          diagnostic: buildDiagnostic({
            stage: 'create_shipment',
            networkCode: err?.cause?.code || err?.code || null,
          }),
        });
      } finally {
        IN_FLIGHT_SHIPMENT_LOCKS.delete(orderId);
      }
    })
  );

  // 6. Generate Real AWB + Automatically Fetch Official Shipping Label PDF
  router.post(
    '/orders/:id/generate-awb',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

      const requestedCourierId = parsePositiveInt(req.body?.courierCompanyId);

      if (IN_FLIGHT_SHIPMENT_LOCKS.get(orderId)) {
        return res.status(409).json({ error: 'AWB generation already in progress for this order.' });
      }
      IN_FLIGHT_SHIPMENT_LOCKS.set(orderId, true);

      let stage = 'validate_order';
      let currentShipmentId: number | null = null;
      let currentCourierId: number | null = requestedCourierId;
      let currentCourierName: string | null = null;
      let currentOrderNumber: string | null = null;

      try {
        const serviceClient = createServiceSupabaseClient();
        if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

        const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
        const order = await fetchHydratedOrder(serviceClient, orderId);
        if (!order) return res.status(404).json({ error: 'Order not found.' });
        currentOrderNumber = order.order_number || null;

        if (!['confirmed', 'ready_to_ship'].includes(order.status)) {
          return res.status(400).json({ error: 'Order must be Ready to Ship before generating an AWB.' });
        }

        // 1. Verify valid shipment_id exists (creates simulated TEST shipment if Safe Test Mode is active)
        stage = 'ensure_shipment';
        const ensureRes = await ensureShiprocketShipment({
          serviceClient,
          order,
          adminId: req.userId!,
        });
        if (ensureRes.ok === false) {
          return res.status(ensureRes.status).json({
            error: ensureRes.error,
            diagnostic: buildDiagnostic({ stage, orderNumber: currentOrderNumber }),
          });
        }

        const shipment = ensureRes.shipment;
        const shipmentIsSimulated = modeInfo.isTestMode || isTestShipmentRecord(shipment);
        currentShipmentId = parsePositiveInt(shipment?.provider_shipment_id);
        if (!shipmentIsSimulated && !currentShipmentId) {
          return res.status(502).json({
            error: `Shiprocket shipment_id is invalid or missing ("${String(
              shipment?.provider_shipment_id ?? 'empty'
            )}"). Sync or recreate the shipment first.`,
            diagnostic: buildDiagnostic({
              stage,
              shipmentId: shipment?.provider_shipment_id ?? null,
              orderNumber: currentOrderNumber,
            }),
          });
        }
        if (shipmentIsSimulated && !String(shipment?.provider_shipment_id || '').trim()) {
          return res.status(500).json({ error: 'Simulated shipment ID is missing.' });
        }

        // Helper to save AWB & prepare either Safe Test Mode sample label or official Shiprocket label
        const finalizeAwbAndFetchLabel = async (params: {
          targetShipment: any;
          awbCode: string;
          courierCompanyId: number | null;
          courierName: string;
          rawResponse: any;
          duplicatePrevented: boolean;
          isSimulated?: boolean;
        }) => {
          const isSim = Boolean(params.isSimulated || modeInfo.isTestMode || isTestShipmentRecord(params.targetShipment));
          let savedShipment = params.targetShipment;
          if (!savedShipment.awb_code) {
            stage = 'save_awb_db';
            const prevMetrics =
              savedShipment?.raw_response && typeof savedShipment.raw_response === 'object'
                ? savedShipment.raw_response.package_metrics
                : undefined;
            const mergedRaw =
              params.rawResponse && typeof params.rawResponse === 'object'
                ? {
                    ...params.rawResponse,
                    ...(prevMetrics ? { package_metrics: prevMetrics } : {}),
                  }
                : prevMetrics
                  ? { payload: params.rawResponse, package_metrics: prevMetrics }
                  : params.rawResponse;

            const { data: updatedShipment, error: updErr } = await serviceClient
              .from('shipments')
              .update({
                awb_code: params.awbCode,
                courier_company_id: params.courierCompanyId,
                courier_name: params.courierName,
                status: 'awb_assigned',
                raw_response: mergedRaw,
              })
              .eq('id', savedShipment.id)
              .select('*')
              .single();

            if (updErr || !updatedShipment) {
              return res.status(400).json({
                error: updErr?.message || 'Failed to save AWB in database.',
                diagnostic: buildDiagnostic({
                  stage,
                  shipmentId: currentShipmentId ?? savedShipment.provider_shipment_id ?? null,
                  courierId: params.courierCompanyId,
                  courierName: params.courierName,
                  orderNumber: currentOrderNumber,
                }),
              });
            }
            savedShipment = hydrateShipmentOptionalFields(updatedShipment);

            try {
              await serviceClient.from('shipment_events').insert({
                shipment_id: savedShipment.id,
                order_id: order.id,
                event_status: isSim ? '[TEST] AWB Assigned' : 'AWB Assigned',
                description: isSim
                  ? `[TEST ONLY] Simulated AWB ${params.awbCode} assigned locally via ${params.courierName} (no live courier booking or fee).`
                  : `AWB ${params.awbCode} assigned via ${params.courierName}.`,
                event_time: new Date().toISOString(),
                raw_payload: params.rawResponse,
              });
            } catch {
              // Non-fatal event insert
            }
          }

          if (order.payment_method === 'cod' || order.payment_status === 'paid') {
            try {
              await ensureGstInvoiceForOrder({
                orderId: order.id,
                triggerEvent: order.payment_method === 'cod' ? 'cod_dispatch' : 'razorpay_verified',
                allowPendingPlaceholder: true,
              });
            } catch {
              // Non-fatal
            }
          }

          stage = 'generate_label';
          const existingLabel = getActiveLabelForShipment(order, savedShipment.id, 'label_url');
          let labelUrl: string | null = isSim
            ? existingLabel?.label_url || null
            : existingLabel?.label_url || null;
          let labelGenerated = Boolean(labelUrl);
          let labelError: string | null = null;

          if (!labelUrl || (isSim && !String(labelUrl).startsWith('test://'))) {
            try {
              const labelAttempt = await generateAndSaveShiprocketLabel({
                serviceClient,
                order,
                shipment: savedShipment,
                adminId: req.userId!,
                isTestMode: isSim,
              });
              if (labelAttempt.ok) {
                labelUrl = labelAttempt.labelUrl;
                labelGenerated = true;
              } else {
                labelError = labelAttempt.error;
              }
            } catch (lblErr: any) {
              labelError = lblErr?.message || 'Label generation failed after AWB assignment.';
            }
          }

          stage = 'refresh_order';
          let updatedOrder = order;
          try {
            const refreshed = await fetchHydratedOrder(serviceClient, orderId);
            if (refreshed) updatedOrder = refreshed;
          } catch {
            // Preserve success response even if re-hydration read fails transiently
          }

          return res.json({
            order: updatedOrder,
            shipment: savedShipment,
            labelUrl,
            labelGenerated,
            labelError,
            duplicatePrevented: params.duplicatePrevented,
            isTestMode: modeInfo.isTestMode || isSim,
            simulated: isSim,
            shiprocketMode: modeInfo.mode,
          });
        };

        // 2a. Duplicate AWB guard: if already in DB, never re-assign; ensure label is prepared
        if (shipment.awb_code) {
          return await finalizeAwbAndFetchLabel({
            targetShipment: shipment,
            awbCode: String(shipment.awb_code).trim(),
            courierCompanyId: shipment.courier_company_id ?? null,
            courierName: shipment.courier_name || (shipmentIsSimulated ? '[TEST] Simulated Courier' : 'Courier Partner'),
            rawResponse: shipment.raw_response,
            duplicatePrevented: true,
            isSimulated: shipmentIsSimulated,
          });
        }

        // 2b-SAFE: When Safe Test Mode is active, simulate courier selection & TEST AWB locally (ZERO live API calls)
        if (modeInfo.isTestMode || shipmentIsSimulated) {
          const seller = await getSellerSettings(serviceClient);
          const simCouriers = buildSimulatedCouriers({
            cod: order.payment_method === 'cod',
            pickupPostcode: seller.pickupAddress.pincode || '110001',
            deliveryPostcode: String(order.address_snapshot?.pincode || '110001'),
          });
          const targetCourierId = requestedCourierId || parsePositiveInt(shipment.courier_company_id);
          const chosenCourier =
            (targetCourierId ? simCouriers.find((c) => c.courier_company_id === targetCourierId) : undefined) ||
            simCouriers[0];

          const testIds = buildSimulatedShippingIdentifiers(order.order_number);
          const testRawPayload = {
            test_mode: true,
            simulated: true,
            shiprocket_api_called: false,
            note: 'Simulated TEST AWB — no live Shiprocket AWB generated or fee charged.',
            courier_company_id: chosenCourier.courier_company_id,
            courier_name: chosenCourier.courier_name,
            awb_code: testIds.awbCode,
            assigned_at: new Date().toISOString(),
          };

          await logShippingApiCall({
            context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
            endpoint: '/test-mode/assign-awb',
            method: 'POST',
            httpStatus: 200,
            success: true,
            requestSummary: {
              mode: 'test',
              simulated: true,
              shipment_id: shipment.provider_shipment_id,
              courier_id: chosenCourier.courier_company_id,
            },
            responseSummary: {
              simulated: true,
              awb_code: testIds.awbCode,
              courier_name: chosenCourier.courier_name,
            },
            durationMs: 1,
          });

          return await finalizeAwbAndFetchLabel({
            targetShipment: shipment,
            awbCode: testIds.awbCode,
            courierCompanyId: chosenCourier.courier_company_id,
            courierName: chosenCourier.courier_name,
            rawResponse: testRawPayload,
            duplicatePrevented: false,
            isSimulated: true,
          });
        }

        // 2b. Check Shiprocket's live order state before assigning (prevents duplicate AWB on existing Shiprocket shipments)
        let liveLookupWarning: string | null = null;
        if (shipment.provider_order_id) {
          stage = 'sync_live_shiprocket_order';
          const liveSrOrder = await fetchShiprocketOrderById({
            shiprocketOrderId: shipment.provider_order_id,
            context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
          });

          if (liveSrOrder.ok && liveSrOrder.awbCode) {
            if (liveSrOrder.labelUrl) {
              try {
                await upsertShippingLabelUrl({
                  serviceClient,
                  order,
                  shipment,
                  labelUrl: liveSrOrder.labelUrl,
                });
              } catch {
                // Non-fatal
              }
            }
            return await finalizeAwbAndFetchLabel({
              targetShipment: shipment,
              awbCode: liveSrOrder.awbCode,
              courierCompanyId: liveSrOrder.courierCompanyId || shipment.courier_company_id || null,
              courierName: liveSrOrder.courierName || shipment.courier_name || 'Courier Partner',
              rawResponse: liveSrOrder.raw,
              duplicatePrevented: true,
            });
          }

          if (liveSrOrder.ok && !liveSrOrder.awbCode) {
            if (liveSrOrder.status && /cancel/i.test(liveSrOrder.status)) {
              return res.status(422).json({
                error: `Shiprocket order #${shipment.provider_order_id} has status "${liveSrOrder.status}" in Shiprocket and cannot be assigned an AWB.`,
                diagnostic: buildDiagnostic({
                  stage,
                  upstreamStatus: liveSrOrder.statusCode,
                  shipmentId: currentShipmentId,
                  orderNumber: currentOrderNumber,
                }),
              });
            }
            const liveShipmentIdNum = parsePositiveInt(liveSrOrder.shipmentId);
            if (liveShipmentIdNum && liveShipmentIdNum !== currentShipmentId) {
              currentShipmentId = liveShipmentIdNum;
              shipment.provider_shipment_id = String(liveShipmentIdNum);
              try {
                await serviceClient
                  .from('shipments')
                  .update({ provider_shipment_id: String(liveShipmentIdNum) })
                  .eq('id', shipment.id);
              } catch {
                // Non-fatal DB sync
              }
            }
          }

          if (!liveSrOrder.ok) {
            // Surface hard authentication failures right away; non-auth lookup timeouts shouldn't block assigning
            if (liveSrOrder.statusCode === 401 || liveSrOrder.statusCode === 403) {
              return res.status(502).json({
                error: liveSrOrder.error || 'Shiprocket authentication error while checking order status.',
                diagnostic: buildDiagnostic({
                  stage,
                  upstreamStatus: liveSrOrder.statusCode,
                  upstreamBody: liveSrOrder.rawSnippet,
                  networkCode: liveSrOrder.networkCode,
                  shipmentId: currentShipmentId,
                  orderNumber: currentOrderNumber,
                }),
              });
            }
            liveLookupWarning = liveSrOrder.error || null;
          }
        }

        // 3. Resolve an actual available courier_id from Shiprocket serviceability if not selected explicitly
        let resolvedCourierId =
          requestedCourierId || parsePositiveInt(shipment.courier_company_id) || null;
        let resolvedCourierName = shipment.courier_name || null;

        if (!resolvedCourierId) {
          stage = 'resolve_pickup_pincode';
          const seller = await getSellerSettings(serviceClient);
          const pickupRes = await resolvePickupPostcode({
            seller,
            orderId: order.id,
            adminId: req.userId!,
          });
          const pickupPostcode = pickupRes.pincode;
          const deliveryPostcode = String(order.address_snapshot?.pincode || '');

          if (!isValidIndianPincode(pickupPostcode) && pickupRes.upstreamFailed) {
            return res.status(pickupRes.isTimeout ? 504 : 502).json({
              error:
                pickupRes.error ||
                'Unable to fetch pickup location pincode from Shiprocket before AWB assignment.',
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: pickupRes.upstreamStatus,
                upstreamBody: pickupRes.rawSnippet,
                networkCode: pickupRes.networkCode,
                isTimeout: pickupRes.isTimeout,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
                warning: liveLookupWarning,
              }),
            });
          }

          if (!isValidIndianPincode(pickupPostcode)) {
            return res.status(400).json({
              error:
                'Configure your 6-digit seller pickup pincode before assigning a courier and generating AWB.',
              diagnostic: buildDiagnostic({
                stage,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
              }),
            });
          }
          if (!isValidIndianPincode(deliveryPostcode)) {
            return res.status(400).json({
              error: 'Customer delivery pincode is invalid.',
              diagnostic: buildDiagnostic({
                stage,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
              }),
            });
          }

          stage = 'check_serviceability';
          const productIds = (order.order_items ?? []).map((i: any) => i.product_id);
          const { data: prodRows } = await serviceClient
            .from('products')
            .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
            .in('id', productIds);
          const metrics = computePackageMetrics(order.order_items ?? [], prodRows ?? []);

          const svc = await checkShiprocketServiceability({
            shiprocketOrderId: shipment.provider_order_id,
            pickupPostcode,
            deliveryPostcode,
            weightKg: metrics.weightKg,
            cod: order.payment_method === 'cod',
            declaredValue: Number(order.total_amount),
            lengthCm: metrics.lengthCm,
            breadthCm: metrics.breadthCm,
            heightCm: metrics.heightCm,
            context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
          });

          if (!svc.ok) {
            return res.status(502).json({
              error: svc.error || 'Unable to check available couriers from Shiprocket before AWB assignment.',
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: svc.upstreamStatus,
                upstreamBody: svc.rawSnippet,
                networkCode: svc.networkCode,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
                warning: liveLookupWarning,
              }),
            });
          }
          if (!svc.serviceable || svc.couriers.length === 0) {
            return res.status(422).json({
              error:
                svc.message ||
                `No serviceable courier partner available between ${pickupPostcode} and ${deliveryPostcode}.`,
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: svc.upstreamStatus,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
                warning: liveLookupWarning,
              }),
            });
          }

          const chosenCourier =
            svc.couriers.find((c) => c.courier_company_id === svc.recommendedCourierId) ||
            svc.couriers[0];
          resolvedCourierId = chosenCourier.courier_company_id;
          resolvedCourierName = chosenCourier.courier_name;
        }

        currentCourierId = resolvedCourierId;
        currentCourierName = resolvedCourierName;

        if (!resolvedCourierId || !Number.isInteger(resolvedCourierId) || resolvedCourierId <= 0) {
          return res.status(400).json({
            error:
              'Could not determine a valid courier_id for AWB assignment. Check Serviceability & Rates first.',
            diagnostic: buildDiagnostic({
              stage: 'validate_courier',
              shipmentId: currentShipmentId,
              orderNumber: currentOrderNumber,
            }),
          });
        }

        // 4. Call official Shiprocket AWB assignment API with shipment_id + courier_id
        if (!currentShipmentId) {
          return res.status(400).json({ error: 'Numeric Shiprocket shipment_id is required for production AWB assignment.' });
        }
        stage = 'assign_awb';
        const awbRes = await assignShiprocketAwb({
          shipmentId: currentShipmentId,
          courierId: resolvedCourierId,
          context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
        });

        // 5. Verify response body strictly (HTTP 200 alone is never enough)
        const parsedAwb = parseShiprocketAwbResponse(awbRes);
        if (parsedAwb.ok === false) {
          if (parsedAwb.alreadyAssignedHint && shipment.provider_order_id) {
            const syncedOrder = await fetchShiprocketOrderById({
              shiprocketOrderId: shipment.provider_order_id,
              context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
            });
            if (syncedOrder.ok && syncedOrder.awbCode) {
              return await finalizeAwbAndFetchLabel({
                targetShipment: shipment,
                awbCode: syncedOrder.awbCode,
                courierCompanyId: syncedOrder.courierCompanyId || resolvedCourierId,
                courierName: syncedOrder.courierName || resolvedCourierName || 'Courier Partner',
                rawResponse: syncedOrder.raw,
                duplicatePrevented: true,
              });
            }
          }

          const upstreamErrStatus = awbRes.isTimeout
            ? 504
            : awbRes.status === 400 || awbRes.status === 404 || awbRes.status === 422
            ? awbRes.status
            : 502;
          return res.status(upstreamErrStatus).json({
            error: parsedAwb.error,
            diagnostic: buildDiagnostic({
              stage,
              upstreamStatus: awbRes.status,
              upstreamBody: awbRes.rawSnippet || extractShiprocketSafeSnippet(awbRes.data),
              networkCode: awbRes.networkCode,
              isTimeout: awbRes.isTimeout,
              shipmentId: currentShipmentId,
              courierId: resolvedCourierId,
              courierName: resolvedCourierName,
              orderNumber: currentOrderNumber,
              warning: liveLookupWarning,
            }),
          });
        }

        return await finalizeAwbAndFetchLabel({
          targetShipment: shipment,
          awbCode: parsedAwb.awbCode,
          courierCompanyId: parsedAwb.courierCompanyId || resolvedCourierId,
          courierName: parsedAwb.courierName || resolvedCourierName || 'Courier Partner',
          rawResponse: awbRes.data,
          duplicatePrevented: false,
        });
      } catch (err: any) {
        console.error(`[Generate AWB Uncaught Error at stage=${stage}]`, err);
        if (res.headersSent) return;
        return res.status(500).json({
          error: err?.message || `Unexpected server error during AWB assignment (${stage}).`,
          diagnostic: buildDiagnostic({
            stage,
            networkCode: err?.cause?.code || err?.code || null,
            shipmentId: currentShipmentId,
            courierId: currentCourierId,
            courierName: currentCourierName,
            orderNumber: currentOrderNumber,
          }),
        });
      } finally {
        IN_FLIGHT_SHIPMENT_LOCKS.delete(orderId);
      }
    })
  );

  // 6.1 COMPLETE MEESHO-STYLE ONE-CLICK SHIPROCKET WORKFLOW
  // Executes idempotently: Create Shiprocket Order -> Courier Serviceability -> Assign Real AWB -> Generate Label PDF -> Request Pickup
  router.post(
    '/orders/:id/one-click-ship',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

      const requestedCourierId = parsePositiveInt(req.body?.courierCompanyId);
      const rawPickupDate = sanitizeText(req.body?.pickupDate, 20);
      const pickupDate = /^\d{4}-\d{2}-\d{2}$/.test(rawPickupDate) ? rawPickupDate : undefined;

      if (IN_FLIGHT_SHIPMENT_LOCKS.get(orderId)) {
        return res.status(409).json({ error: 'Shipping workflow already in progress for this order.' });
      }
      IN_FLIGHT_SHIPMENT_LOCKS.set(orderId, true);

      let stage = 'validate_order';
      let currentShipmentId: number | null = null;
      let currentCourierId: number | null = requestedCourierId;
      let currentCourierName: string | null = null;
      let currentOrderNumber: string | null = null;

      const steps = {
        shiprocketOrderCreated: {
          status: 'pending' as 'pending' | 'completed' | 'skipped' | 'failed',
          detail: 'Waiting to create or reuse Shiprocket order',
          orderId: null as string | null,
          shipmentId: null as string | null,
          reused: false,
        },
        courierAssigned: {
          status: 'pending' as 'pending' | 'completed' | 'skipped' | 'failed',
          detail: 'Waiting for serviceability & courier selection',
          courierId: null as number | null,
          courierName: null as string | null,
        },
        awbGenerated: {
          status: 'pending' as 'pending' | 'completed' | 'skipped' | 'failed',
          detail: 'Waiting for real Shiprocket AWB assignment',
          awbCode: null as string | null,
          reused: false,
        },
        shippingLabelGenerated: {
          status: 'pending' as 'pending' | 'completed' | 'skipped' | 'failed',
          detail: 'Waiting for official Shiprocket shipping label PDF',
          labelUrl: null as string | null,
          reused: false,
        },
        pickupRequested: {
          status: 'pending' as 'pending' | 'completed' | 'skipped' | 'failed',
          detail: 'Waiting to request courier pickup',
        },
        pickupConfirmed: {
          status: 'pending' as 'pending' | 'completed' | 'skipped' | 'failed',
          detail: 'Waiting for Shiprocket pickup confirmation',
          pickupToken: null as string | null,
          scheduledDate: null as string | null,
        },
      };

      try {
        const serviceClient = createServiceSupabaseClient();
        if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

        const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
        let order = await fetchHydratedOrder(serviceClient, orderId);
        if (!order) return res.status(404).json({ error: 'Order not found.' });
        currentOrderNumber = order.order_number || null;

        if (!['confirmed', 'ready_to_ship', 'pickup_scheduled'].includes(order.status)) {
          return res.status(400).json({
            error:
              order.status === 'new'
                ? 'Confirm the order into Ready to Ship before running Shiprocket dispatch.'
                : `Order ${order.order_number} is in "${order.status.replace(/_/g, ' ')}" stage and cannot be dispatched from here.`,
          });
        }

        if (order.payment_method === 'razorpay' && order.payment_status !== 'paid') {
          return res.status(400).json({
            error: 'Online Razorpay payment is not verified as Paid yet. Verify payment before shipping.',
          });
        }

        const buildPayload = async (params: {
          httpStatus?: number;
          partialSuccess: boolean;
          failedStep:
            | 'create_order'
            | 'serviceability'
            | 'assign_awb'
            | 'generate_label'
            | 'request_pickup'
            | null;
          error: string | null;
          diagnostic?: Record<string, unknown> | null;
          shipment?: any;
          labelUrl?: string | null;
          pickupRequest?: any;
          canRetryLabel?: boolean;
          canRetryPickup?: boolean;
        }) => {
          let refreshedOrder = order;
          try {
            const latest = await fetchHydratedOrder(serviceClient, orderId);
            if (latest) refreshedOrder = latest;
          } catch {
            // Preserve current order snapshot if re-read fails transiently
          }

          const finalShipment = params.shipment ?? getActiveShipment(refreshedOrder);
          const isSim = modeInfo.isTestMode || isTestShipmentRecord(finalShipment);

          return res.status(params.httpStatus ?? 200).json({
            order: refreshedOrder,
            shipment: finalShipment,
            labelUrl: params.labelUrl ?? null,
            pickupRequest: params.pickupRequest ?? null,
            partialSuccess: params.partialSuccess,
            failedStep: params.failedStep,
            error: params.error,
            diagnostic: params.diagnostic ?? null,
            canRetryLabel: Boolean(params.canRetryLabel),
            canRetryPickup: Boolean(params.canRetryPickup),
            labelReady: Boolean(params.labelUrl),
            isTestMode: isSim,
            simulated: isSim,
            shiprocketMode: modeInfo.mode,
            steps,
          });
        };

        // ─── STEP 1: CREATE OR REUSE SHIPMENT (SAFE TEST MODE AWARE) ─────────────
        stage = 'create_order';
        const ensureRes = await ensureShiprocketShipment({
          serviceClient,
          order,
          adminId: req.userId!,
        });
        if (ensureRes.ok === false) {
          steps.shiprocketOrderCreated = {
            status: 'failed',
            detail: ensureRes.error,
            orderId: null,
            shipmentId: null,
            reused: false,
          };
          return await buildPayload({
            httpStatus: ensureRes.status,
            partialSuccess: false,
            failedStep: 'create_order',
            error: ensureRes.error,
            diagnostic:
              ensureRes.diagnostic ||
              buildDiagnostic({ stage, orderNumber: currentOrderNumber }),
          });
        }

        let shipment = ensureRes.shipment;
        const shipmentIsSimulated = modeInfo.isTestMode || isTestShipmentRecord(shipment);
        const rawShipmentId = String(shipment?.provider_shipment_id || '').trim();
        currentShipmentId = parsePositiveInt(rawShipmentId);

        if (!shipmentIsSimulated && !currentShipmentId) {
          const msg = `Shiprocket shipment_id is invalid or missing ("${rawShipmentId || 'empty'}").`;
          steps.shiprocketOrderCreated = {
            status: 'failed',
            detail: msg,
            orderId: shipment?.provider_order_id ?? null,
            shipmentId: null,
            reused: ensureRes.alreadyExisted,
          };
          return await buildPayload({
            httpStatus: 502,
            partialSuccess: false,
            failedStep: 'create_order',
            error: msg,
            diagnostic: buildDiagnostic({ stage, orderNumber: currentOrderNumber }),
          });
        }

        if (shipmentIsSimulated && !rawShipmentId) {
          return await buildPayload({
            httpStatus: 500,
            partialSuccess: false,
            failedStep: 'create_order',
            error: 'Simulated shipment ID is missing.',
          });
        }

        steps.shiprocketOrderCreated = {
          status: 'completed',
          detail: shipmentIsSimulated
            ? ensureRes.alreadyExisted
              ? `[TEST] Reused simulated shipment ${rawShipmentId}`
              : `[TEST] Created simulated shipment ${rawShipmentId} (no real Shiprocket order)`
            : ensureRes.alreadyExisted
            ? `Reused Shiprocket Order #${shipment.provider_order_id || '—'} / Shipment #${currentShipmentId}`
            : `Created Shiprocket Order #${shipment.provider_order_id} / Shipment #${currentShipmentId}`,
          orderId: shipment.provider_order_id ?? null,
          shipmentId: shipmentIsSimulated ? rawShipmentId : String(currentShipmentId),
          reused: ensureRes.alreadyExisted,
        };

        // ─── SAFE TEST MODE SHORT-CIRCUIT (ZERO LIVE SHIPROCKET API CALLS) ─────
        if (shipmentIsSimulated) {
          const seller = await getSellerSettings(serviceClient);
          const pickupPin = isValidIndianPincode(seller.pickupAddress.pincode)
            ? seller.pickupAddress.pincode
            : '110001';
          const deliveryPin = String(order.address_snapshot?.pincode || '110001');

          if (shipment.awb_code) {
            currentCourierId = parsePositiveInt(shipment.courier_company_id);
            currentCourierName = shipment.courier_name || '[TEST] Simulated Express Courier';
            steps.courierAssigned = {
              status: 'completed',
              detail: `${currentCourierName} · ₹0 (Simulated)`,
              courierId: currentCourierId,
              courierName: currentCourierName,
            };
            steps.awbGenerated = {
              status: 'completed',
              detail: `[TEST] Reused simulated AWB ${shipment.awb_code}`,
              awbCode: String(shipment.awb_code),
              reused: true,
            };
          } else {
            const simCouriers = buildSimulatedCouriers({
              cod: order.payment_method === 'cod',
              pickupPostcode: pickupPin,
              deliveryPostcode: deliveryPin,
            });
            const chosen =
              (requestedCourierId
                ? simCouriers.find((c) => c.courier_company_id === requestedCourierId)
                : undefined) || simCouriers[0];

            currentCourierId = chosen.courier_company_id;
            currentCourierName = chosen.courier_name;
            steps.courierAssigned = {
              status: 'completed',
              detail: `${chosen.courier_name} · ₹0 (${pickupPin} → ${deliveryPin})`,
              courierId: chosen.courier_company_id,
              courierName: chosen.courier_name,
            };

            const testIds = buildSimulatedShippingIdentifiers(order.order_number);
            const prevMetrics =
              shipment?.raw_response && typeof shipment.raw_response === 'object'
                ? shipment.raw_response.package_metrics
                : undefined;
            const testAwbPayload = {
              test_mode: true,
              simulated: true,
              shiprocket_api_called: false,
              note: 'Simulated TEST AWB via Safe Test Mode — no live courier booked or charged.',
              courier_company_id: chosen.courier_company_id,
              courier_name: chosen.courier_name,
              awb_code: testIds.awbCode,
              assigned_at: new Date().toISOString(),
              ...(prevMetrics ? { package_metrics: prevMetrics } : {}),
            };

            const { data: savedSimShipment, error: simUpdErr } = await serviceClient
              .from('shipments')
              .update({
                awb_code: testIds.awbCode,
                courier_company_id: chosen.courier_company_id,
                courier_name: chosen.courier_name,
                status: 'awb_assigned',
                raw_response: testAwbPayload,
              })
              .eq('id', shipment.id)
              .select('*')
              .single();

            if (simUpdErr || !savedSimShipment) {
              return await buildPayload({
                httpStatus: 500,
                partialSuccess: false,
                failedStep: 'assign_awb',
                error: simUpdErr?.message || 'Failed to save simulated TEST AWB.',
                shipment,
              });
            }

            shipment = hydrateShipmentOptionalFields(savedSimShipment);
            if (order.status === 'confirmed') {
              try {
                await serviceClient
                  .from('orders')
                  .update({ status: 'ready_to_ship' })
                  .eq('id', order.id);
                order.status = 'ready_to_ship';
              } catch {
                // Non-fatal status transition
              }
            }

            steps.awbGenerated = {
              status: 'completed',
              detail: `[TEST] Simulated AWB ${testIds.awbCode} generated via ${chosen.courier_name}`,
              awbCode: testIds.awbCode,
              reused: false,
            };

            try {
              await serviceClient.from('shipment_events').insert({
                shipment_id: shipment.id,
                order_id: order.id,
                event_status: '[TEST] AWB Assigned',
                description: `[TEST ONLY] Simulated AWB ${testIds.awbCode} assigned locally via ${chosen.courier_name}.`,
                event_time: new Date().toISOString(),
                raw_payload: testAwbPayload,
              });
            } catch {
              // Non-fatal
            }

            await logShippingApiCall({
              context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
              endpoint: '/test-mode/one-click-ship',
              method: 'POST',
              httpStatus: 200,
              success: true,
              requestSummary: { mode: 'test', simulated: true, order_number: order.order_number },
              responseSummary: {
                simulated: true,
                awb_code: testIds.awbCode,
                pickup_skipped: true,
              },
              durationMs: 1,
            });
          }

          if (order.payment_method === 'cod' || order.payment_status === 'paid') {
            try {
              await ensureGstInvoiceForOrder({
                orderId: order.id,
                triggerEvent: order.payment_method === 'cod' ? 'cod_dispatch' : 'razorpay_verified',
                allowPendingPlaceholder: true,
              });
            } catch {
              // Non-fatal GST hook
            }
          }

          const existingSimLabel = getActiveLabelForShipment(order, shipment.id, 'label_url');
          let simLabelUrl = existingSimLabel?.label_url || null;
          if (!simLabelUrl || !String(simLabelUrl).startsWith('test://') || req.body?.forceRefreshLabel) {
            const simLabelRes = await generateAndSaveShiprocketLabel({
              serviceClient,
              order,
              shipment,
              adminId: req.userId!,
              incrementReprint: Boolean(existingSimLabel?.label_url),
              isTestMode: true,
            });
            if (simLabelRes.ok) {
              simLabelUrl = simLabelRes.labelUrl;
            }
          }

          steps.shippingLabelGenerated = {
            status: 'completed',
            detail: 'TEST ONLY sample shipping label PDF ready (not for courier dispatch)',
            labelUrl: simLabelUrl,
            reused: Boolean(existingSimLabel?.label_url && !req.body?.forceRefreshLabel),
          };

          // CRITICAL: Never schedule or request real courier pickup in Safe Test Mode
          steps.pickupRequested = {
            status: 'skipped',
            detail: 'Disabled in Safe Test Mode — no courier pickup requested',
          };
          steps.pickupConfirmed = {
            status: 'skipped',
            detail: 'Skipped in Safe Test Mode — no real pickup scheduled or shipping fee charged',
            pickupToken: null,
            scheduledDate: null,
          };

          return await buildPayload({
            httpStatus: 200,
            partialSuccess: false,
            failedStep: null,
            error: null,
            shipment,
            labelUrl: simLabelUrl,
            pickupRequest: null,
          });
        }

        // Re-sync live Shiprocket state if shipment exists in DB without AWB (prevents duplicate AWB/serviceability calls)
        let liveLookupWarning: string | null = null;
        if (!shipment.awb_code && shipment.provider_order_id) {
          stage = 'sync_live_shiprocket_order';
          const liveSrOrder = await fetchShiprocketOrderById({
            shiprocketOrderId: shipment.provider_order_id,
            context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
          });

          if (liveSrOrder.ok) {
            if (liveSrOrder.status && /cancel/i.test(liveSrOrder.status)) {
              const msg = `Shiprocket order #${shipment.provider_order_id} is "${liveSrOrder.status}" in Shiprocket and cannot be shipped.`;
              steps.shiprocketOrderCreated.status = 'failed';
              steps.shiprocketOrderCreated.detail = msg;
              return await buildPayload({
                httpStatus: 422,
                partialSuccess: false,
                failedStep: 'create_order',
                error: msg,
                diagnostic: buildDiagnostic({
                  stage,
                  upstreamStatus: liveSrOrder.statusCode,
                  shipmentId: currentShipmentId,
                  orderNumber: currentOrderNumber,
                }),
              });
            }

            const liveShipmentIdNum = parsePositiveInt(liveSrOrder.shipmentId);
            if (liveShipmentIdNum && liveShipmentIdNum !== currentShipmentId) {
              currentShipmentId = liveShipmentIdNum;
              shipment.provider_shipment_id = String(liveShipmentIdNum);
              steps.shiprocketOrderCreated.shipmentId = String(liveShipmentIdNum);
              try {
                await serviceClient
                  .from('shipments')
                  .update({ provider_shipment_id: String(liveShipmentIdNum) })
                  .eq('id', shipment.id);
              } catch {
                // Non-fatal sync
              }
            }

            if (liveSrOrder.awbCode) {
              const { data: syncedRow } = await serviceClient
                .from('shipments')
                .update({
                  awb_code: liveSrOrder.awbCode,
                  courier_company_id: liveSrOrder.courierCompanyId || shipment.courier_company_id,
                  courier_name: liveSrOrder.courierName || shipment.courier_name,
                  status: 'awb_assigned',
                  raw_response: liveSrOrder.raw,
                })
                .eq('id', shipment.id)
                .select('*')
                .single();
              if (syncedRow) shipment = syncedRow;
              if (liveSrOrder.labelUrl) {
                try {
                  await upsertShippingLabelUrl({
                    serviceClient,
                    order,
                    shipment,
                    labelUrl: liveSrOrder.labelUrl,
                  });
                  order = (await fetchHydratedOrder(serviceClient, orderId)) || order;
                } catch {
                  // Non-fatal
                }
              }
            }
          } else {
            if (liveSrOrder.statusCode === 401 || liveSrOrder.statusCode === 403) {
              steps.courierAssigned = {
                status: 'failed',
                detail: liveSrOrder.error || 'Shiprocket authentication failed.',
                courierId: null,
                courierName: null,
              };
              return await buildPayload({
                httpStatus: 502,
                partialSuccess: false,
                failedStep: 'serviceability',
                error: liveSrOrder.error || 'Shiprocket authentication error checking existing order.',
                diagnostic: buildDiagnostic({
                  stage,
                  upstreamStatus: liveSrOrder.statusCode,
                  upstreamBody: liveSrOrder.rawSnippet,
                  networkCode: liveSrOrder.networkCode,
                  shipmentId: currentShipmentId,
                  orderNumber: currentOrderNumber,
                }),
                shipment,
              });
            }
            liveLookupWarning = liveSrOrder.error || null;
          }
        }

        // ─── STEP 2 & 3: COURIER SERVICEABILITY & REAL AWB ASSIGNMENT ───────────
        if (shipment.awb_code) {
          currentCourierId = parsePositiveInt(shipment.courier_company_id);
          currentCourierName = shipment.courier_name || 'Assigned Courier';
          steps.courierAssigned = {
            status: 'completed',
            detail: `${currentCourierName}${currentCourierId ? ` (ID #${currentCourierId})` : ''} already assigned`,
            courierId: currentCourierId,
            courierName: currentCourierName,
          };
          steps.awbGenerated = {
            status: 'completed',
            detail: `Reused existing AWB ${shipment.awb_code}`,
            awbCode: String(shipment.awb_code),
            reused: true,
          };
        } else {
          stage = 'serviceability';
          const seller = await getSellerSettings(serviceClient);
          const pickupRes = await resolvePickupPostcode({
            seller,
            orderId: order.id,
            adminId: req.userId!,
            explicitPostcode: ensureRes.pickupPostcodeHint,
          });
          const pickupPostcode = pickupRes.pincode;
          const deliveryPostcode = String(order.address_snapshot?.pincode || '');

          if (!isValidIndianPincode(pickupPostcode) && pickupRes.upstreamFailed) {
            const errMsg =
              pickupRes.error || 'Unable to verify seller pickup pincode from Shiprocket.';
            steps.courierAssigned = {
              status: 'failed',
              detail: errMsg,
              courierId: null,
              courierName: null,
            };
            return await buildPayload({
              httpStatus: pickupRes.isTimeout ? 504 : 502,
              partialSuccess: false,
              failedStep: 'serviceability',
              error: errMsg,
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: pickupRes.upstreamStatus,
                upstreamBody: pickupRes.rawSnippet,
                networkCode: pickupRes.networkCode,
                isTimeout: pickupRes.isTimeout,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
                warning: liveLookupWarning,
              }),
              shipment,
            });
          }

          if (!isValidIndianPincode(pickupPostcode) || !isValidIndianPincode(deliveryPostcode)) {
            const errMsg = !isValidIndianPincode(pickupPostcode)
              ? 'Configure your 6-digit seller pickup pincode in Warehouse Settings before assigning courier.'
              : 'Customer delivery pincode is invalid.';
            steps.courierAssigned = {
              status: 'failed',
              detail: errMsg,
              courierId: null,
              courierName: null,
            };
            return await buildPayload({
              httpStatus: 400,
              partialSuccess: false,
              failedStep: 'serviceability',
              error: errMsg,
              diagnostic: buildDiagnostic({
                stage,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
              }),
              shipment,
            });
          }

          const productIds = (order.order_items ?? []).map((i: any) => i.product_id);
          const { data: prodRows } = await serviceClient
            .from('products')
            .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
            .in('id', productIds);
          const metrics = computePackageMetrics(order.order_items ?? [], prodRows ?? []);

          const svc = await checkShiprocketServiceability({
            shiprocketOrderId: shipment.provider_order_id,
            pickupPostcode,
            deliveryPostcode,
            weightKg: metrics.weightKg,
            cod: order.payment_method === 'cod',
            declaredValue: Number(order.total_amount),
            lengthCm: metrics.lengthCm,
            breadthCm: metrics.breadthCm,
            heightCm: metrics.heightCm,
            context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
          });

          if (!svc.ok) {
            const errMsg =
              svc.error || 'Unable to verify courier serviceability & rates with Shiprocket.';
            steps.courierAssigned = {
              status: 'failed',
              detail: errMsg,
              courierId: null,
              courierName: null,
            };
            return await buildPayload({
              httpStatus: svc.upstreamStatus === 504 ? 504 : 502,
              partialSuccess: false,
              failedStep: 'serviceability',
              error: errMsg,
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: svc.upstreamStatus,
                upstreamBody: svc.rawSnippet,
                networkCode: svc.networkCode,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
                warning: liveLookupWarning,
              }),
              shipment,
            });
          }

          if (!svc.serviceable || svc.couriers.length === 0) {
            const errMsg =
              svc.message ||
              `No serviceable courier available between ${pickupPostcode} and ${deliveryPostcode} (${metrics.weightKg} kg).`;
            steps.courierAssigned = {
              status: 'failed',
              detail: errMsg,
              courierId: null,
              courierName: null,
            };
            return await buildPayload({
              httpStatus: 422,
              partialSuccess: false,
              failedStep: 'serviceability',
              error: errMsg,
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: svc.upstreamStatus,
                shipmentId: currentShipmentId,
                orderNumber: currentOrderNumber,
                warning: liveLookupWarning,
              }),
              shipment,
            });
          }

          let chosenCourier: (typeof svc.couriers)[number] | undefined;
          if (requestedCourierId) {
            chosenCourier = svc.couriers.find((c) => c.courier_company_id === requestedCourierId);
            if (!chosenCourier) {
              const errMsg = `Selected courier #${requestedCourierId} is unavailable for delivery pincode ${deliveryPostcode} (${metrics.weightKg} kg). Choose an available courier from Serviceability & Rates.`;
              steps.courierAssigned = {
                status: 'failed',
                detail: errMsg,
                courierId: requestedCourierId,
                courierName: null,
              };
              return await buildPayload({
                httpStatus: 422,
                partialSuccess: false,
                failedStep: 'serviceability',
                error: errMsg,
                diagnostic: buildDiagnostic({
                  stage,
                  shipmentId: currentShipmentId,
                  courierId: requestedCourierId,
                  orderNumber: currentOrderNumber,
                }),
                shipment,
              });
            }
          } else {
            chosenCourier =
              svc.couriers.find((c) => c.courier_company_id === svc.recommendedCourierId) ||
              svc.couriers[0];
          }

          currentCourierId = chosenCourier.courier_company_id;
          currentCourierName = chosenCourier.courier_name;
          steps.courierAssigned = {
            status: 'completed',
            detail: `${chosenCourier.courier_name} · ₹${chosenCourier.rate} (${pickupPostcode} → ${deliveryPostcode})`,
            courierId: chosenCourier.courier_company_id,
            courierName: chosenCourier.courier_name,
          };

          // STEP 3: Assign Real AWB
          if (!currentShipmentId) {
            return await buildPayload({
              httpStatus: 400,
              partialSuccess: false,
              failedStep: 'assign_awb',
              error: 'Numeric Shiprocket shipment_id is required for production AWB assignment.',
              shipment,
            });
          }
          stage = 'assign_awb';
          const awbRes = await assignShiprocketAwb({
            shipmentId: currentShipmentId,
            courierId: chosenCourier.courier_company_id,
            context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
          });

          const parsedAwb = parseShiprocketAwbResponse(awbRes);
          if (parsedAwb.ok === false) {
            let recoveredFromExistingAwb = false;
            if (parsedAwb.alreadyAssignedHint && shipment.provider_order_id) {
              const syncedOrder = await fetchShiprocketOrderById({
                shiprocketOrderId: shipment.provider_order_id,
                context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
              });
              if (syncedOrder.ok && syncedOrder.awbCode) {
                const { data: saved } = await serviceClient
                  .from('shipments')
                  .update({
                    awb_code: syncedOrder.awbCode,
                    courier_company_id: syncedOrder.courierCompanyId || chosenCourier.courier_company_id,
                    courier_name: syncedOrder.courierName || chosenCourier.courier_name,
                    status: 'awb_assigned',
                    raw_response: syncedOrder.raw,
                  })
                  .eq('id', shipment.id)
                  .select('*')
                  .single();
                if (saved) shipment = saved;
                steps.awbGenerated = {
                  status: 'completed',
                  detail: `Synced AWB ${syncedOrder.awbCode} (${syncedOrder.courierName || chosenCourier.courier_name})`,
                  awbCode: syncedOrder.awbCode,
                  reused: true,
                };
                recoveredFromExistingAwb = true;
              }
            }

            if (!recoveredFromExistingAwb) {
              const upstreamErrStatus = awbRes.isTimeout
                ? 504
                : awbRes.status === 400 || awbRes.status === 404 || awbRes.status === 422
                ? awbRes.status
                : 502;
              steps.awbGenerated = {
                status: 'failed',
                detail: parsedAwb.error,
                awbCode: null,
                reused: false,
              };
              return await buildPayload({
                httpStatus: upstreamErrStatus,
                partialSuccess: false,
                failedStep: 'assign_awb',
                error: parsedAwb.error,
                diagnostic: buildDiagnostic({
                  stage,
                  upstreamStatus: awbRes.status,
                  upstreamBody: awbRes.rawSnippet || extractShiprocketSafeSnippet(awbRes.data),
                  networkCode: awbRes.networkCode,
                  isTimeout: awbRes.isTimeout,
                  shipmentId: currentShipmentId,
                  courierId: chosenCourier.courier_company_id,
                  courierName: chosenCourier.courier_name,
                  orderNumber: currentOrderNumber,
                  warning: liveLookupWarning,
                }),
                shipment,
              });
            }
          } else {
            const finalCourierId = parsedAwb.courierCompanyId || chosenCourier.courier_company_id;
            const finalCourierName = parsedAwb.courierName || chosenCourier.courier_name;
            currentCourierId = finalCourierId;
            currentCourierName = finalCourierName;
            steps.courierAssigned.courierId = finalCourierId;
            steps.courierAssigned.courierName = finalCourierName;

            const { data: savedShipment, error: updErr } = await serviceClient
              .from('shipments')
              .update({
                awb_code: parsedAwb.awbCode,
                courier_company_id: finalCourierId,
                courier_name: finalCourierName,
                status: 'awb_assigned',
                raw_response: awbRes.data,
              })
              .eq('id', shipment.id)
              .select('*')
              .single();

            if (updErr || !savedShipment) {
              const dbMsg = updErr?.message || 'AWB assigned by Shiprocket, but failed to save in database.';
              steps.awbGenerated = {
                status: 'failed',
                detail: dbMsg,
                awbCode: parsedAwb.awbCode,
                reused: false,
              };
              return await buildPayload({
                httpStatus: 500,
                partialSuccess: false,
                failedStep: 'assign_awb',
                error: dbMsg,
                diagnostic: buildDiagnostic({
                  stage: 'save_awb_db',
                  shipmentId: currentShipmentId,
                  courierId: finalCourierId,
                  courierName: finalCourierName,
                  orderNumber: currentOrderNumber,
                }),
                shipment,
              });
            }

            shipment = savedShipment;
            if (order.status === 'confirmed') {
              try {
                await serviceClient
                  .from('orders')
                  .update({ status: 'ready_to_ship' })
                  .eq('id', order.id);
                order.status = 'ready_to_ship';
              } catch {
                // Non-fatal status transition
              }
            }
            steps.awbGenerated = {
              status: 'completed',
              detail: `AWB ${parsedAwb.awbCode} generated via ${finalCourierName}`,
              awbCode: parsedAwb.awbCode,
              reused: false,
            };

            try {
              await serviceClient.from('shipment_events').insert({
                shipment_id: shipment.id,
                order_id: order.id,
                event_status: 'AWB Assigned',
                description: `AWB ${parsedAwb.awbCode} assigned via ${finalCourierName}.`,
                event_time: new Date().toISOString(),
                raw_payload: awbRes.data,
              });
            } catch {
              // Non-fatal timeline event
            }
          }
        }

        if (order.payment_method === 'cod' || order.payment_status === 'paid') {
          try {
            await ensureGstInvoiceForOrder({
              orderId: order.id,
              triggerEvent: order.payment_method === 'cod' ? 'cod_dispatch' : 'razorpay_verified',
              allowPendingPlaceholder: true,
            });
          } catch {
            // Non-fatal GST hook
          }
        }

        // ─── STEP 4: GENERATE OFFICIAL SHIPPING LABEL PDF ───────────────────────
        stage = 'generate_label';
        const existingLabel = getActiveLabelForShipment(order, shipment.id, 'label_url');
        let labelUrl: string | null = existingLabel?.label_url || null;

        if (labelUrl && !req.body?.forceRefreshLabel) {
          steps.shippingLabelGenerated = {
            status: 'completed',
            detail: 'Official Shiprocket shipping label PDF ready (reused)',
            labelUrl,
            reused: true,
          };
        } else {
          const labelAttempt = await generateAndSaveShiprocketLabel({
            serviceClient,
            order,
            shipment,
            adminId: req.userId!,
            incrementReprint: Boolean(existingLabel?.label_url),
            isTestMode: modeInfo.isTestMode,
          });
          if (labelAttempt.ok === false) {
            steps.shippingLabelGenerated = {
              status: 'failed',
              detail: labelAttempt.error,
              labelUrl: null,
              reused: false,
            };
            steps.pickupRequested = {
              status: 'pending',
              detail: 'Paused — retry Shipping Label first before requesting pickup',
            };
            steps.pickupConfirmed = {
              status: 'pending',
              detail: 'Waiting for label and pickup request',
              pickupToken: null,
              scheduledDate: null,
            };
            return await buildPayload({
              httpStatus: 200,
              partialSuccess: true,
              failedStep: 'generate_label',
              error: labelAttempt.error,
              diagnostic: buildDiagnostic({
                stage,
                upstreamStatus: labelAttempt.status,
                shipmentId: currentShipmentId,
                courierId: currentCourierId,
                courierName: currentCourierName,
                orderNumber: currentOrderNumber,
              }),
              shipment,
              labelUrl: null,
              canRetryLabel: true,
              canRetryPickup: false,
            });
          }

          labelUrl = labelAttempt.labelUrl;
          steps.shippingLabelGenerated = {
            status: 'completed',
            detail: 'Official Shiprocket shipping label PDF generated',
            labelUrl,
            reused: false,
          };
        }

        // ─── STEP 5: AUTOMATIC COURIER PICKUP REQUEST ───────────────────────────
        stage = 'request_pickup';
        const existingScheduledPickup = (order.pickup_requests ?? []).find(
          (p: any) => p.shipment_id === shipment.id && p.pickup_status === 'scheduled'
        );

        if (existingScheduledPickup) {
          if (order.status === 'confirmed' || order.status === 'ready_to_ship') {
            try {
              await serviceClient
                .from('orders')
                .update({ status: 'pickup_scheduled' })
                .eq('id', order.id);
              order.status = 'pickup_scheduled';
            } catch {
              // Non-fatal
            }
          }
          steps.pickupRequested = {
            status: 'completed',
            detail: 'Courier pickup already requested for this shipment',
          };
          steps.pickupConfirmed = {
            status: 'completed',
            detail: existingScheduledPickup.pickup_token_number
              ? `Pickup Scheduled (Token: ${existingScheduledPickup.pickup_token_number})`
              : 'Pickup Scheduled & Confirmed by Shiprocket',
            pickupToken: existingScheduledPickup.pickup_token_number ?? null,
            scheduledDate: existingScheduledPickup.scheduled_date ?? null,
          };
          return await buildPayload({
            httpStatus: 200,
            partialSuccess: false,
            failedStep: null,
            error: null,
            shipment,
            labelUrl,
            pickupRequest: existingScheduledPickup,
          });
        }

        if (!currentShipmentId) {
          return await buildPayload({
            httpStatus: 400,
            partialSuccess: true,
            failedStep: 'request_pickup',
            error: 'Numeric Shiprocket shipment_id is required to request courier pickup.',
            shipment,
            labelUrl,
            canRetryPickup: false,
          });
        }

        const pickupRes = await requestShiprocketPickup({
          shipmentId: currentShipmentId,
          pickupDate,
          context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
        });

        steps.pickupRequested = {
          status: 'completed',
          detail: 'Pickup request sent to Shiprocket API',
        };

        const pickupInfo = pickupRes.data?.response || {};
        const tokenNum = pickupInfo.pickup_token_number
          ? String(pickupInfo.pickup_token_number).trim()
          : null;
        const confirmedScheduledDate = parseIsoDateOrNull(
          pickupInfo.pickup_scheduled_date ? String(pickupInfo.pickup_scheduled_date) : null
        );
        const confirmed = Boolean(
          pickupRes.ok &&
            (pickupRes.data?.pickup_status === 1 ||
              pickupRes.data?.Status === true ||
              Boolean(tokenNum) ||
              Boolean(confirmedScheduledDate))
        );

        const priorAttempts = (order.pickup_requests ?? []).filter(
          (p: any) => p.shipment_id === shipment.id
        );

        if (!confirmed) {
          const failReason =
            pickupRes.errorMessage ||
            (typeof pickupInfo?.data === 'string' ? pickupInfo.data : null) ||
            pickupRes.data?.message ||
            'Courier pickup request failed without Shiprocket confirmation.';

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

          steps.pickupConfirmed = {
            status: 'failed',
            detail: String(failReason),
            pickupToken: null,
            scheduledDate: null,
          };

          return await buildPayload({
            httpStatus: 200,
            partialSuccess: true,
            failedStep: 'request_pickup',
            error: String(failReason),
            diagnostic: buildDiagnostic({
              stage,
              upstreamStatus: pickupRes.status,
              upstreamBody: pickupRes.rawSnippet || extractShiprocketSafeSnippet(pickupRes.data),
              networkCode: pickupRes.networkCode,
              isTimeout: pickupRes.isTimeout,
              shipmentId: currentShipmentId,
              courierId: currentCourierId,
              courierName: currentCourierName,
              orderNumber: currentOrderNumber,
            }),
            shipment,
            labelUrl,
            pickupRequest: failedRow ?? null,
            canRetryLabel: false,
            canRetryPickup: true,
          });
        }

        const { data: pickupRow } = await serviceClient
          .from('pickup_requests')
          .insert({
            shipment_id: shipment.id,
            order_id: order.id,
            provider_pickup_id: tokenNum || String(currentShipmentId),
            pickup_status: 'scheduled',
            scheduled_date: confirmedScheduledDate,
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

        try {
          await serviceClient.from('shipment_events').insert({
            shipment_id: shipment.id,
            order_id: order.id,
            event_status: 'Pickup Scheduled',
            description: `Courier pickup confirmed${tokenNum ? ` (Token: ${tokenNum})` : ''}${
              confirmedScheduledDate
                ? ` for ${new Date(confirmedScheduledDate).toLocaleDateString('en-IN')}`
                : ''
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
        } catch {
          // Non-fatal event/notification
        }

        steps.pickupConfirmed = {
          status: 'completed',
          detail: tokenNum
            ? `Pickup Confirmed (Token: ${tokenNum}${
                confirmedScheduledDate
                  ? ` · ${new Date(confirmedScheduledDate).toLocaleDateString('en-IN')}`
                  : ''
              })`
            : 'Pickup Scheduled & Confirmed by Shiprocket',
          pickupToken: tokenNum,
          scheduledDate: confirmedScheduledDate,
        };

        return await buildPayload({
          httpStatus: 200,
          partialSuccess: false,
          failedStep: null,
          error: null,
          shipment,
          labelUrl,
          pickupRequest: pickupRow ?? null,
        });
      } catch (err: any) {
        console.error(`[One-Click Ship Uncaught Error at stage=${stage}]`, err);
        if (res.headersSent) return;
        return res.status(500).json({
          error: err?.message || `Unexpected error in Shiprocket dispatch workflow (${stage}).`,
          diagnostic: buildDiagnostic({
            stage,
            networkCode: err?.cause?.code || err?.code || null,
            shipmentId: currentShipmentId,
            courierId: currentCourierId,
            courierName: currentCourierName,
            orderNumber: currentOrderNumber,
          }),
          steps,
        });
      } finally {
        IN_FLIGHT_SHIPMENT_LOCKS.delete(orderId);
      }
    })
  );

  // 6a. Safe Read-Only AWB Readiness Diagnostic (NEVER creates a shipment or assigns/charges AWB)
  router.post(
    '/orders/:id/diagnose-awb',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const order = await fetchHydratedOrder(serviceClient, orderId);
      if (!order) return res.status(404).json({ error: 'Order not found.' });

      const shipment = getActiveShipment(order);
      const seller = await getSellerSettings(serviceClient);

      const checks: Array<{
        step: string;
        ok: boolean;
        status: number | null;
        detail: string;
      }> = [];

      if (modeInfo.isTestMode) {
        const deliveryPostcode = String(order.address_snapshot?.pincode || '');
        const validPin = isValidIndianPincode(deliveryPostcode);
        checks.push({
          step: 'safe_test_mode',
          ok: true,
          status: 200,
          detail:
            'Safe Test Mode active — live Shiprocket shipment creation, courier booking, AWB charges, and pickup calls are disabled.',
        });
        checks.push({
          step: 'official_sandbox',
          ok: true,
          status: 200,
          detail:
            'Shiprocket API v2 does not offer a separate public sandbox account; local TEST simulation pipeline is active.',
        });
        checks.push({
          step: 'local_shipment_record',
          ok: Boolean(shipment?.provider_shipment_id),
          status: shipment?.provider_shipment_id ? 200 : 200,
          detail: shipment
            ? `Order #${shipment.provider_order_id || 'none'} · Shipment #${
                shipment.provider_shipment_id || 'missing'
              } · AWB: ${shipment.awb_code || 'pending simulation'}`
            : 'Ready to simulate a TEST shipment on dispatch.',
        });
        checks.push({
          step: 'delivery_address',
          ok: validPin,
          status: validPin ? 200 : 400,
          detail: validPin
            ? `Customer delivery pincode ${deliveryPostcode} valid for TEST label generation.`
            : `Customer delivery pincode "${deliveryPostcode || 'missing'}" is invalid.`,
        });

        return res.json({
          ok: true,
          isTestMode: true,
          sandboxAvailable: false,
          readyForAwb: validPin,
          orderNumber: order.order_number,
          checks,
          liveOrderSummary: null,
          serviceabilitySummary: {
            ok: validPin,
            serviceable: validPin,
            pickupPostcode: seller.pickupAddress.pincode || '110001',
            deliveryPostcode,
            courierCount: 3,
            recommendedCourierId: 99001,
            topCourier: buildSimulatedCouriers({
              cod: order.payment_method === 'cod',
              pickupPostcode: seller.pickupAddress.pincode || '110001',
              deliveryPostcode,
            })[0],
          },
        });
      }

      // Check 1: Auth + Pickup locations (read-only)
      const conn = await verifyShiprocketConnection({
        forceFreshAuth: false,
        configuredPickupName: seller.pickupLocationName,
        context: { orderId: order.id, shipmentId: shipment?.id ?? null, adminId: req.userId! },
      });
      checks.push({
        step: 'auth_and_pickup',
        ok: conn.connected,
        status: conn.connected ? 200 : 502,
        detail: conn.connected
          ? `Authenticated · ${conn.pickupLocations.length} pickup location(s) loaded`
          : conn.error || 'Shiprocket authentication failed.',
      });

      // Check 2: Local shipment record validation
      const shipmentIdNum = parsePositiveInt(shipment?.provider_shipment_id);
      checks.push({
        step: 'local_shipment_record',
        ok: Boolean(shipmentIdNum),
        status: shipmentIdNum ? 200 : 400,
        detail: shipment
          ? `Shiprocket Order #${shipment.provider_order_id || 'none'} · Shipment #${
              shipment.provider_shipment_id || 'missing'
            } · AWB: ${shipment.awb_code || 'not assigned'}`
          : 'No shipment record in database yet.',
      });

      // Check 3: Live order lookup on Shiprocket (read-only)
      let liveOrderSummary: any = null;
      if (conn.connected && shipment?.provider_order_id) {
        const live = await fetchShiprocketOrderById({
          shiprocketOrderId: shipment.provider_order_id,
          context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
        });
        liveOrderSummary = {
          ok: live.ok,
          statusCode: live.statusCode,
          shiprocketStatus: live.status,
          shipmentId: live.shipmentId,
          awbCode: live.awbCode,
          courierId: live.courierCompanyId,
          courierName: live.courierName,
        };
        checks.push({
          step: 'live_order_lookup',
          ok: live.ok,
          status: live.statusCode,
          detail: live.ok
            ? `Shiprocket Order Status: ${live.status || 'Active'} · Shipment #${
                live.shipmentId || shipment.provider_shipment_id
              }${live.awbCode ? ` · AWB: ${live.awbCode}` : ''}`
            : live.error || `Shiprocket /orders/show failed (HTTP ${live.statusCode})`,
        });
      }

      // Check 4: Live Courier Serviceability check (read-only)
      let serviceabilitySummary: any = null;
      if (conn.connected) {
        const pickupRes = await resolvePickupPostcode({
          seller,
          orderId: order.id,
          adminId: req.userId!,
        });
        const pickupPostcode = pickupRes.pincode;
        const deliveryPostcode = String(order.address_snapshot?.pincode || '');
        if (isValidIndianPincode(pickupPostcode) && isValidIndianPincode(deliveryPostcode)) {
          const productIds = (order.order_items ?? []).map((i: any) => i.product_id);
          const { data: prodRows } = await serviceClient
            .from('products')
            .select('id, weight_grams, length_cm, breadth_cm, height_cm, hsn_code')
            .in('id', productIds);
          const metrics = computePackageMetrics(order.order_items ?? [], prodRows ?? []);

          const svc = await checkShiprocketServiceability({
            shiprocketOrderId: shipment?.provider_order_id,
            pickupPostcode,
            deliveryPostcode,
            weightKg: metrics.weightKg,
            cod: order.payment_method === 'cod',
            declaredValue: Number(order.total_amount),
            lengthCm: metrics.lengthCm,
            breadthCm: metrics.breadthCm,
            heightCm: metrics.heightCm,
            context: { orderId: order.id, shipmentId: shipment?.id ?? null, adminId: req.userId! },
          });
          serviceabilitySummary = {
            ok: svc.ok,
            serviceable: svc.serviceable,
            pickupPostcode,
            deliveryPostcode,
            courierCount: svc.couriers.length,
            recommendedCourierId: svc.recommendedCourierId,
            topCourier: svc.couriers[0] || null,
          };
          checks.push({
            step: 'courier_serviceability',
            ok: svc.ok && svc.serviceable,
            status: svc.upstreamStatus ?? (svc.ok ? 200 : 502),
            detail:
              svc.ok && svc.serviceable
                ? `${svc.couriers.length} courier(s) available (${pickupPostcode} -> ${deliveryPostcode}). Recommended ID: ${svc.recommendedCourierId}`
                : svc.error || svc.message || 'Not serviceable.',
          });
        } else if (pickupRes.upstreamFailed) {
          checks.push({
            step: 'courier_serviceability',
            ok: false,
            status: pickupRes.upstreamStatus ?? (pickupRes.isTimeout ? 504 : 502),
            detail: pickupRes.error || 'Failed to resolve pickup pincode from Shiprocket.',
          });
        } else {
          checks.push({
            step: 'courier_serviceability',
            ok: false,
            status: 400,
            detail: `Invalid pickup (${pickupPostcode || 'missing'}) or delivery (${
              deliveryPostcode || 'missing'
            }) pincode.`,
          });
        }
      }

      const readyForAwb = checks.every((c) => c.ok);
      return res.json({
        ok: true,
        isTestMode: false,
        readyForAwb,
        orderNumber: order.order_number,
        checks,
        liveOrderSummary,
        serviceabilitySummary,
      });
    })
  );

  // 6b. Sync Existing Shipment / AWB / Label directly from Shiprocket without creating a new shipment
  router.post(
    '/orders/:id/sync-shipment',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const order = await fetchHydratedOrder(serviceClient, orderId);
      if (!order) return res.status(404).json({ error: 'Order not found.' });

      const shipment = getActiveShipment(order);
      if (!shipment?.provider_order_id) {
        return res.status(400).json({ error: 'No shipment exists for this order yet.' });
      }

      if (modeInfo.isTestMode || isTestShipmentRecord(shipment)) {
        let labelUrl = getActiveLabelForShipment(order, shipment.id, 'label_url')?.label_url || null;
        if (shipment.awb_code && !labelUrl) {
          const lbl = await generateAndSaveShiprocketLabel({
            serviceClient,
            order,
            shipment,
            adminId: req.userId!,
            isTestMode: true,
          });
          if (lbl.ok) labelUrl = lbl.labelUrl;
        }
        const refreshed = await fetchHydratedOrder(serviceClient, orderId);
        return res.json({
          order: refreshed || order,
          shipment,
          labelUrl,
          labelError: null,
          isTestMode: true,
          simulated: true,
          message: 'Safe Test Mode: Synced local simulated shipment record (live Shiprocket API not called).',
        });
      }

      const liveSrOrder = await fetchShiprocketOrderById({
        shiprocketOrderId: shipment.provider_order_id,
        context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
      });

      if (!liveSrOrder.ok) {
        return res.status(502).json({
          error: liveSrOrder.error || 'Unable to sync shipment details from Shiprocket.',
          diagnostic: buildDiagnostic({
            stage: 'sync_shipment',
            upstreamStatus: liveSrOrder.statusCode,
            upstreamBody: liveSrOrder.rawSnippet,
            networkCode: liveSrOrder.networkCode,
            shipmentId: shipment.provider_shipment_id,
            orderNumber: order.order_number,
          }),
        });
      }

      let updatedShipment = shipment;
      if (liveSrOrder.awbCode && (!shipment.awb_code || shipment.awb_code !== liveSrOrder.awbCode)) {
        const { data: saved } = await serviceClient
          .from('shipments')
          .update({
            provider_shipment_id: liveSrOrder.shipmentId || shipment.provider_shipment_id,
            awb_code: liveSrOrder.awbCode,
            courier_company_id: liveSrOrder.courierCompanyId || shipment.courier_company_id,
            courier_name: liveSrOrder.courierName || shipment.courier_name,
            status: 'awb_assigned',
            raw_response: liveSrOrder.raw,
          })
          .eq('id', shipment.id)
          .select('*')
          .single();
        if (saved) updatedShipment = saved;
      }

      let labelUrl: string | null = liveSrOrder.labelUrl || null;
      let labelError: string | null = null;

      if (labelUrl && updatedShipment.awb_code) {
        await upsertShippingLabelUrl({
          serviceClient,
          order,
          shipment: updatedShipment,
          labelUrl,
        });
      } else if (updatedShipment.awb_code) {
        const labelAttempt = await generateAndSaveShiprocketLabel({
          serviceClient,
          order,
          shipment: updatedShipment,
          adminId: req.userId!,
        });
        if (labelAttempt.ok) labelUrl = labelAttempt.labelUrl;
        else labelError = labelAttempt.error;
      }

      const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
      return res.json({
        order: updatedOrder,
        shipment: updatedShipment,
        labelUrl,
        labelError,
        isTestMode: false,
        simulated: false,
      });
    })
  );

  // 7. Generate / Refresh Courier Shipping Label PDF (Safe Test Mode aware)
  router.post(
    '/orders/:id/generate-label',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const orderId = sanitizeText(req.params.id, 64);
      if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
      const order = await fetchHydratedOrder(serviceClient, orderId);
      if (!order) return res.status(404).json({ error: 'Order not found.' });

      const shipment = getActiveShipment(order);
      if (!shipment?.provider_shipment_id || !shipment?.awb_code) {
        return res.status(400).json({
          error: 'Assign an AWB before generating the shipping label PDF.',
        });
      }

      const isSim = modeInfo.isTestMode || isTestShipmentRecord(shipment);
      const existingLabel = getActiveLabelForShipment(order, shipment.id, 'label_url');
      const labelAttempt = await generateAndSaveShiprocketLabel({
        serviceClient,
        order,
        shipment,
        adminId: req.userId!,
        incrementReprint: Boolean(existingLabel?.label_url),
        isTestMode: isSim,
      });

      if (labelAttempt.ok === false) {
        return res.status(labelAttempt.status).json({ error: labelAttempt.error });
      }

      const seller = await getSellerSettings(serviceClient);
      const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
      return res.json({
        order: updatedOrder,
        labelUrl: labelAttempt.labelUrl,
        seller,
        isTestMode: isSim,
        simulated: Boolean(labelAttempt.simulated),
      });
    })
  );

  // Stream Shipping Label PDF safely (Admin-only + Safe Test Mode + Custom B&W A4/4x6 + Official Shiprocket Compliance PDF)
  router.get('/orders/:id/label/pdf', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const requestedLayoutRaw = sanitizeText(req.query.layout, 16).toLowerCase();
    const layout: 'a4' | 'thermal' = requestedLayoutRaw === 'thermal' ? 'thermal' : 'a4';
    const requestedSourceRaw = sanitizeText(req.query.source, 16).toLowerCase();
    const source: 'auto' | 'custom' | 'official' =
      requestedSourceRaw === 'custom'
        ? 'custom'
        : requestedSourceRaw === 'official'
        ? 'official'
        : 'auto';
    const lotNumberParam = sanitizeText(req.query.lotNumber, 40) || null;
    const deliveryInstrParam = sanitizeText(req.query.deliveryInstructions, 280) || null;
    const explicitFragile =
      req.query.fragile === '1' ? true : req.query.fragile === '0' ? false : undefined;

    console.log(
      `[Shipping Label PDF Route] Requested orderId=${orderId} source=${source} layout=${layout}`
    );

    if (!UUID_RE.test(orderId)) {
      return res.status(400).json({ error: 'Invalid order ID format.' });
    }

    const isDownload = req.query.download === '1';
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) {
      return res.status(503).json({ error: 'Supabase unavailable.' });
    }

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) {
      return res.status(404).json({ error: 'Order not found.' });
    }

    const shipment = getActiveShipment(order);
    if (!shipment?.provider_shipment_id || !shipment?.awb_code) {
      return res.status(400).json({
        error: 'AWB has not been assigned for this shipment yet. Generate AWB first.',
      });
    }

    const existingLabelRecord = getActiveLabelForShipment(order, shipment.id, 'label_url');
    let labelUrl = existingLabelRecord?.label_url || '';
    const isSimulated =
      modeInfo.isTestMode ||
      isTestShipmentRecord(shipment) ||
      isTestLabelRecord(existingLabelRecord);

    if (isSimulated && source === 'official') {
      return res.status(400).json({
        error:
          'Official Shiprocket courier compliance labels require a real non-simulated Shiprocket shipment and AWB in Production Mode.',
        isTestMode: true,
      });
    }

    const shouldRenderVexoKartPdf = isSimulated || source === 'custom';

    if (shouldRenderVexoKartPdf) {
      if (isSimulated && (!labelUrl || !labelUrl.startsWith('test://'))) {
        const freshSim = await generateAndSaveShiprocketLabel({
          serviceClient,
          order,
          shipment,
          adminId: req.userId!,
          isTestMode: true,
        });
        if (freshSim.ok) labelUrl = freshSim.labelUrl;
      }

      const itemProductIds = Array.from(
        new Set((order.order_items ?? []).map((i: any) => i.product_id).filter(Boolean))
      );
      let prodRows: any[] = [];
      if (itemProductIds.length > 0) {
        const { data: fetchedProds } = await serviceClient
          .from('products')
          .select('id, name, keywords, description')
          .in('id', itemProductIds);
        prodRows = fetchedProds ?? [];
      }

      const meta = detectOrderFragileAndMetadata({
        order,
        productRows: prodRows,
        shipmentRaw: shipment.raw_response as Record<string, unknown> | null,
        explicitFragile,
        explicitLotNumber: lotNumberParam,
        explicitDeliveryInstructions: deliveryInstrParam,
      });

      const seller = await getSellerSettings(serviceClient);
      const customPdfBuf = await generateVexoKartShippingLabelPdfBuffer({
        order,
        shipment,
        seller,
        layout,
        isTestMode: isSimulated,
        isFragile: meta.isFragile,
        fragileProductNames: meta.fragileProductNames,
        lotNumber: meta.lotNumber,
        deliveryInstructions: meta.deliveryInstructions,
      });

      if (!customPdfBuf || customPdfBuf.length < 5 || customPdfBuf.subarray(0, 5).toString('utf8') !== '%PDF-') {
        return res.status(500).json({ error: 'Failed to generate VexoKart shipping label PDF.' });
      }

      // Persist linked barcode / QR / custom layout audit metadata without overwriting real Shiprocket official label_url
      try {
        if (existingLabelRecord?.id) {
          const prevRaw =
            existingLabelRecord.raw_response && typeof existingLabelRecord.raw_response === 'object'
              ? existingLabelRecord.raw_response
              : {};
          await serviceClient
            .from('shipping_labels')
            .update({
              barcode_value: shipment.awb_code,
              qr_payload: `ORD:${order.order_number}|AWB:${shipment.awb_code}`,
              format: isSimulated ? `test_${layout}` : existingLabelRecord.label_url ? 'pdf' : `custom_${layout}`,
              raw_response: {
                ...prevRaw,
                last_rendered_source: isSimulated ? 'test_simulated' : 'vexokart_custom',
                last_rendered_layout: layout,
                is_fragile: meta.isFragile,
                lot_number: meta.lotNumber,
                last_rendered_at: new Date().toISOString(),
              },
            })
            .eq('id', existingLabelRecord.id);
        } else if (!isSimulated) {
          await serviceClient.from('shipping_labels').insert({
            shipment_id: shipment.id,
            order_id: order.id,
            label_url: null,
            barcode_value: shipment.awb_code,
            qr_payload: `ORD:${order.order_number}|AWB:${shipment.awb_code}`,
            format: `custom_${layout}`,
            raw_response: {
              last_rendered_source: 'vexokart_custom',
              last_rendered_layout: layout,
              is_fragile: meta.isFragile,
              lot_number: meta.lotNumber,
              last_rendered_at: new Date().toISOString(),
            },
          });
        }
      } catch {
        // Non-fatal label audit metadata save
      }

      const layoutTag = layout === 'thermal' ? '4x6' : 'A4';
      const fileName = isSimulated
        ? `TEST-ONLY-VexoKart-${layoutTag}-Label-${order.order_number}.pdf`
        : `VexoKart-Custom-${layoutTag}-Label-${order.order_number}.pdf`;

      console.log(
        `[Shipping Label PDF Route] Serving ${
          isSimulated ? 'TEST ONLY' : 'VexoKart Custom'
        } ${layoutTag} PDF (${customPdfBuf.length} bytes) for order ${order.order_number}`
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${isDownload ? 'attachment' : 'inline'}; filename="${fileName}"`
      );
      res.setHeader(
        'X-VexoKart-Shiprocket-Mode',
        isSimulated ? 'test-simulated' : 'production'
      );
      res.setHeader(
        'X-VexoKart-Label-Source',
        isSimulated ? `test-simulated-${layout}` : `vexokart-custom-${layout}`
      );
      return res.send(customPdfBuf);
    }

    if (!labelUrl) {
      const fresh = await generateAndSaveShiprocketLabel({
        serviceClient,
        order,
        shipment,
        adminId: req.userId!,
        isTestMode: false,
      });
      if (fresh.ok === false) {
        return res.status(fresh.status).json({ error: fresh.error });
      }
      labelUrl = fresh.labelUrl;
    }

    const fetchLabelPdfBytes = async (urlToFetch: string) => {
      if (!urlToFetch || typeof urlToFetch !== 'string' || !urlToFetch.startsWith('https://')) {
        return { ok: false as const, status: 400, error: 'Shiprocket label URL is missing or not a secure HTTPS URL.' };
      }
      if (!isAllowedShiprocketDocumentUrl(urlToFetch)) {
        return { ok: false as const, status: 400, error: 'Blocked untrusted label document URL.' };
      }
      let pdfRes: globalThis.Response;
      try {
        pdfRes = await fetch(urlToFetch, { signal: AbortSignal.timeout(20000) });
      } catch (err: any) {
        return {
          ok: false as const,
          status: 502,
          error: `Network error fetching label PDF from CDN: ${err?.message || 'timeout'}`,
        };
      }

      if (!pdfRes.ok) {
        return {
          ok: false as const,
          status: pdfRes.status,
          error: `Unable to fetch official label PDF (HTTP ${pdfRes.status}).`,
        };
      }

      const buf = Buffer.from(await pdfRes.arrayBuffer());
      const contentType = (pdfRes.headers.get('content-type') || '').toLowerCase();
      const snippet = buf.subarray(0, 160).toString('utf8').trim();

      if (contentType.includes('text/html') || /<!doctype|<html|Starting Server/i.test(snippet)) {
        return {
          ok: false as const,
          status: 502,
          error: 'Shiprocket label URL returned an HTML page instead of a valid PDF document.',
        };
      }

      const hasPdfHeader = buf.length >= 5 && buf.subarray(0, 5).toString('utf8') === '%PDF-';
      if (!hasPdfHeader && !contentType.includes('application/pdf')) {
        return {
          ok: false as const,
          status: 502,
          error: 'Shiprocket label URL did not return a valid PDF document.',
        };
      }
      return { ok: true as const, buf };
    };

    let pdfResult = await fetchLabelPdfBytes(labelUrl);

    if (pdfResult.ok === false && [403, 404, 410, 502].includes(pdfResult.status)) {
      const refreshed = await generateAndSaveShiprocketLabel({
        serviceClient,
        order,
        shipment,
        adminId: req.userId!,
        isTestMode: false,
      });
      if (refreshed.ok) {
        pdfResult = await fetchLabelPdfBytes(refreshed.labelUrl);
      } else {
        return res.status(refreshed.status).json({ error: refreshed.error });
      }
    }

    if (pdfResult.ok === false) {
      return res.status(pdfResult.status >= 400 ? pdfResult.status : 502).json({ error: pdfResult.error });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="Shiprocket-Official-Label-${order.order_number}.pdf"`
    );
    res.setHeader('X-VexoKart-Shiprocket-Mode', 'production');
    res.setHeader('X-VexoKart-Label-Source', 'shiprocket-official');
    return res.send(pdfResult.buf);
  }));

  // 7b. Reset ONLY Simulated Test Shipment & Label (strictly blocked for real shipments)
  router.post('/orders/:id/reset-test-shipment', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = getActiveShipment(order);
    if (!shipment) {
      return res.json({ order, reset: false, message: 'No simulated shipment exists on this order.' });
    }

    if (!isTestShipmentRecord(shipment)) {
      return res.status(403).json({
        error: 'Safety lock: Only simulated TEST shipments can be reset. Real Shiprocket shipments are protected.',
      });
    }

    await serviceClient.from('shipping_labels').delete().eq('shipment_id', shipment.id);
    await serviceClient.from('pickup_requests').delete().eq('shipment_id', shipment.id);
    await serviceClient.from('shipment_events').delete().eq('shipment_id', shipment.id);
    await serviceClient.from('shipments').delete().eq('id', shipment.id);

    if (['pickup_scheduled', 'shipped', 'in_transit', 'out_for_delivery'].includes(order.status)) {
      await serviceClient.from('orders').update({ status: 'ready_to_ship' }).eq('id', order.id);
    }

    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({
      order: updatedOrder,
      reset: true,
      message: 'Cleared simulated TEST shipment, TEST AWB, and TEST label.',
    });
  }));

  // 8. Request Courier Pickup (strictly blocked in Safe Test Mode — never books real courier pickup)
  router.post('/orders/:id/request-pickup', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const pickupDate = sanitizeText(req.body?.pickupDate, 20) || undefined;
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = getActiveShipment(order);
    if (modeInfo.isTestMode || isTestShipmentRecord(shipment)) {
      return res.status(400).json({
        error: 'Courier pickup requests are strictly disabled in Safe Test Mode. No pickup was booked or charged.',
        isTestMode: true,
      });
    }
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
    const tokenNum = pickupInfo.pickup_token_number ? String(pickupInfo.pickup_token_number).trim() : null;
    // IMPORTANT: Never use user-supplied pickupDate as confirmation — only Shiprocket's own response fields!
    const confirmedScheduledDate = parseIsoDateOrNull(
      pickupInfo.pickup_scheduled_date ? String(pickupInfo.pickup_scheduled_date) : null
    );
    const confirmed = Boolean(
      pickupRes.ok &&
        (pickupRes.data?.pickup_status === 1 ||
          pickupRes.data?.Status === true ||
          Boolean(tokenNum) ||
          Boolean(confirmedScheduledDate))
    );

    const priorAttempts = (order.pickup_requests ?? []).filter((p: any) => p.shipment_id === shipment.id);

    if (!confirmed) {
      const failReason =
        pickupRes.errorMessage ||
        (typeof pickupInfo?.data === 'string' ? pickupInfo.data : null) ||
        pickupRes.data?.message ||
        'Courier pickup booking failed without Shiprocket confirmation.';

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
        pickupResponse: pickupRes.data,
      });
    }

    const { data: pickupRow } = await serviceClient
      .from('pickup_requests')
      .insert({
        shipment_id: shipment.id,
        order_id: order.id,
        provider_pickup_id: tokenNum || String(shipment.provider_shipment_id),
        pickup_status: 'scheduled',
        scheduled_date: confirmedScheduledDate,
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
      description: `Courier pickup confirmed${tokenNum ? ` (Token: ${tokenNum})` : ''}${
        confirmedScheduledDate
          ? ` for ${new Date(confirmedScheduledDate).toLocaleDateString('en-IN')}`
          : ''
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
    return res.json({
      order: updatedOrder,
      pickupRequest: pickupRow,
      pickupResponse: pickupRes.data,
    });
  }));

  // 9. Generate & Stream Pickup Manifest PDF (blocked in Safe Test Mode)
  router.post('/orders/:id/manifest', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = getActiveShipment(order);
    if (modeInfo.isTestMode || isTestShipmentRecord(shipment)) {
      return res.status(400).json({
        error: 'Pickup manifest generation is disabled in Safe Test Mode (no real pickup exists).',
        isTestMode: true,
      });
    }
    if (!shipment?.provider_shipment_id || !shipment?.awb_code) {
      return res.status(400).json({ error: 'AWB is required before generating a pickup manifest.' });
    }

    const manRes = await generateShiprocketManifest({
      shipmentId: shipment.provider_shipment_id,
      context: { orderId: order.id, shipmentId: shipment.id, adminId: req.userId! },
    });

    const manifestUrl = manRes.data?.manifest_url ? String(manRes.data.manifest_url).trim() : '';
    if (!manRes.ok || !manifestUrl || !isAllowedShiprocketDocumentUrl(manifestUrl)) {
      return res.status(502).json({
        error: manRes.errorMessage || 'Shiprocket did not return a valid manifest PDF URL.',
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
  }));

  router.get('/orders/:id/manifest/pdf', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = getActiveShipment(order);
    if (modeInfo.isTestMode || isTestShipmentRecord(shipment)) {
      return res.status(400).json({
        error: 'Pickup manifest PDFs are disabled in Safe Test Mode.',
        isTestMode: true,
      });
    }
    const label = getActiveLabelForShipment(order, shipment?.id, 'manifest_url');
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
  }));

  // 10. Live Track Shipment via Shiprocket & Sync Customer Tracking Events
  router.post('/orders/:id/track', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const shipment = (order.shipments ?? []).find((s: any) => s.status !== 'cancelled');
    if (!shipment?.awb_code) {
      return res.status(400).json({ error: 'AWB has not been assigned for this order yet.' });
    }

    if (modeInfo.isTestMode || isTestShipmentRecord(shipment)) {
      return res.json({
        order,
        trackingData: null,
        isTestMode: true,
        simulated: true,
        message: 'Safe Test Mode: Live Shiprocket tracking API is disabled for simulated test AWBs.',
      });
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
    const parsedEtd = parseIsoDateOrNull(td.etd);

    await serviceClient
      .from('shipments')
      .update({
        status: mapped.shipmentStatus,
        tracking_url: td.track_url || shipment.tracking_url || null,
        estimated_delivery_date: parsedEtd || shipment.estimated_delivery_date,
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
          event_time: parseIsoDateOrNull(act.date) || new Date().toISOString(),
          raw_payload: act,
        });
      }
    }

    if (newEvents.length > 0) {
      await serviceClient.from('shipment_events').insert(newEvents);
    }

    if (
      mapped.orderStatus === 'rto' ||
      mapped.orderStatus === 'returned' ||
      mapped.orderStatus === 'cancelled'
    ) {
      try {
        await recordInvoiceCancellationOrCreditNote({
          orderId: order.id,
          reason: `Shipment ${mapped.displayLabel}: ${rawStatus || mapped.orderStatus}`,
          issueCreditNote: true,
        });
      } catch {
        // Non-fatal
      }
    }

    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({ order: updatedOrder, trackingData: td });
  }));

  // 11. Explicit Admin COD Payment Collection Confirmation (NEVER auto-marked paid on delivery)
  router.post('/orders/:id/confirm-cod-collection', wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const collectionReference = sanitizeText(req.body?.collectionReference, 80) || null;
    const collectionNotes = sanitizeText(req.body?.collectionNotes, 240) || null;

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchHydratedOrder(serviceClient, orderId);
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    if (order.payment_method !== 'cod') {
      return res.status(400).json({ error: 'COD payment collection applies only to Cash on Delivery orders.' });
    }
    if (order.status !== 'delivered') {
      return res.status(400).json({
        error: 'COD payment can only be marked collected after order delivery is confirmed.',
      });
    }
    if (order.payment_status === 'paid') {
      return res.json({ order, alreadyCollected: true, message: 'COD payment was already confirmed collected.' });
    }

    const nowIso = new Date().toISOString();
    await serviceClient
      .from('orders')
      .update({ payment_status: 'paid' })
      .eq('id', order.id);

    const existingCodPayment = (order.payments ?? []).find((p: any) => p.provider === 'cod');
    if (existingCodPayment) {
      await serviceClient
        .from('payments')
        .update({
          status: 'cod_collected',
          verified_at: nowIso,
          provider_payment_id: collectionReference || existingCodPayment.provider_payment_id || null,
          method_detail: collectionReference
            ? `COD Collected (Ref: ${collectionReference})`
            : 'Cash on Delivery Collected',
          raw_payload: {
            cod_collected_by: req.userId!,
            cod_collected_at: nowIso,
            collection_reference: collectionReference,
            collection_notes: collectionNotes,
          },
        })
        .eq('id', existingCodPayment.id);
    }

    await serviceClient.from('admin_activity_logs').insert({
      admin_id: req.userId!,
      action: 'confirm_cod_payment_collected',
      entity_type: 'order',
      entity_id: order.id,
      details: {
        order_number: order.order_number,
        amount: Number(order.total_amount),
        collection_reference: collectionReference,
        collection_notes: collectionNotes,
      },
      ip_address: req.ip || null,
    });

    await serviceClient.from('notifications').insert({
      user_id: order.user_id,
      order_id: order.id,
      channel: 'in_app',
      title: `COD Payment Received · ${order.order_number}`,
      message: `₹${Number(order.total_amount).toLocaleString('en-IN')} COD payment collection confirmed.`,
      status: 'sent',
      sent_at: nowIso,
    });

    const updatedOrder = await fetchHydratedOrder(serviceClient, orderId);
    return res.json({
      order: updatedOrder,
      message: `Confirmed COD payment collection of ₹${Number(order.total_amount).toLocaleString('en-IN')}.`,
    });
  }));

  return router;
}
