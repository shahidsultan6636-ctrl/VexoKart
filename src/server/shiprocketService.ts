import net from 'net';
import crypto from 'crypto';
import { createServiceSupabaseClient } from './supabaseClient.js';
import type { CourierOption, OrderStatus, ShiprocketMode } from '../types/vexokart.js';

const SHIPROCKET_BASE = 'https://apiv2.shiprocket.in/v1/external';

let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;

// Safe Test Mode defaults to ON at server boot so production Shiprocket dispatch APIs
// cannot execute unless explicitly switched to 'production' in admin/env settings.
let runtimeSafeTestMode = process.env.SHIPROCKET_TEST_MODE?.trim().toLowerCase() !== 'false' ? true : true;

const SENSITIVE_KEY_PATTERN =
  /(password|pass|token|secret|authorization|api[-_]?key|webhook|credential|email)/i;

export function hasOfficialShiprocketSandbox(): boolean {
  // Shiprocket API v2 exposes a single live production host (apiv2.shiprocket.in)
  // without an isolated public sandbox URL or separate test credentials.
  return false;
}

export function isEnvLockedToShiprocketTestMode(): boolean {
  return process.env.SHIPROCKET_TEST_MODE?.trim().toLowerCase() === 'true';
}

export function setRuntimeShiprocketTestMode(isTest: boolean): void {
  if (isEnvLockedToShiprocketTestMode()) {
    runtimeSafeTestMode = true;
    return;
  }
  runtimeSafeTestMode = Boolean(isTest);
}

export function isRuntimeShiprocketTestMode(): boolean {
  if (isEnvLockedToShiprocketTestMode()) return true;
  return runtimeSafeTestMode;
}

export async function resolveEffectiveShiprocketMode(
  serviceClient?: ReturnType<typeof createServiceSupabaseClient>
): Promise<{
  mode: ShiprocketMode;
  isTestMode: boolean;
  sandboxAvailable: boolean;
  envLockedToTestMode: boolean;
}> {
  const envLocked = isEnvLockedToShiprocketTestMode();
  if (envLocked) {
    setRuntimeShiprocketTestMode(true);
    return {
      mode: 'test',
      isTestMode: true,
      sandboxAvailable: false,
      envLockedToTestMode: true,
    };
  }

  const client = serviceClient ?? createServiceSupabaseClient();
  let mode: ShiprocketMode = 'test';
  if (client) {
    try {
      const { data } = await client
        .from('courier_accounts')
        .select('is_sandbox, config_meta')
        .eq('provider', 'shiprocket')
        .maybeSingle();

      const explicitMode = (data?.config_meta as Record<string, any> | null)?.shipping_mode;
      if (explicitMode === 'production' && data?.is_sandbox === false) {
        mode = 'production';
      } else {
        mode = 'test';
      }
    } catch {
      mode = 'test';
    }
  }

  setRuntimeShiprocketTestMode(mode === 'test');
  return {
    mode,
    isTestMode: mode === 'test',
    sandboxAvailable: false,
    envLockedToTestMode: false,
  };
}

export function isTestShipmentRecord(shipment: any): boolean {
  if (!shipment) return false;
  if (shipment.raw_response && typeof shipment.raw_response === 'object') {
    if (shipment.raw_response.test_mode === true || shipment.raw_response.simulated === true) {
      return true;
    }
  }
  const awb = String(shipment.awb_code || '');
  const ordId = String(shipment.provider_order_id || '');
  const shpId = String(shipment.provider_shipment_id || '');
  return (
    awb.startsWith('TEST-AWB-') ||
    ordId.startsWith('TEST-ORD-') ||
    shpId.startsWith('TEST-SHP-')
  );
}

export function isTestLabelRecord(label: any): boolean {
  if (!label) return false;
  if (label.raw_response && typeof label.raw_response === 'object') {
    if (label.raw_response.test_mode === true || label.raw_response.simulated === true) {
      return true;
    }
  }
  const labelUrl = String(label.label_url || '');
  const barcode = String(label.barcode_value || '');
  return labelUrl.startsWith('test://') || barcode.startsWith('TEST-AWB-');
}

export function buildSimulatedShippingIdentifiers(orderNumber: string) {
  const cleanOrderNum =
    String(orderNumber || 'ORDER')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(-8) || 'ORDER';
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return {
    providerOrderId: `TEST-ORD-${cleanOrderNum}-${suffix}`,
    providerShipmentId: `TEST-SHP-${cleanOrderNum}-${suffix}`,
    awbCode: `TEST-AWB-${cleanOrderNum}-${suffix}`,
  };
}

export function buildSimulatedCouriers(params: {
  cod: boolean;
  pickupPostcode: string;
  deliveryPostcode: string;
}): CourierOption[] {
  return [
    {
      courier_company_id: 99001,
      courier_name: '[TEST] Delhivery Surface (Simulated)',
      rate: 0,
      freight_charge: 0,
      cod_charges: 0,
      etd: 'TEST 3-5 days (₹0 Simulated)',
      estimated_delivery_days: '3-5',
      rating: 4.8,
      is_surface: true,
      cod: params.cod ? 1 : 0,
    },
    {
      courier_company_id: 99002,
      courier_name: '[TEST] BlueDart Air Express (Simulated)',
      rate: 0,
      freight_charge: 0,
      cod_charges: 0,
      etd: 'TEST 1-2 days (₹0 Simulated)',
      estimated_delivery_days: '1-2',
      rating: 4.9,
      is_surface: false,
      cod: params.cod ? 1 : 0,
    },
    {
      courier_company_id: 99003,
      courier_name: '[TEST] Xpressbees Standard (Simulated)',
      rate: 0,
      freight_charge: 0,
      cod_charges: 0,
      etd: 'TEST 2-4 days (₹0 Simulated)',
      estimated_delivery_days: '2-4',
      rating: 4.6,
      is_surface: true,
      cod: params.cod ? 1 : 0,
    },
  ];
}

export function getMissingShiprocketEnvVars(): string[] {
  const missing: string[] = [];
  if (!process.env.SHIPROCKET_EMAIL?.trim()) missing.push('SHIPROCKET_EMAIL');
  if (!process.env.SHIPROCKET_PASSWORD?.trim()) missing.push('SHIPROCKET_PASSWORD');
  if (!process.env.SHIPROCKET_PICKUP_LOCATION?.trim()) missing.push('SHIPROCKET_PICKUP_LOCATION');
  if (!process.env.SHIPROCKET_WEBHOOK_SECRET?.trim()) missing.push('SHIPROCKET_WEBHOOK_SECRET');
  return missing;
}

export function isShiprocketConfigured(): boolean {
  const staticToken = process.env.SHIPROCKET_API_TOKEN?.trim();
  const email = process.env.SHIPROCKET_EMAIL?.trim();
  const password = process.env.SHIPROCKET_PASSWORD?.trim();
  return Boolean(staticToken || (email && password));
}

export function parseIsoDateOrNull(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

export function sanitizeForApiLog(input: unknown, depth = 0): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 3) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (v === null || v === undefined) {
      out[k] = v;
    } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = typeof v === 'string' ? v.slice(0, 240) : v;
    } else if (Array.isArray(v)) {
      out[k] = `Array(${v.length})`;
    } else if (typeof v === 'object') {
      out[k] = sanitizeForApiLog(v, depth + 1);
    }
  }
  return out;
}

export function isAllowedShiprocketDocumentUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();

    // Block loopback, private IPv4/IPv6, link-local, or any bare IP addresses
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      net.isIP(host) !== 0 ||
      host.includes(':')
    ) {
      return false;
    }

    const allowedSuffixes = [
      'shiprocket.in',
      'shiprocket.co',
      'shiprocket.com',
      'amazonaws.com',
      'cloudfront.net',
    ];
    return allowedSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

export function extractShiprocketErrorMessage(data: any, fallback: string): string {
  if (!data || typeof data !== 'object') return fallback;

  const candidates: Array<unknown> = [
    data?.response?.data?.awb_assign_error,
    data?.response?.awb_assign_error,
    data?.awb_assign_error,
    data?.response?.data?.message,
    typeof data?.response?.data === 'string' ? data.response.data : null,
    typeof data?.response === 'string' ? data.response : null,
    data?.message,
    data?.error,
  ];

  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim()) {
      return cand.trim();
    }
  }

  if (Array.isArray(data?.not_created) && data.not_created.length > 0) {
    const first = data.not_created[0];
    if (typeof first === 'object' && first !== null) {
      const msg = first.message || first.error || first.reason;
      if (typeof msg === 'string' && msg.trim()) return msg.trim();
    }
    return `Shiprocket could not generate label for shipment (${JSON.stringify(data.not_created).slice(0, 180)}).`;
  }

  if (data?.errors && typeof data.errors === 'object') {
    if (Array.isArray(data.errors) && data.errors.length > 0) {
      return String(data.errors[0]);
    }
    const vals = Object.values(data.errors).flat().filter(Boolean);
    if (vals.length > 0) return vals.map((v) => String(v)).join(' ');
  }

  return fallback;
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

  const safeReq = sanitizeForApiLog(params.requestSummary ?? {});
  const safeRes = sanitizeForApiLog(params.responseSummary ?? {});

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

export interface ShiprocketResponseMeta<T = any> {
  ok: boolean;
  status: number;
  data: T;
  errorMessage: string | null;
  rawSnippet: string | null;
  networkCode: string | null;
  isTimeout: boolean;
  endpoint: string;
}

function sanitizeDiagnosticText(raw: string, maxLen = 280): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function decodeJwtExpiryMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(payloadJson);
    if (typeof parsed?.exp === 'number' && Number.isFinite(parsed.exp) && parsed.exp > 0) {
      return parsed.exp * 1000;
    }
    return null;
  } catch {
    return null;
  }
}

function extractFetchDiagnostics(err: unknown): {
  isTimeout: boolean;
  networkCode: string | null;
  message: string;
} {
  const e = err as any;
  const name = String(e?.name || '');
  const cause = e?.cause && typeof e.cause === 'object' ? e.cause : null;
  const nestedCause = cause?.cause && typeof cause.cause === 'object' ? cause.cause : null;

  const networkCodeRaw =
    nestedCause?.code ||
    cause?.code ||
    e?.code ||
    nestedCause?.errno ||
    cause?.errno ||
    null;
  const networkCode = networkCodeRaw ? String(networkCodeRaw) : null;

  const isTimeout =
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    networkCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    networkCode === 'UND_ERR_HEADERS_TIMEOUT' ||
    networkCode === 'UND_ERR_BODY_TIMEOUT' ||
    networkCode === 'ETIMEDOUT';

  if (isTimeout) {
    return {
      isTimeout: true,
      networkCode: networkCode || 'TIMEOUT',
      message: `Shiprocket API request timed out (${networkCode || name || 'Timeout'}).`,
    };
  }

  const syscall = nestedCause?.syscall || cause?.syscall || '';
  const hostname = nestedCause?.hostname || cause?.hostname || '';
  const causeMsg = nestedCause?.message || cause?.message || '';
  const baseMsg = String(e?.message || 'Upstream fetch error');

  const details = [
    networkCode ? `code=${networkCode}` : '',
    syscall ? `syscall=${syscall}` : '',
    hostname ? `host=${hostname}` : '',
    causeMsg && causeMsg !== baseMsg ? causeMsg : '',
  ]
    .filter(Boolean)
    .join(', ');

  return {
    isTimeout: false,
    networkCode,
    message: details
      ? `Shiprocket connection failed (${sanitizeDiagnosticText(details, 180)}).`
      : sanitizeDiagnosticText(baseMsg, 180),
  };
}

async function parseUpstreamResponse(res: globalThis.Response): Promise<{
  data: any;
  rawSnippet: string | null;
  isJson: boolean;
}> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    return { data: {}, rawSnippet: null, isJson: false };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return { data: {}, rawSnippet: null, isJson: false };
  }

  try {
    const parsed = JSON.parse(trimmed);
    return {
      data: parsed && typeof parsed === 'object' ? parsed : { raw: parsed },
      rawSnippet: sanitizeDiagnosticText(trimmed, 260),
      isJson: true,
    };
  } catch {
    return {
      data: {},
      rawSnippet: sanitizeDiagnosticText(trimmed, 260),
      isJson: false,
    };
  }
}

class ShiprocketAuthError extends Error {
  httpStatus: number;
  networkCode: string | null;
  isTimeout: boolean;
  rawSnippet: string | null;

  constructor(params: {
    message: string;
    httpStatus: number;
    networkCode?: string | null;
    isTimeout?: boolean;
    rawSnippet?: string | null;
  }) {
    super(params.message);
    this.name = 'ShiprocketAuthError';
    this.httpStatus = params.httpStatus;
    this.networkCode = params.networkCode ?? null;
    this.isTimeout = Boolean(params.isTimeout);
    this.rawSnippet = params.rawSnippet ?? null;
  }
}

