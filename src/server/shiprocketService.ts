import { createServiceSupabaseClient } from './supabaseClient.js';
import type { CourierOption, OrderStatus } from '../types/vexokart.js';

const SHIPROCKET_BASE = 'https://apiv2.shiprocket.in/v1/external';

let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;

export function isShiprocketConfigured(): boolean {
  const staticToken = process.env.SHIPROCKET_API_TOKEN?.trim();
  const email = process.env.SHIPROCKET_EMAIL?.trim();
  const password = process.env.SHIPROCKET_PASSWORD?.trim();
  return Boolean(staticToken || (email && password));
}

export function isAllowedShiprocketDocumentUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();

    // Block loopback, private IPv4/IPv6, link-local, or bare IP addresses
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
      host.includes(':')
    ) {
      return false;
    }

    const allowedSuffixes = [
      'shiprocket.in',
      'shiprocket.co',
      'amazonaws.com',
      'cloudfront.net',
      's3.ap-south-1.amazonaws.com',
    ];
    return allowedSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

export interface ApiLogContext {
  orderId?: string | null;
  shipmentId?: string | null;
  adminId?: string | null;
}

export async function logShippingApiCall(params: {
  context?: ApiLogContext;
  endpoint: string;
  method: string;
  httpStatus: number | null;
  success: boolean;
  requestSummary?: Record<string, unknown>;
  responseSummary?: Record<string, unknown>;
  errorMessage?: string | null;
  durationMs: number;
}) {
  const serviceClient = createServiceSupabaseClient();
  if (!serviceClient) return;

  const safeReq = params.requestSummary ?? {};
  const safeRes = params.responseSummary ?? {};

  // Try dedicated shipping_api_logs table (Migration 005)
  try {
    const { error } = await serviceClient.from('shipping_api_logs').insert({
      order_id: params.context?.orderId ?? null,
      shipment_id: params.context?.shipmentId ?? null,
      admin_id: params.context?.adminId ?? null,
      provider: 'shiprocket',
      endpoint: params.endpoint,
      method: params.method,
      http_status: params.httpStatus,
      success: params.success,
      request_summary: safeReq,
      response_summary: safeRes,
      error_message: params.errorMessage ?? null,
      duration_ms: params.durationMs,
    });
    if (!error) return;
  } catch {
    // Fallback below if migration 005 hasn't been executed yet
  }

  // Fallback audit entry into existing admin_activity_logs table (always present in Migration 001)
  try {
    await serviceClient.from('admin_activity_logs').insert({
      admin_id: params.context?.adminId ?? null,
      action: `shiprocket:${params.method} ${params.endpoint}`,
      entity_type: 'shipping_api',
      entity_id: params.context?.orderId ?? params.context?.shipmentId ?? null,
      details: {
        http_status: params.httpStatus,
        success: params.success,
        duration_ms: params.durationMs,
        error_message: params.errorMessage ?? null,
        request_summary: safeReq,
        response_summary: safeRes,
      },
    });
  } catch {
    // Never throw from audit logger
  }
}