async function getShiprocketToken(forceRefresh = false, context?: ApiLogContext): Promise<string> {
  const staticToken = process.env.SHIPROCKET_API_TOKEN?.trim();
  if (staticToken && !forceRefresh) {
    if (/[\r\n]/.test(staticToken)) {
      throw new ShiprocketAuthError({
        message: 'Configured SHIPROCKET_API_TOKEN contains invalid newline characters.',
        httpStatus: 500,
      });
    }
    return staticToken;
  }

  const now = Date.now();
  if (!forceRefresh && cachedToken && now < cachedTokenExpiresAt) {
    return cachedToken;
  }

  const email = process.env.SHIPROCKET_EMAIL?.trim() || '';
  const password = process.env.SHIPROCKET_PASSWORD?.trim() || '';
  if (!email || !password) {
    throw new ShiprocketAuthError({
      message: 'SHIPROCKET_NOT_CONFIGURED',
      httpStatus: 503,
    });
  }

  const startedAt = Date.now();
  let res: globalThis.Response;
  try {
    res = await fetch(`${SHIPROCKET_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(12000),
    });
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const netDiag = extractFetchDiagnostics(err);
    await logShippingApiCall({
      context,
      endpoint: '/auth/login',
      method: 'POST',
      httpStatus: netDiag.isTimeout ? 504 : 502,
      success: false,
      requestSummary: { auth_flow: 'email_password', network_code: netDiag.networkCode },
      responseSummary: { is_timeout: netDiag.isTimeout },
      errorMessage: netDiag.message,
      durationMs,
    });
    throw new ShiprocketAuthError({
      message: netDiag.message,
      httpStatus: netDiag.isTimeout ? 504 : 502,
      networkCode: netDiag.networkCode,
      isTimeout: netDiag.isTimeout,
    });
  }

  const parsed = await parseUpstreamResponse(res);
  const data = parsed.data;
  const durationMs = Date.now() - startedAt;
  const tokenStr = data?.token ? String(data.token).trim() : '';

  if (!res.ok || !tokenStr || /[\r\n]/.test(tokenStr)) {
    cachedToken = null;
    cachedTokenExpiresAt = 0;
    const rawMsg =
      extractShiprocketErrorMessage(data, '') ||
      (res.status === 403
        ? 'Shiprocket rejected API login (403). Verify API User access, password, and account KYC in Shiprocket Settings -> API.'
        : !parsed.isJson && parsed.rawSnippet
        ? `Shiprocket auth returned non-JSON response (HTTP ${res.status}): ${parsed.rawSnippet}`
        : `Shiprocket authentication failed (HTTP ${res.status}).`);

    await logShippingApiCall({
      context,
      endpoint: '/auth/login',
      method: 'POST',
      httpStatus: res.status,
      success: false,
      requestSummary: { auth_flow: 'email_password' },
      responseSummary: {
        message: sanitizeDiagnosticText(rawMsg, 200),
        is_json: parsed.isJson,
        raw_snippet: parsed.isJson ? null : parsed.rawSnippet,
      },
      errorMessage: rawMsg,
      durationMs,
    });
    throw new ShiprocketAuthError({
      message: rawMsg,
      httpStatus: res.status || 401,
      rawSnippet: parsed.rawSnippet,
    });
  }

  cachedToken = tokenStr;
  // Shiprocket tokens normally expire after 10 days; honor actual JWT `exp` minus 5m if present.
  const jwtExpMs = decodeJwtExpiryMs(tokenStr);
  const nineDaysLater = now + 9 * 24 * 60 * 60 * 1000;
  cachedTokenExpiresAt =
    jwtExpMs && jwtExpMs > now + 6 * 60 * 1000
      ? Math.min(jwtExpMs - 5 * 60 * 1000, nineDaysLater)
      : nineDaysLater;

  await logShippingApiCall({
    context,
    endpoint: '/auth/login',
    method: 'POST',
    httpStatus: res.status,
    success: true,
    requestSummary: { auth_flow: 'email_password' },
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
  timeoutMs?: number;
}): Promise<ShiprocketResponseMeta<T>> {
  // Hard safety lock: never permit Shiprocket dispatch/booking/AWB/pickup API calls while Safe Test Mode is active
  if (isRuntimeShiprocketTestMode()) {
    const blockedPrefixes = [
      '/orders/create',
      '/orders/cancel',
      '/courier/assign',
      '/courier/generate',
      '/courier/serviceability',
      '/courier/track',
      '/manifests/generate',
    ];
    if (blockedPrefixes.some((prefix) => params.endpoint.startsWith(prefix))) {
      await logShippingApiCall({
        context: params.context,
        endpoint: params.endpoint,
        method: params.method || 'GET',
        httpStatus: 403,
        success: false,
        requestSummary: { ...(params.requestSummary ?? {}), blocked_by_safe_test_mode: true },
        responseSummary: { test_mode: true },
        errorMessage: 'Blocked live Shiprocket call while Safe Test Mode is active.',
        durationMs: 0,
      });
      return {
        ok: false,
        status: 403,
        data: {} as T,
        errorMessage:
          'Safe Test Mode is active: production Shiprocket dispatch, AWB, label, and pickup APIs are strictly disabled.',
        rawSnippet: null,
        networkCode: 'SAFE_TEST_MODE_BLOCKED',
        isTimeout: false,
        endpoint: params.endpoint,
      };
    }
  }

  if (!isShiprocketConfigured()) {
    return {
      ok: false,
      status: 503,
      data: {} as T,
      errorMessage:
        'Shipping Provider Not Connected. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in AI Studio Secrets.',
      rawSnippet: null,
      networkCode: 'NOT_CONFIGURED',
      isTimeout: false,
      endpoint: params.endpoint,
    };
  }

  const method = params.method || 'GET';
  const timeoutMs = params.timeoutMs ?? 15000;
  let token: string;
  try {
    token = await getShiprocketToken(false, params.context);
  } catch (err: any) {
    const srErr = err instanceof ShiprocketAuthError ? err : null;
    return {
      ok: false,
      status: srErr?.httpStatus || 401,
      data: {} as T,
      errorMessage: srErr?.message || err?.message || 'Shiprocket authentication failed.',
      rawSnippet: srErr?.rawSnippet ?? null,
      networkCode: srErr?.networkCode ?? null,
      isTimeout: Boolean(srErr?.isTimeout),
      endpoint: '/auth/login',
    };
  }

  const startedAt = Date.now();

  const execute = async (authToken: string) =>
    fetch(`${SHIPROCKET_BASE}${params.endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: method === 'POST' ? JSON.stringify(params.body || {}) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

  let res: globalThis.Response;
  try {
    res = await execute(token);
  } catch (err: any) {
    const durationMs = Date.now() - startedAt;
    const netDiag = extractFetchDiagnostics(err);
    const httpStatus = netDiag.isTimeout ? 504 : 502;
    await logShippingApiCall({
      context: params.context,
      endpoint: params.endpoint,
      method,
      httpStatus,
      success: false,
      requestSummary: {
        ...(params.requestSummary ?? params.body ?? {}),
        network_code: netDiag.networkCode,
      },
      responseSummary: { is_timeout: netDiag.isTimeout },
      errorMessage: netDiag.message,
      durationMs,
    });
    return {
      ok: false,
      status: httpStatus,
      data: {} as T,
      errorMessage: netDiag.message,
      rawSnippet: null,
      networkCode: netDiag.networkCode,
      isTimeout: netDiag.isTimeout,
      endpoint: params.endpoint,
    };
  }

  if (res.status === 401) {
    try {
      token = await getShiprocketToken(true, params.context);
    } catch (err: any) {
      const srErr = err instanceof ShiprocketAuthError ? err : null;
      return {
        ok: false,
        status: srErr?.httpStatus || 401,
        data: {} as T,
        errorMessage:
          srErr?.message ||
          err?.message ||
          'Shiprocket token expired and re-authentication failed.',
        rawSnippet: srErr?.rawSnippet ?? null,
        networkCode: srErr?.networkCode ?? null,
        isTimeout: Boolean(srErr?.isTimeout),
        endpoint: '/auth/login',
      };
    }

    try {
      res = await execute(token);
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      const netDiag = extractFetchDiagnostics(err);
      const httpStatus = netDiag.isTimeout ? 504 : 502;
      await logShippingApiCall({
        context: params.context,
        endpoint: params.endpoint,
        method,
        httpStatus,
        success: false,
        requestSummary: {
          ...(params.requestSummary ?? params.body ?? {}),
          retried_after_401: true,
          network_code: netDiag.networkCode,
        },
        responseSummary: { is_timeout: netDiag.isTimeout },
        errorMessage: netDiag.message,
        durationMs,
      });
      return {
        ok: false,
        status: httpStatus,
        data: {} as T,
        errorMessage: netDiag.message,
        rawSnippet: null,
        networkCode: netDiag.networkCode,
        isTimeout: netDiag.isTimeout,
        endpoint: params.endpoint,
      };
    }
  }

  const parsed = await parseUpstreamResponse(res);
  const data: any = parsed.data;
  const durationMs = Date.now() - startedAt;

  // Shiprocket often returns HTTP 200 with logical failure flags (e.g. awb_assign_status: 0, label_created: 0, status_code >= 400)
  const awbStatusVal = data?.awb_assign_status;
  const awbAssignedOk = Number(awbStatusVal) === 1 || awbStatusVal === true;
  const logicalFailure =
    !res.ok ||
    (typeof data?.status_code === 'number' && data.status_code >= 400) ||
    (params.endpoint.includes('/courier/assign/awb') && !awbAssignedOk) ||
    (params.endpoint.includes('/courier/generate/label') &&
      (Number(data?.label_created) === 0 || !data?.label_url));

  const fallbackErr = !res.ok
    ? !parsed.isJson && parsed.rawSnippet
      ? `Shiprocket HTTP ${res.status} (${parsed.rawSnippet})`
      : `Shiprocket API error (HTTP ${res.status})`
    : 'Shiprocket returned HTTP 200 without operation confirmation.';

  const apiErr = logicalFailure ? extractShiprocketErrorMessage(data, fallbackErr) : null;

  await logShippingApiCall({
    context: params.context,
    endpoint: params.endpoint,
    method,
    httpStatus: res.status,
    success: !logicalFailure,
    requestSummary: params.requestSummary ?? params.body ?? {},
    responseSummary: {
      is_json: parsed.isJson,
      status_code: data?.status_code ?? null,
      message: data?.message ?? null,
      awb_assign_status: data?.awb_assign_status ?? null,
      awb_assign_error: data?.response?.data?.awb_assign_error ?? data?.awb_assign_error ?? null,
      awb_code:
        data?.response?.data?.awb_code ??
        data?.data?.awb_code ??
        data?.awb_code ??
        null,
      pickup_status: data?.pickup_status ?? null,
      label_created: data?.label_created ?? null,
      has_label_url: Boolean(data?.label_url),
      not_created: Array.isArray(data?.not_created) ? data.not_created.length : 0,
      ...(logicalFailure && parsed.rawSnippet ? { raw_snippet: parsed.rawSnippet } : {}),
    },
    errorMessage: apiErr,
    durationMs,
  });

  return {
    ok: res.ok && !(typeof data?.status_code === 'number' && data.status_code >= 400),
    status: res.status,
    data,
    errorMessage: apiErr,
    rawSnippet: parsed.rawSnippet,
    networkCode: null,
    isTimeout: false,
    endpoint: params.endpoint,
  };
}

export async function fetchShiprocketPickupLocations(context?: ApiLogContext) {
  const res = await shiprocketRequest<any>({
    endpoint: '/settings/company/pickup',
    method: 'GET',
    context,
    timeoutMs: 10000,
  });
  if (!res.ok) {
    return {
      ok: false as const,
      locations: [] as any[],
      error: res.errorMessage,
      status: res.status,
      rawSnippet: res.rawSnippet,
      networkCode: res.networkCode,
      isTimeout: res.isTimeout,
    };
  }
  const locations = res.data?.data?.shipping_address ?? [];
  return {
    ok: true as const,
    locations,
    status: res.status,
    error: null,
    rawSnippet: res.rawSnippet,
    networkCode: res.networkCode,
    isTimeout: false,
  };
}

export async function verifyShiprocketConnection(params?: {
  forceFreshAuth?: boolean;
  configuredPickupName?: string;
  context?: ApiLogContext;
}): Promise<{
  connected: boolean;
  statusLabel: 'Connected' | 'Not Connected';
  missingEnvVars: string[];
  pickupLocationConfigured: boolean;
  webhookSecretConfigured: boolean;
  pickupLocations: any[];
  matchedPickupLocation: any | null;
  error: string | null;
  warnings: string[];
  checkedAt: string;
}> {
  const checkedAt = new Date().toISOString();
  const missingEnvVars = getMissingShiprocketEnvVars();
  const webhookSecretConfigured = Boolean(process.env.SHIPROCKET_WEBHOOK_SECRET?.trim());
  const pickupName =
    params?.configuredPickupName?.trim() ||
    process.env.SHIPROCKET_PICKUP_LOCATION?.trim() ||
    '';

  if (!isShiprocketConfigured()) {
    return {
      connected: false,
      statusLabel: 'Not Connected',
      missingEnvVars,
      pickupLocationConfigured: Boolean(pickupName),
      webhookSecretConfigured,
      pickupLocations: [],
      matchedPickupLocation: null,
      error: `Missing Shiprocket server credentials (${missingEnvVars
        .filter((v) => v === 'SHIPROCKET_EMAIL' || v === 'SHIPROCKET_PASSWORD')
        .join(', ')}). Configure them in AI Studio Secrets to connect.`,
      warnings: [],
      checkedAt,
    };
  }

  try {
    if (params?.forceFreshAuth || !cachedToken || Date.now() >= cachedTokenExpiresAt) {
      await getShiprocketToken(true, params?.context);
    }
  } catch (err: any) {
    return {
      connected: false,
      statusLabel: 'Not Connected',
      missingEnvVars,
      pickupLocationConfigured: Boolean(pickupName),
      webhookSecretConfigured,
      pickupLocations: [],
      matchedPickupLocation: null,
      error:
        err?.message ||
        'Shiprocket authentication failed. Check SHIPROCKET_EMAIL, SHIPROCKET_PASSWORD, and API user access.',
      warnings: [],
      checkedAt,
    };
  }

  const locRes = await fetchShiprocketPickupLocations(params?.context);
  if (!locRes.ok) {
    return {
      connected: false,
      statusLabel: 'Not Connected',
      missingEnvVars,
      pickupLocationConfigured: Boolean(pickupName),
      webhookSecretConfigured,
      pickupLocations: [],
      matchedPickupLocation: null,
      error:
        locRes.error ||
        'Shiprocket token obtained, but account pickup check failed. Ensure KYC and API access are active.',
      warnings: [],
      checkedAt,
    };
  }

  const locations: any[] = Array.isArray(locRes.locations) ? locRes.locations : [];
  const matchedPickupLocation = pickupName
    ? locations.find(
        (l) => String(l.pickup_location || '').trim().toLowerCase() === pickupName.toLowerCase()
      ) || null
    : null;

  const warnings: string[] = [];
  if (locations.length === 0) {
    warnings.push(
      'No pickup warehouse addresses found in your Shiprocket account. Add a verified pickup address in Shiprocket Dashboard.'
    );
  } else if (pickupName && !matchedPickupLocation) {
    warnings.push(
      `Configured pickup location "${pickupName}" was not found in Shiprocket. Available: ${locations
        .map((l) => `"${l.pickup_location}"`)
        .join(', ')}.`
    );
  }
  if (!webhookSecretConfigured) {
    warnings.push(
      'SHIPROCKET_WEBHOOK_SECRET is not configured yet; tracking webhooks will reject incoming events until set.'
    );
  }

  return {
    connected: true,
    statusLabel: 'Connected',
    missingEnvVars,
    pickupLocationConfigured: Boolean(pickupName),
    webhookSecretConfigured,
    pickupLocations: locations,
    matchedPickupLocation,
    error: null,
    warnings,
    checkedAt,
  };
}

export async function checkShiprocketServiceability(params: {
  shiprocketOrderId?: string | number | null;
  pickupPostcode: string;
  deliveryPostcode: string;
  weightKg: number;
  cod: boolean;
  declaredValue: number;
  lengthCm?: number;
  breadthCm?: number;
  heightCm?: number;
  context?: ApiLogContext;
}): Promise<{
  ok: boolean;
  serviceable: boolean;
  couriers: CourierOption[];
  recommendedCourierId: number | null;
  message?: string | null;
  error?: string | null;
  upstreamStatus?: number | null;
  rawSnippet?: string | null;
  networkCode?: string | null;
}> {
  const buildManualParams = () => {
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
    return qs;
  };

  const parsedSrOrderId =
    params.shiprocketOrderId && /^\d+$/.test(String(params.shiprocketOrderId).trim())
      ? Number.parseInt(String(params.shiprocketOrderId).trim(), 10)
      : 0;

  let res: ShiprocketResponseMeta<any>;
  if (parsedSrOrderId > 0) {
    res = await shiprocketRequest<any>({
      endpoint: `/courier/serviceability/?order_id=${parsedSrOrderId}`,
      method: 'GET',
      context: params.context,
      timeoutMs: 12000,
      requestSummary: {
        mode: 'order_id',
        shiprocket_order_id: parsedSrOrderId,
      },
    });
    // Fallback to manual pincode + weight parameters if order_id serviceability returned empty or non-auth 4xx
    const orderCouriers = res.data?.data?.available_courier_companies ?? [];
    if (
      res.status !== 401 &&
      res.status !== 403 &&
      (!res.ok || orderCouriers.length === 0) &&
      params.pickupPostcode &&
      params.deliveryPostcode
    ) {
      const manualQs = buildManualParams();
      res = await shiprocketRequest<any>({
        endpoint: `/courier/serviceability/?${manualQs.toString()}`,
        method: 'GET',
        context: params.context,
        timeoutMs: 12000,
        requestSummary: {
          mode: 'manual_fallback',
          pickup_postcode: params.pickupPostcode,
          delivery_postcode: params.deliveryPostcode,
          weight_kg: params.weightKg,
          cod: params.cod,
        },
      });
    }
  } else {
    const manualQs = buildManualParams();
    res = await shiprocketRequest<any>({
      endpoint: `/courier/serviceability/?${manualQs.toString()}`,
      method: 'GET',
      context: params.context,
      timeoutMs: 12000,
      requestSummary: {
        mode: 'manual',
        pickup_postcode: params.pickupPostcode,
        delivery_postcode: params.deliveryPostcode,
        weight_kg: params.weightKg,
        cod: params.cod,
      },
    });
  }

  if (!res.ok) {
    // Shiprocket returns 404/422 for non-serviceable pincode pairs
    if (res.status === 404 || res.status === 422) {
      return {
        ok: true,
        serviceable: false,
        couriers: [],
        recommendedCourierId: null,
        message:
          res.errorMessage ||
          `Pincode ${params.deliveryPostcode} is currently not serviceable from ${params.pickupPostcode}.`,
        upstreamStatus: res.status,
        rawSnippet: res.rawSnippet,
        networkCode: res.networkCode,
      };
    }
    return {
      ok: false,
      serviceable: false,
      couriers: [],
      recommendedCourierId: null,
      error: res.errorMessage,
      upstreamStatus: res.status,
      rawSnippet: res.rawSnippet,
      networkCode: res.networkCode,
    };
  }

  const rawList = res.data?.data?.available_courier_companies ?? [];
  const recommendedRaw = Number(res.data?.data?.recommended_courier_company_id || 0);
  const couriers: CourierOption[] = rawList
    .filter((c: any) => Number(c.courier_company_id) > 0)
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

  const recommendedCourierId =
    recommendedRaw > 0 && couriers.some((c) => c.courier_company_id === recommendedRaw)
      ? recommendedRaw
      : couriers[0]?.courier_company_id ?? null;

  return {
    ok: true,
    serviceable: couriers.length > 0,
    couriers,
    recommendedCourierId,
    message:
      couriers.length === 0
        ? res.data?.message ||
          `No courier partners service delivery pincode ${params.deliveryPostcode} from pickup pincode ${params.pickupPostcode}.`
        : null,
    upstreamStatus: res.status,
  };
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

export function parseShiprocketCreateOrderResponse(res: {
  ok: boolean;
  data: any;
  errorMessage: string | null;
}):
  | {
      ok: true;
      orderId: string;
      shipmentId: string;
      courierCompanyId: number | null;
      courierName: string | null;
      awbCode: string | null;
    }
  | { ok: false; error: string } {
  const srOrderId = Number(res.data?.order_id || 0);
  const srShipmentId = Number(res.data?.shipment_id || 0);

  if (!res.ok || srOrderId <= 0 || srShipmentId <= 0) {
    return {
      ok: false,
      error: extractShiprocketErrorMessage(
        res.data,
        res.errorMessage || 'Shiprocket shipment creation did not return a valid order_id and shipment_id.'
      ),
    };
  }

  const awbRaw = res.data?.awb_code ? String(res.data.awb_code).trim() : '';
  return {
    ok: true,
    orderId: String(srOrderId),
    shipmentId: String(srShipmentId),
    courierCompanyId: Number(res.data?.courier_company_id || 0) || null,
    courierName: res.data?.courier_name ? String(res.data.courier_name).trim() : null,
    awbCode: awbRaw || null,
  };
}

export async function fetchShiprocketOrderById(params: {
  shiprocketOrderId: string | number;
  context?: ApiLogContext;
}): Promise<{
  ok: boolean;
  statusCode: number;
  networkCode: string | null;
  shipmentId: string | null;
  awbCode: string | null;
  courierCompanyId: number | null;
  courierName: string | null;
  labelUrl: string | null;
  status: string | null;
  raw: any;
  rawSnippet: string | null;
  error: string | null;
}> {
  const cleanId = String(params.shiprocketOrderId || '').trim();
  if (!cleanId) {
    return {
      ok: false,
      statusCode: 400,
      networkCode: null,
      shipmentId: null,
      awbCode: null,
      courierCompanyId: null,
      courierName: null,
      labelUrl: null,
      status: null,
      raw: null,
      rawSnippet: null,
      error: 'Missing Shiprocket order ID.',
    };
  }

  const res = await shiprocketRequest<any>({
    endpoint: `/orders/show/${encodeURIComponent(cleanId)}`,
    method: 'GET',
    context: params.context,
    timeoutMs: 10000,
    requestSummary: { shiprocket_order_id: cleanId },
  });

  if (!res.ok || !res.data?.data) {
    return {
      ok: false,
      statusCode: res.status,
      networkCode: res.networkCode,
      shipmentId: null,
      awbCode: null,
      courierCompanyId: null,
      courierName: null,
      labelUrl: null,
      status: null,
      raw: res.data,
      rawSnippet: res.rawSnippet,
      error: res.errorMessage || 'Unable to fetch Shiprocket order details.',
    };
  }

  const ord = res.data.data;
  const firstShipment = Array.isArray(ord.shipments) ? ord.shipments[0] : ord.shipments || null;
  const shipmentIdNum = Number(firstShipment?.id || ord.shipment_id || 0);
  const awbRaw = String(firstShipment?.awb || firstShipment?.awb_code || ord.awb_code || '').trim();
  const courierIdNum = Number(firstShipment?.courier_company_id || ord.courier_company_id || 0);
  const courierName = String(
    firstShipment?.courier || firstShipment?.courier_name || ord.courier_name || ''
  ).trim();
  const labelUrlRaw = String(firstShipment?.label_url || ord.label_url || '').trim();

  return {
    ok: true,
    statusCode: res.status,
    networkCode: res.networkCode,
    shipmentId: shipmentIdNum > 0 ? String(shipmentIdNum) : null,
    awbCode: awbRaw || null,
    courierCompanyId: courierIdNum > 0 ? courierIdNum : null,
    courierName: courierName || null,
    labelUrl: isAllowedShiprocketDocumentUrl(labelUrlRaw) ? labelUrlRaw : null,
    status: ord.status ? String(ord.status) : null,
    raw: ord,
    rawSnippet: res.rawSnippet,
    error: null,
  };
}

export async function assignShiprocketAwb(params: {
  shipmentId: string | number;
  courierId: number;
  context?: ApiLogContext;
}): Promise<ShiprocketResponseMeta<any>> {
  const rawShipment = String(params.shipmentId ?? '').trim();
  const rawCourier = String(params.courierId ?? '').trim();
  const numericShipmentId = /^\d+$/.test(rawShipment) ? Number.parseInt(rawShipment, 10) : NaN;
  const numericCourierId = /^\d+$/.test(rawCourier) ? Number.parseInt(rawCourier, 10) : NaN;

  if (!Number.isInteger(numericShipmentId) || numericShipmentId <= 0) {
    return {
      ok: false,
      status: 400,
      data: {},
      errorMessage: `Invalid Shiprocket shipment_id ("${rawShipment || 'empty'}"). Must be a positive integer.`,
      rawSnippet: null,
      networkCode: 'INVALID_SHIPMENT_ID',
      isTimeout: false,
      endpoint: '/courier/assign/awb',
    };
  }

  if (!Number.isInteger(numericCourierId) || numericCourierId <= 0) {
    return {
      ok: false,
      status: 400,
      data: {},
      errorMessage: `Invalid Shiprocket courier_id ("${rawCourier || 'empty'}"). Select a serviceable courier first.`,
      rawSnippet: null,
      networkCode: 'INVALID_COURIER_ID',
      isTimeout: false,
      endpoint: '/courier/assign/awb',
    };
  }

  const body: Record<string, unknown> = {
    shipment_id: numericShipmentId,
    courier_id: numericCourierId,
  };

  return shiprocketRequest<any>({
    endpoint: '/courier/assign/awb',
    method: 'POST',
    body,
    context: params.context,
    timeoutMs: 18000,
    requestSummary: body,
  });
}

export function parseShiprocketAwbResponse(res: {
  ok: boolean;
  status?: number;
  data: any;
  errorMessage: string | null;
  rawSnippet?: string | null;
}):
  | {
      ok: true;
      awbCode: string;
      courierCompanyId: number | null;
      courierName: string | null;
      shipmentId: string | null;
    }
  | { ok: false; error: string; alreadyAssignedHint: boolean } {
  const dataNode = res.data?.response?.data ?? res.data?.data ?? null;
  const awbStatusRaw = res.data?.awb_assign_status;
  const awbStatusOk = Number(awbStatusRaw) === 1 || awbStatusRaw === true;
  const awbCode = String(dataNode?.awb_code ?? res.data?.awb_code ?? '').trim();

  if (!res.ok || !awbStatusOk || !awbCode) {
    const err = extractShiprocketErrorMessage(
      res.data,
      res.errorMessage ||
        (res.rawSnippet
          ? `Shiprocket AWB error (HTTP ${res.status ?? 502}): ${res.rawSnippet}`
          : 'Shiprocket did not assign an AWB. Check Shiprocket wallet balance, KYC verification, courier serviceability, or pickup location.')
    );
    const alreadyAssignedHint = /already\s+(assigned|generated)/i.test(err);
    return { ok: false, error: err, alreadyAssignedHint };
  }

  return {
    ok: true,
    awbCode,
    courierCompanyId: Number(dataNode?.courier_company_id || 0) || null,
    courierName: dataNode?.courier_name ? String(dataNode.courier_name).trim() : null,
    shipmentId: Number(dataNode?.shipment_id || 0) > 0 ? String(Number(dataNode.shipment_id)) : null,
  };
}

export async function generateShiprocketLabel(params: {
  shipmentId: string | number;
  context?: ApiLogContext;
}) {
  const numericShipmentId = Number.parseInt(String(params.shipmentId ?? '').trim(), 10);
  if (!Number.isInteger(numericShipmentId) || numericShipmentId <= 0) {
    return {
      ok: false,
      status: 400,
      data: {},
      errorMessage: 'Invalid Shiprocket shipment_id for label generation.',
      rawSnippet: null,
      networkCode: 'INVALID_SHIPMENT_ID',
      isTimeout: false,
      endpoint: '/courier/generate/label',
    };
  }
  return shiprocketRequest<any>({
    endpoint: '/courier/generate/label',
    method: 'POST',
    body: { shipment_id: [numericShipmentId] },
    context: params.context,
    timeoutMs: 15000,
    requestSummary: { shipment_id: [numericShipmentId] },
  });
}

export function parseShiprocketLabelResponse(
  res: { ok: boolean; status?: number; data: any; errorMessage: string | null; rawSnippet?: string | null },
  expectedShipmentId?: string | number
): { ok: true; labelUrl: string; message: string | null } | { ok: false; error: string } {
  const rawSnippet = typeof res.rawSnippet === 'string' ? res.rawSnippet : '';
  const dataStr = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || {});
  if (/<!doctype|<html|Starting Server/i.test(rawSnippet) || /<!doctype|<html|Starting Server/i.test(dataStr)) {
    return {
      ok: false,
      error: `Shiprocket label API returned an HTML startup or error page (HTTP ${res.status || 200}) instead of a valid JSON/PDF response.`,
    };
  }

  const labelUrl = res.data?.label_url ? String(res.data.label_url).trim() : '';
  const labelCreated = res.data?.label_created;
  const notCreated = Array.isArray(res.data?.not_created) ? res.data.not_created : [];
  const rejectedThisShipment =
    expectedShipmentId !== undefined &&
    notCreated.some((entry: any) =>
      typeof entry === 'object' && entry !== null
        ? Number(entry.shipment_id) === Number(expectedShipmentId)
        : Number(entry) === Number(expectedShipmentId)
    );

  if (!res.ok || Number(labelCreated) === 0 || rejectedThisShipment || !labelUrl) {
    return {
      ok: false,
      error: extractShiprocketErrorMessage(
        res.data,
        res.errorMessage || 'Shiprocket did not return an official shipping label PDF URL.'
      ),
    };
  }

  if (!isAllowedShiprocketDocumentUrl(labelUrl)) {
    return {
      ok: false,
      error: 'Shiprocket returned a label URL outside the trusted shipping CDN allowlist.',
    };
  }

  return {
    ok: true,
    labelUrl,
    message: typeof res.data?.response === 'string' ? res.data.response : null,
  };
}

export async function requestShiprocketPickup(params: {
  shipmentId: string | number;
  pickupDate?: string;
  context?: ApiLogContext;
}) {
  const rawShipment = String(params.shipmentId ?? '').trim();
  const numericShipmentId = /^\d+$/.test(rawShipment) ? Number.parseInt(rawShipment, 10) : NaN;
  if (!Number.isInteger(numericShipmentId) || numericShipmentId <= 0) {
    return {
      ok: false,
      status: 400,
      data: {},
      errorMessage: 'Invalid Shiprocket shipment_id for pickup request.',
      rawSnippet: null,
      networkCode: 'INVALID_SHIPMENT_ID',
      isTimeout: false,
      endpoint: '/courier/generate/pickup',
    };
  }
  const body: Record<string, unknown> = { shipment_id: [numericShipmentId] };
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
  const rawShipment = String(params.shipmentId ?? '').trim();
  const numericShipmentId = /^\d+$/.test(rawShipment) ? Number.parseInt(rawShipment, 10) : NaN;
  if (!Number.isInteger(numericShipmentId) || numericShipmentId <= 0) {
    return {
      ok: false,
      status: 400,
      data: {},
      errorMessage: 'Invalid Shiprocket shipment_id for manifest generation.',
      rawSnippet: null,
      networkCode: 'INVALID_SHIPMENT_ID',
      isTimeout: false,
      endpoint: '/manifests/generate',
    };
  }
  return shiprocketRequest<any>({
    endpoint: '/manifests/generate',
    method: 'POST',
    body: { shipment_id: [numericShipmentId] },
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
  const code = Number(statusCode || 0);

  if (s.includes('RTO DELIVERED') || s === 'RETURNED' || code === 10) {
    return { orderStatus: 'returned', shipmentStatus: 'rto_delivered', displayLabel: 'RTO' };
  }
  if (s.includes('RTO') || [9, 14, 15, 16].includes(code)) {
    return { orderStatus: 'rto', shipmentStatus: 'rto', displayLabel: 'RTO' };
  }
  if (s.includes('CANCEL') || code === 8) {
    return { orderStatus: 'cancelled', shipmentStatus: 'cancelled', displayLabel: 'Cancelled' };
  }
  if (s.includes('DELIVERED') && !s.includes('UNDELIVERED') && !s.includes('OUT FOR')) {
    return { orderStatus: 'delivered', shipmentStatus: 'delivered', displayLabel: 'Delivered' };
  }
  if (code === 7) {
    return { orderStatus: 'delivered', shipmentStatus: 'delivered', displayLabel: 'Delivered' };
  }
  if (
    s.includes('UNDELIVERED') ||
    s.includes('DELIVERY FAILED') ||
    s.includes('FAILED') ||
    s.includes('NDR') ||
    s.includes('EXCEPTION') ||
    code === 21 ||
    code === 22
  ) {
    return {
      orderStatus: 'out_for_delivery',
      shipmentStatus: 'delivery_failed',
      displayLabel: 'Delivery Failed',
    };
  }
  if (s.includes('OUT FOR DELIVERY') || code === 17) {
    return {
      orderStatus: 'out_for_delivery',
      shipmentStatus: 'out_for_delivery',
      displayLabel: 'Out for Delivery',
    };
  }
  if (s.includes('IN TRANSIT') || s.includes('REACHED') || code === 18 || code === 38) {
    return { orderStatus: 'in_transit', shipmentStatus: 'in_transit', displayLabel: 'In Transit' };
  }
  if (s.includes('PICKED UP') || s.includes('SHIPPED') || code === 6 || code === 42) {
    return { orderStatus: 'shipped', shipmentStatus: 'picked_up', displayLabel: 'Picked Up' };
  }
  if (
    s.includes('PICKUP SCHEDULED') ||
    s.includes('PICKUP QUEUED') ||
    s.includes('OUT FOR PICKUP') ||
    [19, 20, 43].includes(code)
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

const DISPATCHED_SHIPMENT_STATUSES = new Set([
  'shipped',
  'picked_up',
  'in_transit',
  'out_for_delivery',
  'delivery_failed',
  'delivered',
  'rto',
  'rto_delivered',
  'returned',
]);

export function isDispatchedShipmentStatus(rawStatus?: string | null): boolean {
  if (!rawStatus) return false;
  const norm = String(rawStatus).toLowerCase().trim().replace(/\s+/g, '_');
  if (DISPATCHED_SHIPMENT_STATUSES.has(norm)) return true;
  if (
    norm.includes('picked_up') ||
    norm.includes('shipped') ||
    norm.includes('in_transit') ||
    norm.includes('out_for_delivery') ||
    norm.includes('delivered') ||
    norm.includes('rto')
  ) {
    return true;
  }
  return false;
}

export async function verifyPreDispatchShipmentStatus(params: {
  shipment: any;
  isTestMode: boolean;
  context?: ApiLogContext;
}): Promise<{
  cancellable: boolean;
  isDispatched: boolean;
  verifiedStatus: string;
  source: 'database' | 'shiprocket_live' | 'shiprocket_test' | 'shiprocket_error';
  verificationError?: string;
}> {
  const { shipment, isTestMode, context } = params;
  if (!shipment) {
    return {
      cancellable: true,
      isDispatched: false,
      verifiedStatus: 'none',
      source: 'database',
    };
  }

  const dbStatus = String(shipment.status || 'pending');
  if (isDispatchedShipmentStatus(dbStatus)) {
    return {
      cancellable: false,
      isDispatched: true,
      verifiedStatus: dbStatus,
      source: 'database',
    };
  }

  if (dbStatus.toLowerCase() === 'cancelled') {
    return {
      cancellable: true,
      isDispatched: false,
      verifiedStatus: 'cancelled',
      source: 'database',
    };
  }

  const isTestShip = isTestMode || isTestShipmentRecord(shipment);
  if (isTestShip) {
    await logShippingApiCall({
      context,
      endpoint: '/test/verify-pre-dispatch',
      method: 'GET',
      httpStatus: 200,
      success: true,
      requestSummary: {
        shipment_id: shipment.provider_shipment_id || shipment.id,
        awb_code: shipment.awb_code || null,
        test_mode: true,
      },
      responseSummary: {
        verified_status: dbStatus,
        dispatched: false,
      },
      durationMs: 2,
    });

    return {
      cancellable: true,
      isDispatched: false,
      verifiedStatus: dbStatus,
      source: 'shiprocket_test',
    };
  }

  if (shipment.awb_code) {
    const trackRes = await trackShiprocketAwb({
      awbCode: String(shipment.awb_code),
      context,
    });
    if (!trackRes.ok) {
      return {
        cancellable: false,
        isDispatched: false,
        verifiedStatus: dbStatus,
        source: 'shiprocket_error',
        verificationError:
          trackRes.errorMessage || 'Could not verify live AWB status from Shiprocket.',
      };
    }

    const trackingData = trackRes.data?.tracking_data;
    const shipmentTrack = Array.isArray(trackingData?.shipment_track)
      ? trackingData.shipment_track[0]
      : null;
    const liveRaw =
      shipmentTrack?.current_status ||
      trackingData?.shipment_status ||
      trackingData?.track_status_text ||
      '';
    const mapped = mapShiprocketStatus(String(liveRaw), Number(trackingData?.shipment_status || 0));
    if (isDispatchedShipmentStatus(mapped.shipmentStatus) || isDispatchedShipmentStatus(mapped.orderStatus)) {
      return {
        cancellable: false,
        isDispatched: true,
        verifiedStatus: mapped.shipmentStatus,
        source: 'shiprocket_live',
      };
    }

    return {
      cancellable: true,
      isDispatched: false,
      verifiedStatus: mapped.shipmentStatus || dbStatus,
      source: 'shiprocket_live',
    };
  }

  if (shipment.provider_order_id && /^\d+$/.test(String(shipment.provider_order_id))) {
    const ordRes = await fetchShiprocketOrderById({
      shiprocketOrderId: String(shipment.provider_order_id),
      context,
    });
    if (!ordRes.ok) {
      return {
        cancellable: false,
        isDispatched: false,
        verifiedStatus: dbStatus,
        source: 'shiprocket_error',
        verificationError:
          ordRes.error || 'Could not verify Shiprocket order status prior to cancellation.',
      };
    }
    const orderNode = ordRes.raw?.data ?? ordRes.raw ?? {};
    const liveRaw = String(orderNode?.status || '');
    const mapped = mapShiprocketStatus(liveRaw, Number(orderNode?.status_code || 0));
    if (isDispatchedShipmentStatus(mapped.shipmentStatus) || isDispatchedShipmentStatus(mapped.orderStatus)) {
      return {
        cancellable: false,
        isDispatched: true,
        verifiedStatus: mapped.shipmentStatus,
        source: 'shiprocket_live',
      };
    }
    return {
      cancellable: true,
      isDispatched: false,
      verifiedStatus: mapped.shipmentStatus || dbStatus,
      source: 'shiprocket_live',
    };
  }

  return {
    cancellable: true,
    isDispatched: false,
    verifiedStatus: dbStatus,
    source: 'database',
  };
}

export async function cancelShiprocketOrderOrAwb(params: {
  shipment?: any;
  shiprocketOrderId?: string | null;
  awbCode?: string | null;
  simulateFailure?: string | null;
  context?: ApiLogContext;
}): Promise<{
  ok: boolean;
  status: number;
  simulated: boolean;
  verifiedCancelled: boolean;
  shiprocketStatus: string | null;
  error: string | null;
  rawResponse: Record<string, unknown>;
}> {
  const { shipment, simulateFailure, context } = params;
  const orderIdStr = String(
    params.shiprocketOrderId ?? shipment?.provider_order_id ?? ''
  ).trim();
  const awbStr = String(params.awbCode ?? shipment?.awb_code ?? '').trim();

  const isTestModeOrRecord =
    isRuntimeShiprocketTestMode() || isTestShipmentRecord(shipment);

  if (isTestModeOrRecord) {
    if (simulateFailure && simulateFailure.trim().length > 0) {
      const errMsg = `[TEST] ${simulateFailure.trim()}`;
      await logShippingApiCall({
        context,
        endpoint: '/test/orders/cancel',
        method: 'POST',
        httpStatus: 502,
        success: false,
        requestSummary: {
          test_mode: true,
          shiprocket_order_id: orderIdStr || null,
          awb_code: awbStr || null,
          simulated_failure: true,
        },
        responseSummary: {
          cancelled: false,
          error: errMsg,
        },
        errorMessage: errMsg,
        durationMs: 12,
      });
      return {
        ok: false,
        status: 502,
        simulated: true,
        verifiedCancelled: false,
        shiprocketStatus: null,
        error: errMsg,
        rawResponse: {
          test_mode: true,
          simulated: true,
          simulated_failure: true,
          message: errMsg,
        },
      };
    }

    await logShippingApiCall({
      context,
      endpoint: '/test/orders/cancel',
      method: 'POST',
      httpStatus: 200,
      success: true,
      requestSummary: {
        test_mode: true,
        shiprocket_order_id: orderIdStr || null,
        awb_code: awbStr || null,
      },
      responseSummary: {
        cancelled: true,
        status: 'CANCELLED (TEST)',
      },
      durationMs: 8,
    });

    return {
      ok: true,
      status: 200,
      simulated: true,
      verifiedCancelled: true,
      shiprocketStatus: 'CANCELLED (TEST)',
      error: null,
      rawResponse: {
        test_mode: true,
        simulated: true,
        status_code: 200,
        cancelled_order_id: orderIdStr || null,
        cancelled_awb: awbStr || null,
        message: 'Simulated Shiprocket Safe Test Mode cancellation verified.',
      },
    };
  }

  const numericOrderId = /^\d+$/.test(orderIdStr) ? Number.parseInt(orderIdStr, 10) : null;
  if (!numericOrderId && !awbStr) {
    return {
      ok: false,
      status: 400,
      simulated: false,
      verifiedCancelled: false,
      shiprocketStatus: null,
      error: 'Missing Shiprocket order ID and AWB code for live cancellation.',
      rawResponse: {},
    };
  }

  let cancelOrderResponse: any = null;
  if (numericOrderId) {
    const res = await shiprocketRequest<any>({
      endpoint: '/orders/cancel',
      method: 'POST',
      body: { ids: [numericOrderId] },
      context,
      requestSummary: { ids: [numericOrderId] },
    });

    const rawSnippet = typeof res.rawSnippet === 'string' ? res.rawSnippet : '';
    const dataText = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || {});
    if (/<!doctype|<html|Starting Server/i.test(rawSnippet) || /<!doctype|<html/i.test(dataText)) {
      return {
        ok: false,
        status: 502,
        simulated: false,
        verifiedCancelled: false,
        shiprocketStatus: null,
        error: 'Shiprocket cancel API returned invalid HTML instead of JSON confirmation.',
        rawResponse: { rawSnippet: rawSnippet.slice(0, 200) },
      };
    }

    const explicitFailure =
      !res.ok ||
      res.data?.error ||
      (res.data?.status_code && Number(res.data.status_code) >= 400) ||
      (res.data?.status && Number(res.data.status) >= 400);

    if (explicitFailure) {
      const errMsg = extractShiprocketErrorMessage(
        res.data,
        res.errorMessage || 'Shiprocket rejected order cancellation request.'
      );
      return {
        ok: false,
        status: res.status || 502,
        simulated: false,
        verifiedCancelled: false,
        shiprocketStatus: null,
        error: errMsg,
        rawResponse: (res.data && typeof res.data === 'object' ? res.data : { raw: dataText.slice(0, 300) }) as Record<string, unknown>,
      };
    }
    cancelOrderResponse = res.data;
  }

  let cancelAwbResponse: any = null;
  if (awbStr && !awbStr.startsWith('TEST-')) {
    const awbRes = await shiprocketRequest<any>({
      endpoint: '/orders/cancel/shipment/awbs',
      method: 'POST',
      body: { awbs: [awbStr] },
      context,
      requestSummary: { awbs: [awbStr] },
    });
    cancelAwbResponse = awbRes.data ?? null;
    if (!awbRes.ok && !cancelOrderResponse) {
      return {
        ok: false,
        status: awbRes.status || 502,
        simulated: false,
        verifiedCancelled: false,
        shiprocketStatus: null,
        error: extractShiprocketErrorMessage(
          awbRes.data,
          awbRes.errorMessage || 'Shiprocket AWB cancellation failed.'
        ),
        rawResponse: { awbResponse: awbRes.data },
      };
    }
  }

  let verifiedStatus = 'CANCELED';
  if (numericOrderId) {
    const verifyRes = await fetchShiprocketOrderById({
      shiprocketOrderId: String(numericOrderId),
      context,
    });
    if (verifyRes.ok) {
      const orderNode = verifyRes.raw?.data ?? verifyRes.raw ?? {};
      const liveStatus = String(orderNode?.status || '');
      const statusCode = Number(orderNode?.status_code || 0);
      if (isDispatchedShipmentStatus(liveStatus)) {
        return {
          ok: false,
          status: 409,
          simulated: false,
          verifiedCancelled: false,
          shiprocketStatus: liveStatus,
          error: `Shiprocket shows shipment is already dispatched (${liveStatus}) and could not be cancelled.`,
          rawResponse: { verify: orderNode },
        };
      }
      if (liveStatus) verifiedStatus = liveStatus;
      if (statusCode !== 8 && !liveStatus.toUpperCase().includes('CANCEL') && !cancelOrderResponse?.message) {
        return {
          ok: false,
          status: 502,
          simulated: false,
          verifiedCancelled: false,
          shiprocketStatus: liveStatus || null,
          error: `Shiprocket returned status "${liveStatus || statusCode}" instead of CANCELED.`,
          rawResponse: { cancelOrderResponse, verify: orderNode },
        };
      }
    }
  }

  return {
    ok: true,
    status: 200,
    simulated: false,
    verifiedCancelled: true,
    shiprocketStatus: verifiedStatus,
    error: null,
    rawResponse: {
      cancelOrderResponse,
      cancelAwbResponse,
      verifiedStatus,
    },
  };
}