async function getShiprocketToken(forceRefresh = false, context?: ApiLogContext): Promise<string> {
  const staticToken = process.env.SHIPROCKET_API_TOKEN?.trim();
  if (staticToken && !forceRefresh) return staticToken;

  const now = Date.now();
  if (!forceRefresh && cachedToken && now < cachedTokenExpiresAt) {
    return cachedToken;
  }

  const email = process.env.SHIPROCKET_EMAIL?.trim() || '';
  const password = process.env.SHIPROCKET_PASSWORD?.trim() || '';
  if (!email || !password) {
    throw new Error('SHIPROCKET_NOT_CONFIGURED');
  }

  const startedAt = Date.now();
  const res = await fetch(`${SHIPROCKET_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15000),
  });

  const data = await res.json().catch(() => ({}));
  const durationMs = Date.now() - startedAt;

  if (!res.ok || !data?.token) {
    await logShippingApiCall({
      context,
      endpoint: '/auth/login',
      method: 'POST',
      httpStatus: res.status,
      success: false,
      requestSummary: { email },
      responseSummary: { message: data?.message || 'Auth failed' },
      errorMessage: data?.message || `Shiprocket authentication failed (${res.status})`,
      durationMs,
    });
    throw new Error(data?.message || `Shiprocket authentication failed (${res.status}).`);
  }

  cachedToken = String(data.token);
  // Shiprocket tokens last 10 days; refresh safely after 9 days
  cachedTokenExpiresAt = now + 9 * 24 * 60 * 60 * 1000;

  await logShippingApiCall({
    context,
    endpoint: '/auth/login',
    method: 'POST',
    httpStatus: res.status,
    success: true,
    requestSummary: { email },
    responseSummary: { authenticated: true },
    durationMs,
  });

  return cachedToken;
}

async function shiprocketRequest<T = any>(params: {
  endpoint: string;
  method?: 'GET' | 'POST';
  body?: Record<string, unknown>;
  context?: ApiLogContext;
  requestSummary?: Record<string, unknown>;
}): Promise<{ ok: boolean; status: number; data: T; errorMessage: string | null }> {
  if (!isShiprocketConfigured()) {
    return {
      ok: false,
      status: 503,
      data: {} as T,
      errorMessage: 'Shipping Provider Not Connected. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in Secrets.',
    };
  }

  const method = params.method || 'GET';
  let token = await getShiprocketToken(false, params.context);
  const startedAt = Date.now();

  const execute = async (authToken: string) =>
    fetch(`${SHIPROCKET_BASE}${params.endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
      body: method === 'POST' ? JSON.stringify(params.body || {}) : undefined,
      signal: AbortSignal.timeout(20000),
    });

  let res = await execute(token);
  if (res.status === 401) {
    token = await getShiprocketToken(true, params.context);
    res = await execute(token);
  }

  const data: any = await res.json().catch(() => ({}));
  const durationMs = Date.now() - startedAt;

  const apiErr =
    !res.ok
      ? data?.message ||
        (typeof data?.errors === 'object' ? JSON.stringify(data.errors) : null) ||
        `Shiprocket error (${res.status})`
      : null;

  await logShippingApiCall({
    context: params.context,
    endpoint: params.endpoint,
    method,
    httpStatus: res.status,
    success: res.ok,
    requestSummary: params.requestSummary ?? params.body ?? {},
    responseSummary:
      typeof data === 'object' && data !== null
        ? {
            status_code: data.status_code ?? null,
            message: data.message ?? null,
            awb_assign_status: data.awb_assign_status ?? null,
            pickup_status: data.pickup_status ?? null,
            label_created: data.label_created ?? null,
          }
        : {},
    errorMessage: apiErr,
    durationMs,
  });

  return {
    ok: res.ok,
    status: res.status,
    data,
    errorMessage: apiErr,
  };
}

export async function fetchShiprocketPickupLocations(context?: ApiLogContext) {
  const res = await shiprocketRequest<any>({
    endpoint: '/settings/company/pickup',
    method: 'GET',
    context,
  });
  if (!res.ok) return { ok: false as const, locations: [], error: res.errorMessage };
  const locations = res.data?.data?.shipping_address ?? [];
  return { ok: true as const, locations };
}

export async function checkShiprocketServiceability(params: {
  pickupPostcode: string;
  deliveryPostcode: string;
  weightKg: number;
  cod: boolean;
  declaredValue: number;
  lengthCm?: number;
  breadthCm?: number;
  heightCm?: number;
  context?: ApiLogContext;
}): Promise<{ ok: boolean; couriers: CourierOption[]; error?: string | null }> {
  const qs = new URLSearchParams({
    pickup_postcode: params.pickupPostcode,
    delivery_postcode: params.deliveryPostcode,
    weight: String(Math.max(0.1, Number(params.weightKg.toFixed(2)))),
    cod: params.cod ? '1' : '0',
    declared_value: String(Math.max(1, Math.round(params.declaredValue))),
  });
  if (params.lengthCm) qs.set('length', String(Math.max(1, Math.round(params.lengthCm))));
  if (params.breadthCm) qs.set('breadth', String(Math.max(1, Math.round(params.breadthCm))));
  if (params.heightCm) qs.set('height', String(Math.max(1, Math.round(params.heightCm))));

  const res = await shiprocketRequest<any>({
    endpoint: `/courier/serviceability/?${qs.toString()}`,
    method: 'GET',
    context: params.context,
    requestSummary: {
      pickup_postcode: params.pickupPostcode,
      delivery_postcode: params.deliveryPostcode,
      weight_kg: params.weightKg,
      cod: params.cod,
    },
  });

  if (!res.ok) {
    return { ok: false, couriers: [], error: res.errorMessage };
  }

  const rawList = res.data?.data?.available_courier_companies ?? [];
  const couriers: CourierOption[] = rawList
    .map((c: any) => ({
      courier_company_id: Number(c.courier_company_id),
      courier_name: String(c.courier_name || 'Courier Partner'),
      rate: Number(c.rate ?? 0),
      freight_charge: Number(c.freight_charge ?? 0),
      cod_charges: Number(c.cod_charges ?? 0),
      etd: String(c.etd || ''),
      estimated_delivery_days: String(c.estimated_delivery_days || ''),
      rating: Number(c.rating ?? 0),
      is_surface: Boolean(c.is_surface),
      cod: Number(c.cod ?? 0),
    }))
    .sort((a: CourierOption, b: CourierOption) => a.rate - b.rate);

  return { ok: true, couriers };
}

export async function createShiprocketOrder(params: {
  payload: Record<string, unknown>;
  context?: ApiLogContext;
}) {
  return shiprocketRequest<any>({
    endpoint: '/orders/create/adhoc',
    method: 'POST',
    body: params.payload,
    context: params.context,
    requestSummary: {
      order_id: params.payload.order_id,
      pickup_location: params.payload.pickup_location,
      payment_method: params.payload.payment_method,
      weight: params.payload.weight,
    },
  });
}

export async function assignShiprocketAwb(params: {
  shipmentId: string | number;
  courierId?: number;
  context?: ApiLogContext;
}) {
  const body: Record<string, unknown> = { shipment_id: Number(params.shipmentId) };
  if (params.courierId) body.courier_id = Number(params.courierId);

  return shiprocketRequest<any>({
    endpoint: '/courier/assign/awb',
    method: 'POST',
    body,
    context: params.context,
  });
}

export async function generateShiprocketLabel(params: {
  shipmentId: string | number;
  context?: ApiLogContext;
}) {
  return shiprocketRequest<any>({
    endpoint: '/courier/generate/label',
    method: 'POST',
    body: { shipment_id: [Number(params.shipmentId)] },
    context: params.context,
  });
}

export async function requestShiprocketPickup(params: {
  shipmentId: string | number;
  pickupDate?: string;
  context?: ApiLogContext;
}) {
  const body: Record<string, unknown> = { shipment_id: [Number(params.shipmentId)] };
  if (params.pickupDate) body.pickup_date = [params.pickupDate];

  return shiprocketRequest<any>({
    endpoint: '/courier/generate/pickup',
    method: 'POST',
    body,
    context: params.context,
  });
}

export async function generateShiprocketManifest(params: {
  shipmentId: string | number;
  context?: ApiLogContext;
}) {
  return shiprocketRequest<any>({
    endpoint: '/manifests/generate',
    method: 'POST',
    body: { shipment_id: [Number(params.shipmentId)] },
    context: params.context,
  });
}

export async function trackShiprocketAwb(params: {
  awbCode: string;
  context?: ApiLogContext;
}) {
  return shiprocketRequest<any>({
    endpoint: `/courier/track/awb/${encodeURIComponent(params.awbCode)}`,
    method: 'GET',
    context: params.context,
    requestSummary: { awb_code: params.awbCode },
  });
}

export function mapShiprocketStatus(
  rawStatus: string | null | undefined,
  statusCode?: number | null
): {
  orderStatus: OrderStatus;
  shipmentStatus: string;
  displayLabel: string;
} {
  const s = (rawStatus || '').trim().toUpperCase();

  if (s.includes('RTO DELIVERED') || s === 'RETURNED' || statusCode === 10) {
    return { orderStatus: 'returned', shipmentStatus: 'rto_delivered', displayLabel: 'RTO' };
  }
  if (s.includes('RTO') || [9, 14, 15, 16].includes(Number(statusCode))) {
    return { orderStatus: 'rto', shipmentStatus: 'rto', displayLabel: 'RTO' };
  }
  if (s.includes('CANCEL') || statusCode === 8) {
    return { orderStatus: 'cancelled', shipmentStatus: 'cancelled', displayLabel: 'Cancelled' };
  }
  if (s.includes('DELIVERED') && !s.includes('UNDELIVERED') && !s.includes('OUT FOR')) {
    return { orderStatus: 'delivered', shipmentStatus: 'delivered', displayLabel: 'Delivered' };
  }
  if (statusCode === 7) {
    return { orderStatus: 'delivered', shipmentStatus: 'delivered', displayLabel: 'Delivered' };
  }
  if (s.includes('UNDELIVERED') || s.includes('FAILED') || s.includes('EXCEPTION')) {
    return {
      orderStatus: 'out_for_delivery',
      shipmentStatus: 'delivery_failed',
      displayLabel: 'Delivery Failed',
    };
  }
  if (s.includes('OUT FOR DELIVERY')) {
    return {
      orderStatus: 'out_for_delivery',
      shipmentStatus: 'out_for_delivery',
      displayLabel: 'Out for Delivery',
    };
  }
  if (s.includes('IN TRANSIT') || s.includes('REACHED') || statusCode === 18) {
    return { orderStatus: 'in_transit', shipmentStatus: 'in_transit', displayLabel: 'In Transit' };
  }
  if (s.includes('PICKED UP') || s.includes('SHIPPED') || statusCode === 6) {
    return { orderStatus: 'shipped', shipmentStatus: 'picked_up', displayLabel: 'Picked Up' };
  }
  if (
    s.includes('PICKUP SCHEDULED') ||
    s.includes('PICKUP QUEUED') ||
    s.includes('OUT FOR PICKUP') ||
    [19, 20, 42, 43].includes(Number(statusCode))
  ) {
    return {
      orderStatus: 'pickup_scheduled',
      shipmentStatus: 'pickup_scheduled',
      displayLabel: 'Pickup Scheduled',
    };
  }

  return {
    orderStatus: 'ready_to_ship',
    shipmentStatus: s ? s.toLowerCase().replace(/\s+/g, '_') : 'pending',
    displayLabel: rawStatus || 'Ready to Ship',
  };
}
