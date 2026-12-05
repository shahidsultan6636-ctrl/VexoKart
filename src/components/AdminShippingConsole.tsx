import React, { useCallback, useEffect, useState } from 'react';
import {
  Truck,
  PackageCheck,
  Search,
  MapPin,
  FileText,
  Download,
  CalendarClock,
  RefreshCw,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Settings,
  Terminal,
  ClipboardList,
  Phone,
  PlugZap,
  Eye,
  CreditCard,
  ShieldCheck,
  RotateCcw,
  FileSpreadsheet,
  Banknote,
  Clock,
  XCircle,
  Loader2,
  FlaskConical,
  Trash2,
} from 'lucide-react';
import { ShippingLabelModal } from './ShippingLabelModal';
import { AdminCancellationsPanel } from './AdminCancellationsPanel';
import type {
  CourierOption,
  OneClickStepState,
  OneClickWorkflowResponse,
  OrderRecord,
  PaymentMethod,
  PaymentStatus,
  RazorpayMode,
  RefundTrackingStatus,
  SellerAddressConfig,
  ShippingApiLogRecord,
  ShippingLabelLayout,
  ShippingLabelSource,
  ShiprocketMode,
} from '../types/vexokart';

interface AdminShippingConsoleProps {
  accessToken: string;
  onOrdersUpdated?: () => void;
}

type OrderTabKey =
  | 'new'
  | 'confirmed'
  | 'ready_to_ship'
  | 'awb_generated'
  | 'pickup_scheduled'
  | 'shipped'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'rto_returns'
  | 'cancelled';

const ORDER_TABS: Array<{ key: OrderTabKey; label: string }> = [
  { key: 'new', label: 'New Orders' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'ready_to_ship', label: 'Ready to Ship' },
  { key: 'awb_generated', label: 'AWB Generated' },
  { key: 'pickup_scheduled', label: 'Pickup Scheduled' },
  { key: 'shipped', label: 'Shipped' },
  { key: 'in_transit', label: 'In Transit' },
  { key: 'out_for_delivery', label: 'Out for Delivery' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'rto_returns', label: 'RTO' },
  { key: 'cancelled', label: 'Cancelled' },
];

interface SellerInfo {
  storeName: string;
  gstin: string;
  supportPhone: string;
  supportEmail: string;
  envPickupLocation?: string | null;
  pickupLocationName: string;
  pickupAddress: SellerAddressConfig;
  returnAddress: Omit<SellerAddressConfig, 'pickup_location_name' | 'email'>;
}

function getActiveShipmentForOrder(order: OrderRecord | null | undefined) {
  const active = (order?.shipments ?? []).filter((s) => s.status !== 'cancelled');
  if (active.length === 0) return null;
  return active.find((s) => Boolean(s.awb_code)) || active[0];
}

function getActiveLabelForOrder(
  order: OrderRecord | null | undefined,
  shipmentId?: string | null,
  field: 'label_url' | 'manifest_url' = 'label_url'
) {
  const labels = [...(order?.shipping_labels ?? [])].sort(
    (a, b) => new Date(b.generated_at || 0).getTime() - new Date(a.generated_at || 0).getTime()
  );
  if (shipmentId) {
    const exact = labels.find((l) => l.shipment_id === shipmentId && Boolean(l[field]));
    if (exact) return exact;
  }
  const anyField = labels.find((l) => Boolean(l[field]));
  if (anyField) return anyField;
  if (shipmentId) {
    const byShipment = labels.find((l) => l.shipment_id === shipmentId);
    if (byShipment) return byShipment;
  }
  return labels[0] || null;
}

function isSimulatedShipmentRecord(shipment: any, label?: any): boolean {
  if (!shipment && !label) return false;
  const raw = shipment?.raw_response as Record<string, any> | undefined;
  if (raw && (raw.test_mode === true || raw.simulated === true)) return true;
  const awb = String(shipment?.awb_code || '');
  const ordId = String(shipment?.provider_order_id || '');
  const shpId = String(shipment?.provider_shipment_id || '');
  const lblUrl = String(label?.label_url || '');
  return (
    awb.startsWith('TEST-AWB-') ||
    ordId.startsWith('TEST-ORD-') ||
    shpId.startsWith('TEST-SHP-') ||
    lblUrl.startsWith('test://')
  );
}

interface DerivedDispatchStep {
  key: string;
  label: string;
  status: OneClickStepState | 'running';
  detail: string;
}

function deriveOrderWorkflowSteps(
  order: OrderRecord,
  workflow: OneClickWorkflowResponse | undefined,
  isRunningOneClick: boolean,
  shiprocketMode: ShiprocketMode
): DerivedDispatchStep[] {
  const shipment = getActiveShipmentForOrder(order);
  const label = getActiveLabelForOrder(order, shipment?.id, 'label_url');
  const isSim = shiprocketMode === 'test' || isSimulatedShipmentRecord(shipment, label);
  const latestPickup =
    (order.pickup_requests ?? []).find((p) => !shipment || p.shipment_id === shipment.id) ||
    (order.pickup_requests ?? [])[0] ||
    null;

  const wfSteps = workflow?.steps;

  const orderCreatedDone =
    wfSteps?.shiprocketOrderCreated?.status === 'completed' ||
    Boolean(shipment?.provider_order_id && shipment?.provider_shipment_id);
  const courierDone =
    wfSteps?.courierAssigned?.status === 'completed' ||
    Boolean(shipment?.courier_company_id || shipment?.courier_name);
  const awbDone = wfSteps?.awbGenerated?.status === 'completed' || Boolean(shipment?.awb_code);
  const labelDone = wfSteps?.shippingLabelGenerated?.status === 'completed' || Boolean(label?.label_url);
  const pickupScheduledDone =
    latestPickup?.pickup_status === 'scheduled' ||
    wfSteps?.pickupConfirmed?.status === 'completed' ||
    ['pickup_scheduled', 'shipped', 'in_transit', 'out_for_delivery', 'delivered'].includes(
      order.status
    );
  const pickupRequestedDone =
    pickupScheduledDone ||
    wfSteps?.pickupRequested?.status === 'completed' ||
    Boolean(latestPickup);

  const items: DerivedDispatchStep[] = [
    {
      key: 'shiprocketOrderCreated',
      label: 'Shiprocket Order Created',
      status: wfSteps?.shiprocketOrderCreated?.status
        ? orderCreatedDone
          ? 'completed'
          : wfSteps.shiprocketOrderCreated.status
        : orderCreatedDone
        ? 'completed'
        : 'pending',
      detail:
        wfSteps?.shiprocketOrderCreated?.detail ||
        (orderCreatedDone
          ? `Order #${shipment?.provider_order_id} · Shipment #${shipment?.provider_shipment_id}`
          : 'Creates Shiprocket order once without duplicates'),
    },
    {
      key: 'courierAssigned',
      label: 'Courier Assigned',
      status: wfSteps?.courierAssigned?.status
        ? courierDone
          ? 'completed'
          : wfSteps.courierAssigned.status
        : courierDone
        ? 'completed'
        : 'pending',
      detail:
        wfSteps?.courierAssigned?.detail ||
        (courierDone
          ? `${shipment?.courier_name || 'Courier'}${
              shipment?.courier_company_id ? ` (ID #${shipment.courier_company_id})` : ''
            }`
          : 'Checks live pincode serviceability & selects courier'),
    },
    {
      key: 'awbGenerated',
      label: 'AWB Generated',
      status: wfSteps?.awbGenerated?.status
        ? awbDone
          ? 'completed'
          : wfSteps.awbGenerated.status
        : awbDone
        ? 'completed'
        : 'pending',
      detail:
        wfSteps?.awbGenerated?.detail ||
        (awbDone ? `AWB ${shipment?.awb_code}` : 'Assigns verified Shiprocket AWB tracking code'),
    },
    {
      key: 'shippingLabelGenerated',
      label: 'Shipping Label Generated',
      status: wfSteps?.shippingLabelGenerated?.status
        ? labelDone
          ? 'completed'
          : wfSteps.shippingLabelGenerated.status
        : labelDone
        ? 'completed'
        : 'pending',
      detail:
        wfSteps?.shippingLabelGenerated?.detail ||
        (labelDone
          ? isSim
            ? 'TEST ONLY sample label PDF ready (not for dispatch)'
            : 'Official Shiprocket label PDF ready'
          : 'Generates downloadable shipping PDF label'),
    },
    {
      key: 'pickupRequested',
      label: 'Pickup Requested',
      status:
        wfSteps?.pickupRequested?.status === 'skipped'
          ? 'skipped'
          : isSim && awbDone && !pickupRequestedDone
          ? 'skipped'
          : pickupRequestedDone
          ? 'completed'
          : wfSteps?.pickupRequested?.status || 'pending',
      detail:
        wfSteps?.pickupRequested?.detail ||
        (isSim
          ? 'Disabled in Safe Test Mode (no real pickup requested)'
          : pickupRequestedDone
          ? 'Pickup request submitted to Shiprocket'
          : 'Requests courier pickup automatically after label'),
    },
    {
      key: 'pickupConfirmed',
      label: 'Pickup Confirmed',
      status:
        wfSteps?.pickupConfirmed?.status === 'skipped'
          ? 'skipped'
          : isSim && awbDone && !pickupScheduledDone
          ? 'skipped'
          : pickupScheduledDone
          ? 'completed'
          : latestPickup?.pickup_status === 'failed'
          ? 'failed'
          : wfSteps?.pickupConfirmed?.status || 'pending',
      detail:
        wfSteps?.pickupConfirmed?.status === 'skipped'
          ? wfSteps.pickupConfirmed.detail
          : isSim && !pickupScheduledDone
          ? 'Skipped in Safe Test Mode (no courier booked or fee charged)'
          : pickupScheduledDone
          ? wfSteps?.pickupConfirmed?.detail ||
            (latestPickup?.pickup_token_number
              ? `Confirmed (Token: ${latestPickup.pickup_token_number})`
              : 'Confirmed by Shiprocket')
          : latestPickup?.pickup_status === 'failed'
          ? latestPickup.failure_reason || wfSteps?.pickupConfirmed?.detail || 'Pickup confirmation failed'
          : wfSteps?.pickupConfirmed?.detail || 'Awaiting Shiprocket pickup confirmation',
    },
  ];

  if (isRunningOneClick) {
    let markedRunning = false;
    return items.map((step) => {
      if (!markedRunning && step.status !== 'completed' && step.status !== 'skipped') {
        markedRunning = true;
        return {
          ...step,
          status: 'running',
          detail: isSim ? 'Running Safe Test Mode simulation...' : 'Processing via Shiprocket API...',
        };
      }
      return step;
    });
  }

  return items;
}

export const AdminShippingConsole: React.FC<AdminShippingConsoleProps> = ({
  accessToken,
  onOrdersUpdated,
}) => {
  const [consoleView, setConsoleView] = useState<'pipeline' | 'cancellations'>('pipeline');
  const [cancellationCounts, setCancellationCounts] = useState({
    pendingChecks: 0,
    failedAttempts: 0,
  });
  const [activeTab, setActiveTab] = useState<OrderTabKey>('new');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<{ orderId: string; action: string } | null>(null);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  // Live Shiprocket Connection Status, Safe Test Mode & Diagnostics
  const [shiprocketMode, setShiprocketMode] = useState<ShiprocketMode>('test');
  const [envLockedToTestMode, setEnvLockedToTestMode] = useState(true);
  const [sandboxAvailable, setSandboxAvailable] = useState(false);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [confirmProductionModal, setConfirmProductionModal] = useState(false);
  const [preferredLabelLayout, setPreferredLabelLayout] = useState<ShippingLabelLayout>('a4');
  const [preferredLabelSource, setPreferredLabelSource] = useState<'official' | 'custom'>('custom');

  const [shiprocketConnected, setShiprocketConnected] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [connectionWarnings, setConnectionWarnings] = useState<string[]>([]);
  const [missingEnvVars, setMissingEnvVars] = useState<string[]>([]);
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [seller, setSeller] = useState<SellerInfo | null>(null);
  const [srPickupLocations, setSrPickupLocations] = useState<any[]>([]);
  const [apiLogs, setApiLogs] = useState<ShippingApiLogRecord[]>([]);

  // Phase 5: Payment Filters, Razorpay Gateway Status & Refund Tracking
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<'all' | PaymentMethod>('all');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'all' | PaymentStatus>('all');
  const [paymentSummary, setPaymentSummary] = useState({
    totalCount: 0,
    codCount: 0,
    razorpayCount: 0,
    paidCount: 0,
    pendingPaymentCount: 0,
    failedPaymentCount: 0,
    refundedCount: 0,
  });
  const [paymentGatewayStatus, setPaymentGatewayStatus] = useState<{
    razorpayConfigured: boolean;
    razorpayMode: RazorpayMode;
    maskedKeyId: string | null;
    webhookConfigured: boolean;
    codEnabled: boolean;
    onlinePaymentEnabled: boolean;
  } | null>(null);
  const [showRefundFormOrderId, setShowRefundFormOrderId] = useState<string | null>(null);
  const [refundStatusByOrder, setRefundStatusByOrder] = useState<Record<string, RefundTrackingStatus>>({});
  const [refundAmountByOrder, setRefundAmountByOrder] = useState<Record<string, string>>({});
  const [refundRefByOrder, setRefundRefByOrder] = useState<Record<string, string>>({});
  const [refundNotesByOrder, setRefundNotesByOrder] = useState<Record<string, string>>({});

  // Expandable Admin Panels
  const [showWarehouseForm, setShowWarehouseForm] = useState(false);
  const [showApiLogs, setShowApiLogs] = useState(false);

  // Warehouse form fields
  const [whLocationName, setWhLocationName] = useState('Primary');
  const [whContactName, setWhContactName] = useState('');
  const [whPhone, setWhPhone] = useState('');
  const [whAddress, setWhAddress] = useState('');
  const [whCity, setWhCity] = useState('');
  const [whState, setWhState] = useState('');
  const [whPincode, setWhPincode] = useState('');
  const [whGstin, setWhGstin] = useState('');
  const [savingWarehouse, setSavingWarehouse] = useState(false);

  // Per-order serviceability & courier choice
  const [serviceabilityByOrder, setServiceabilityByOrder] = useState<
    Record<
      string,
      {
        serviceable: boolean;
        message?: string | null;
        couriers: CourierOption[];
        selectedCourierId: number | null;
        weightKg: number;
        pickupPostcode: string;
        deliveryPostcode: string;
      }
    >
  >({});
  const [pickupDateByOrder, setPickupDateByOrder] = useState<Record<string, string>>({});

  // Feedback, One-Click Workflow Status & Label Modal
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [labelModalOrder, setLabelModalOrder] = useState<OrderRecord | null>(null);
  const [workflowByOrder, setWorkflowByOrder] = useState<Record<string, OneClickWorkflowResponse>>({});
  const [liveProgressStageByOrder, setLiveProgressStageByOrder] = useState<Record<string, string>>({});
  const [awbDiagnosisByOrder, setAwbDiagnosisByOrder] = useState<
    Record<
      string,
      {
        readyForAwb: boolean;
        checks: Array<{ step: string; ok: boolean; status: number | null; detail: string }>;
      }
    >
  >({});

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  type ParsedApiJson = {
    data: any;
    rawText: string;
    isJson: boolean;
    isHtml: boolean;
    isStartingServer: boolean;
  };

  const readApiJson = async (res: Response): Promise<ParsedApiJson> => {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text().catch(() => '');
    const trimmed = rawText.trim();
    const isHtml =
      contentType.includes('text/html') ||
      /^<!doctype\s+html/i.test(trimmed) ||
      /^<html/i.test(trimmed);
    const isStartingServer = isHtml && /<title>\s*Starting Server/i.test(trimmed);

    if (!trimmed) {
      return { data: null, rawText: '', isJson: false, isHtml, isStartingServer };
    }
    if (isHtml) {
      return { data: null, rawText: trimmed, isJson: false, isHtml: true, isStartingServer };
    }
    try {
      const data = JSON.parse(trimmed);
      return { data, rawText: trimmed, isJson: true, isHtml: false, isStartingServer: false };
    } catch {
      return { data: null, rawText: trimmed, isJson: false, isHtml: false, isStartingServer: false };
    }
  };

  const fetchJsonSafe = async (
    url: string,
    init: RequestInit = {},
    maxStartingRetries = 2
  ): Promise<{ res: Response; parsed: ParsedApiJson; okJson: boolean }> => {
    const method = (init.method || 'GET').toUpperCase();
    const retryLimit = method === 'GET' ? maxStartingRetries : 0;

    for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
      const res = await fetch(url, { ...init, cache: 'no-store' });
      const parsed = await readApiJson(res);
      if (parsed.isStartingServer && attempt < retryLimit) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      const okJson = Boolean(
        res.ok && parsed.isJson && !parsed.isHtml && parsed.data && typeof parsed.data === 'object'
      );
      return { res, parsed, okJson };
    }

    const res = await fetch(url, { ...init, cache: 'no-store' });
    const parsed = await readApiJson(res);
    return {
      res,
      parsed,
      okJson: Boolean(
        res.ok && parsed.isJson && !parsed.isHtml && parsed.data && typeof parsed.data === 'object'
      ),
    };
  };

  const formatApiError = (
    resStatus: number,
    parsed: ParsedApiJson,
    fallback: string
  ): string => {
    if (parsed.isStartingServer) {
      return 'Server is starting or restarting (returned the "Starting Server..." HTML placeholder instead of API JSON). Wait a few seconds and retry.';
    }
    if (parsed.isHtml) {
      return `Shipping API returned an HTML page instead of JSON (HTTP ${resStatus}). Check that the backend server is ready and retry.`;
    }
    const baseMsg =
      parsed.data?.error ||
      (!parsed.isJson && parsed.rawText
        ? `Server returned non-JSON response (HTTP ${resStatus}): ${parsed.rawText.slice(0, 160)}`
        : `${fallback} (HTTP ${resStatus})`);

    const diag = parsed.data?.diagnostic;
    if (!diag || typeof diag !== 'object') return baseMsg;

    const parts: string[] = [];
    if (diag.stage) parts.push(`Stage: ${diag.stage}`);
    if (diag.upstreamStatus) parts.push(`Shiprocket HTTP ${diag.upstreamStatus}`);
    if (diag.networkCode) parts.push(`Code: ${diag.networkCode}`);
    if (diag.shipmentId) parts.push(`Shipment #${diag.shipmentId}`);
    if (diag.courierId) parts.push(`Courier #${diag.courierId}`);
    if (diag.upstreamBody && !baseMsg.includes(String(diag.upstreamBody).slice(0, 40))) {
      parts.push(`Upstream: ${String(diag.upstreamBody).slice(0, 140)}`);
    }

    return parts.length > 0 ? `${baseMsg} [${parts.join(' · ')}]` : baseMsg;
  };

  const applyConnectionPayload = (data: any) => {
    if (!data || typeof data !== 'object') return;
    if (data.shiprocketMode === 'production' || data.shiprocketMode === 'test') {
      setShiprocketMode(data.shiprocketMode);
    } else if (typeof data.isTestMode === 'boolean') {
      setShiprocketMode(data.isTestMode ? 'test' : 'production');
    }
    if (typeof data.envLockedToTestMode === 'boolean') {
      setEnvLockedToTestMode(data.envLockedToTestMode);
    }
    if (typeof data.sandboxAvailable === 'boolean') {
      setSandboxAvailable(data.sandboxAvailable);
    }
    setShiprocketConnected(Boolean(data.connected));
    setAuthError(data.authError || null);
    setConnectionWarnings(Array.isArray(data.warnings) ? data.warnings : []);
    setMissingEnvVars(Array.isArray(data.missingEnvVars) ? data.missingEnvVars : []);
    setWebhookConfigured(Boolean(data.webhookSecretConfigured));
    if (data.checkedAt) setLastCheckedAt(data.checkedAt);
    if (Array.isArray(data.pickupLocations)) setSrPickupLocations(data.pickupLocations);
    if (Array.isArray(data.apiLogs)) setApiLogs(data.apiLogs);
  };

  const loadShippingStatus = useCallback(async () => {
    try {
      const { res, parsed, okJson } = await fetchJsonSafe('/api/admin/shipping/status', {
        headers: authHeaders,
      });
      if (okJson) {
        const data = parsed.data;
        applyConnectionPayload(data);
        if (data.seller) {
          setSeller(data.seller);
          setWhLocationName(data.seller.pickupAddress?.pickup_location_name || 'Primary');
          setWhContactName(data.seller.pickupAddress?.contact_name || '');
          setWhPhone(data.seller.pickupAddress?.phone || '');
          setWhAddress(data.seller.pickupAddress?.address_line1 || '');
          setWhCity(data.seller.pickupAddress?.city || '');
          setWhState(data.seller.pickupAddress?.state || '');
          setWhPincode(data.seller.pickupAddress?.pincode || '');
          setWhGstin(data.seller.gstin || '');
        }
      } else {
        setShiprocketConnected(false);
        setAuthError(formatApiError(res.status, parsed, 'Unable to read Shiprocket status.'));
      }
    } catch (err: any) {
      setShiprocketConnected(false);
      setAuthError(err?.message ? `Unable to reach shipping status API: ${err.message}` : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const loadPaymentGatewayStatus = useCallback(async () => {
    try {
      const { okJson, parsed } = await fetchJsonSafe('/api/admin/payments/status', {
        headers: authHeaders,
      });
      if (okJson && parsed.data) {
        setPaymentGatewayStatus(parsed.data);
      }
    } catch {
      // ignore non-fatal status read failure
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const loadOrders = useCallback(
    async (
      tab: OrderTabKey = activeTab,
      methodFilter: 'all' | PaymentMethod = paymentMethodFilter,
      pStatusFilter: 'all' | PaymentStatus = paymentStatusFilter
    ) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ status: tab });
        if (methodFilter !== 'all') params.set('paymentMethod', methodFilter);
        if (pStatusFilter !== 'all') params.set('paymentStatus', pStatusFilter);

        const { res, parsed, okJson } = await fetchJsonSafe(
          `/api/admin/shipping/orders?${params.toString()}`,
          { headers: authHeaders }
        );
        if (okJson) {
          const data = parsed.data;
          setOrders(data.orders || []);
          setCounts(data.counts || {});
          if (data.paymentSummary) {
            setPaymentSummary(data.paymentSummary);
          }
        } else {
          setFeedback({
            type: 'err',
            text: formatApiError(res.status, parsed, 'Failed to load admin orders.'),
          });
        }
      } catch (err: any) {
        setFeedback({
          type: 'err',
          text: `Failed to reach admin orders API: ${err?.message || 'Connection error'}`,
        });
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accessToken, activeTab, paymentMethodFilter, paymentStatusFilter]
  );

  const loadCancellationSummary = useCallback(async () => {
    try {
      const { okJson, parsed } = await fetchJsonSafe('/api/admin/cancellations', {
        headers: authHeaders,
      });
      if (okJson && parsed.data?.stats) {
        setCancellationCounts({
          pendingChecks: Number(parsed.data.stats.pendingChecks || 0),
          failedAttempts: Number(parsed.data.stats.failedAttempts || 0),
        });
      }
    } catch {
      // ignore non-fatal summary read failure
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  useEffect(() => {
    loadShippingStatus();
    loadPaymentGatewayStatus();
    loadCancellationSummary();
  }, [loadShippingStatus, loadPaymentGatewayStatus, loadCancellationSummary]);

  useEffect(() => {
    loadOrders(activeTab, paymentMethodFilter, paymentStatusFilter);
  }, [activeTab, paymentMethodFilter, paymentStatusFilter, loadOrders]);

  const refreshAll = async (nextTab?: OrderTabKey) => {
    const targetTab = nextTab || activeTab;
    if (nextTab && nextTab !== activeTab) setActiveTab(nextTab);
    await Promise.all([
      loadOrders(targetTab, paymentMethodFilter, paymentStatusFilter),
      loadShippingStatus(),
      loadPaymentGatewayStatus(),
      loadCancellationSummary(),
    ]);
    if (onOrdersUpdated) onOrdersUpdated();
  };

  const handleSwitchMode = async (targetMode: ShiprocketMode) => {
    setSwitchingMode(true);
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe('/api/admin/shipping/mode', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          mode: targetMode,
          confirmProduction: targetMode === 'production',
        }),
      });
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Could not change Shiprocket mode.'),
        });
        return;
      }
      setConfirmProductionModal(false);
      setShiprocketMode(targetMode);
      setFeedback({
        type: 'ok',
        text:
          parsed.data?.message ||
          (targetMode === 'test'
            ? 'Safe Test Mode enabled. Production Shiprocket booking APIs are disabled.'
            : 'Production Shiprocket mode enabled.'),
      });
      await refreshAll();
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Unable to switch Shiprocket mode: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setSwitchingMode(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe('/api/admin/shipping/test-connection', {
        method: 'POST',
        headers: authHeaders,
      });
      const data = parsed.data || {};
      if (okJson) {
        applyConnectionPayload(data);
        if (data.isTestMode || data.shiprocketMode === 'test') {
          setFeedback({
            type: 'ok',
            text: 'Safe Test Mode verified: simulated TEST AWBs and TEST ONLY PDF labels are ready with zero live Shiprocket charges.',
          });
        } else if (data.connected) {
          setFeedback({
            type: 'ok',
            text: `Shiprocket API authenticated (${data.pickupLocations?.length ?? 0} pickup location(s) loaded).`,
          });
        } else {
          setFeedback({
            type: 'err',
            text: data.authError || 'Shiprocket connection failed.',
          });
        }
      } else {
        setFeedback({
          type: 'err',
          text: data.authError || formatApiError(res.status, parsed, 'Shiprocket connection failed.'),
        });
      }
    } catch (err: any) {
      setShiprocketConnected(false);
      setFeedback({
        type: 'err',
        text: `Failed to reach Shiprocket connection test endpoint: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleSaveWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWarehouse(true);
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe('/api/admin/shipping/seller-settings', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          gstin: whGstin,
          pickupAddress: {
            pickup_location_name: whLocationName,
            contact_name: whContactName,
            phone: whPhone,
            address_line1: whAddress,
            city: whCity,
            state: whState,
            pincode: whPincode,
          },
        }),
      });
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Could not save pickup warehouse details.'),
        });
      } else {
        setSeller(data.seller);
        setShowWarehouseForm(false);
        setFeedback({ type: 'ok', text: 'Pickup & return warehouse address saved.' });
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to save pickup warehouse details: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setSavingWarehouse(false);
    }
  };

  const handleConfirmOrder = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'confirm' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/confirm`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Unable to confirm order.'),
        });
      } else {
        setFeedback({
          type: 'ok',
          text: `Order ${order.order_number} verified and moved to Ready to Ship.`,
        });
        await refreshAll('ready_to_ship');
        setExpandedOrderId(order.id);
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Order confirmation request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelOrder = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'cancel' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/cancel`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            reason: 'Cancelled by admin prior to dispatch',
          }),
        }
      );
      if (!okJson) {
        setConfirmCancelId(null);
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Unable to cancel order.'),
        });
      } else {
        setConfirmCancelId(null);
        setFeedback({
          type: 'ok',
          text:
            parsed.data?.message ||
            (order.payment_method === 'razorpay' && order.payment_status !== 'paid'
              ? `Unpaid order ${order.order_number} cancelled.`
              : `Order ${order.order_number} cancelled safely.`),
        });
        await refreshAll();
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Order cancellation request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyRazorpayStatus = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'verify_payment' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/payments/${order.id}/verify-status`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Could not verify payment with Razorpay.'),
        });
      } else {
        setFeedback({
          type: data.reconciled ? 'ok' : 'err',
          text: data.message || 'Razorpay status checked.',
        });
        await refreshAll();
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Razorpay verification request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenRefundForm = (order: OrderRecord) => {
    if (showRefundFormOrderId === order.id) {
      setShowRefundFormOrderId(null);
      return;
    }
    const pmt = (order.payments ?? [])[0];
    setRefundStatusByOrder((prev) => ({
      ...prev,
      [order.id]:
        pmt?.refund_status ||
        (order.payment_status === 'refunded'
          ? 'refunded'
          : order.payment_status === 'partially_refunded'
          ? 'partially_refunded'
          : 'refund_requested'),
    }));
    setRefundAmountByOrder((prev) => ({
      ...prev,
      [order.id]:
        pmt?.refund_amount !== null && pmt?.refund_amount !== undefined
          ? String(pmt.refund_amount)
          : String(order.total_amount),
    }));
    setRefundRefByOrder((prev) => ({
      ...prev,
      [order.id]: pmt?.refund_reference || '',
    }));
    setRefundNotesByOrder((prev) => ({
      ...prev,
      [order.id]: pmt?.refund_notes || '',
    }));
    setShowRefundFormOrderId(order.id);
  };

  const handleSaveRefundTracking = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'save_refund' });
    setFeedback(null);
    try {
      const refundStatus = refundStatusByOrder[order.id] || 'refund_requested';
      const refundAmount = refundAmountByOrder[order.id];
      const refundReference = refundRefByOrder[order.id] || '';
      const refundNotes = refundNotesByOrder[order.id] || '';

      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/payments/${order.id}/refund-status`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            refundStatus,
            refundAmount: refundAmount === '' ? null : Number(refundAmount),
            refundReference: refundReference || null,
            refundNotes: refundNotes || null,
          }),
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Could not update refund tracking.'),
        });
      } else {
        setShowRefundFormOrderId(null);
        setFeedback({ type: 'ok', text: data.message || 'Refund tracking updated.' });
        await refreshAll();
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to update refund tracking: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmCodCollection = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'confirm_cod' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/confirm-cod-collection`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Unable to confirm COD collection.'),
        });
      } else {
        setFeedback({
          type: 'ok',
          text: data.message || `COD payment marked collected for ${order.order_number}.`,
        });
        await refreshAll();
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `COD confirmation request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadAdminGstInvoice = async (order: OrderRecord) => {
    if (!order.gst_invoice) return;
    setBusyAction({ orderId: order.id, action: 'download_gst' });
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/gst/invoices/${order.id}/pdf?download=1`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        const parsed = await readApiJson(res);
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'GST Invoice PDF unavailable.'),
        });
        return;
      }
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const blob = await res.blob();
      const textSample = await blob.slice(0, 150).text().catch(() => '');
      if (contentType.includes('text/html') || /<!doctype|<html|Starting Server/i.test(textSample)) {
        setFeedback({
          type: 'err',
          text: 'Server returned an HTML startup page instead of the GST invoice PDF. Please retry.',
        });
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeInv = order.gst_invoice.invoice_number.replace(/[^A-Za-z0-9-_]/g, '_');
      a.download = `VexoKart-Invoice-${safeInv}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to download GST invoice: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckServiceability = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'serviceability' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/serviceability`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Serviceability check failed.'),
        });
      } else {
        const couriers: CourierOption[] = data.couriers || [];
        const serviceable = Boolean(data.serviceable && couriers.length > 0);
        setServiceabilityByOrder((prev) => ({
          ...prev,
          [order.id]: {
            serviceable,
            message: data.message,
            couriers,
            selectedCourierId: couriers[0]?.courier_company_id ?? null,
            weightKg: data.packageMetrics?.weightKg ?? 0.5,
            pickupPostcode: data.pickupPostcode,
            deliveryPostcode: data.deliveryPostcode,
          },
        }));
        if (!serviceable) {
          setFeedback({
            type: 'err',
            text:
              data.message ||
              `Pincode ${order.address_snapshot.pincode} is not serviceable from ${data.pickupPostcode}.`,
          });
        } else {
          setFeedback({
            type: 'ok',
            text: data.isTestMode
              ? `Safe Test Mode: Showing ${couriers.length} simulated [TEST] courier option(s) (₹0 shipping fee).`
              : `Found ${couriers.length} serviceable courier option(s) for ${data.deliveryPostcode}.`,
          });
        }
        try {
          await loadShippingStatus();
        } catch {
          // Non-fatal status refresh
        }
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to reach serviceability API: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateShipment = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'create_shipment' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/create-shipment`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Shipment creation failed.'),
        });
      } else {
        setFeedback({
          type: 'ok',
          text: data.isTestMode
            ? `Safe Test Mode: Simulated shipment ${data.shipment?.provider_shipment_id} saved (no real Shiprocket order).`
            : data.duplicatePrevented
            ? `Existing shipment reused for ${order.order_number}.`
            : `Shiprocket shipment #${data.shipment?.provider_shipment_id} created.`,
        });
        try {
          await refreshAll();
        } catch {
          // Non-fatal UI refresh error after creation succeeded
        }
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Shipment creation request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiagnoseAwb = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'diagnose_awb' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/diagnose-awb`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'AWB diagnostic check failed.'),
        });
      } else {
        setAwbDiagnosisByOrder((prev) => ({
          ...prev,
          [order.id]: {
            readyForAwb: Boolean(data.readyForAwb),
            checks: Array.isArray(data.checks) ? data.checks : [],
          },
        }));
        setFeedback({
          type: data.readyForAwb ? 'ok' : 'err',
          text: data.readyForAwb
            ? data.isTestMode
              ? `Safe Test Mode diagnostic passed for ${order.order_number}: ready for simulated TEST AWB & TEST ONLY label PDF.`
              : `AWB diagnostic passed for ${order.order_number}: Shiprocket auth, shipment record, and couriers are ready.`
            : `AWB diagnostic found blocker(s) for ${order.order_number}. See check details below.`,
        });
        try {
          await loadShippingStatus();
        } catch {
          // Non-fatal
        }
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Diagnostic request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateAwb = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'generate_awb' });
    setFeedback(null);
    const chosenCourier = serviceabilityByOrder[order.id]?.selectedCourierId ?? undefined;

    let res: Response;
    let parsed: ParsedApiJson;
    let okJson: boolean;
    try {
      const out = await fetchJsonSafe(`/api/admin/shipping/orders/${order.id}/generate-awb`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ courierCompanyId: chosenCourier }),
      });
      res = out.res;
      parsed = out.parsed;
      okJson = out.okJson;
    } catch (err: any) {
      setBusyAction(null);
      const detail = err?.message ? ` (${err.message})` : '';
      setFeedback({
        type: 'err',
        text: `Unable to reach VexoKart AWB endpoint${detail}. Check connection or tap Diagnose AWB to inspect logs.`,
      });
      return;
    }

    const data = parsed.data || {};
    if (!okJson) {
      setFeedback({
        type: 'err',
        text: formatApiError(res.status, parsed, 'AWB assignment failed.'),
      });
      setBusyAction(null);
      try {
        await loadShippingStatus();
      } catch {
        // Non-fatal status refresh
      }
      return;
    }

    const isSim = Boolean(data.isTestMode || data.simulated);
    if (data.labelError) {
      setFeedback({
        type: 'err',
        text: `${isSim ? 'Simulated TEST AWB' : 'AWB'} ${data.shipment?.awb_code} assigned (${data.shipment?.courier_name}), but label generation failed: ${data.labelError}`,
      });
    } else {
      setFeedback({
        type: 'ok',
        text: isSim
          ? `Safe Test Mode: Simulated TEST AWB ${data.shipment?.awb_code} assigned (${data.shipment?.courier_name}) & TEST ONLY sample label PDF is ready.`
          : `Real AWB ${data.shipment?.awb_code} assigned (${data.shipment?.courier_name}) & official shipping label PDF is ready.`,
      });
    }

    try {
      await refreshAll('awb_generated');
      setExpandedOrderId(order.id);
    } catch {
      // AWB succeeded; ignore transient post-refresh error so user still sees AWB confirmation
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncFromShiprocket = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'sync_shiprocket' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/sync-shipment`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Could not sync shipment from Shiprocket.'),
        });
      } else if (data.labelError) {
        setFeedback({
          type: 'err',
          text: `Synced AWB ${data.shipment?.awb_code || ''}, but shipping label retrieval failed: ${data.labelError}`,
        });
        try {
          await refreshAll(data.shipment?.awb_code ? 'awb_generated' : undefined);
          setExpandedOrderId(order.id);
        } catch {
          // Non-fatal
        }
      } else {
        setFeedback({
          type: 'ok',
          text:
            data.message ||
            (data.shipment?.awb_code
              ? `Synced AWB ${data.shipment.awb_code} (${data.shipment.courier_name || 'Courier'}) & label status.`
              : `Synced Shipment #${data.shipment?.provider_shipment_id || ''}.`),
        });
        try {
          await refreshAll(data.shipment?.awb_code ? 'awb_generated' : undefined);
          setExpandedOrderId(order.id);
        } catch {
          // Non-fatal
        }
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Sync request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetTestShipment = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'reset_test' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/reset-test-shipment`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Unable to reset simulated test shipment.'),
        });
        return;
      }
      setWorkflowByOrder((prev) => {
        const next = { ...prev };
        delete next[order.id];
        return next;
      });
      setFeedback({
        type: 'ok',
        text: parsed.data?.message || `Cleared simulated test shipment on ${order.order_number}.`,
      });
      await refreshAll('ready_to_ship');
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to reset simulated test shipment: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const ensureLabelGenerated = async (
    order: OrderRecord,
    forceRefresh = false
  ): Promise<OrderRecord | null> => {
    const activeShipment = getActiveShipmentForOrder(order);
    const existingLabel = getActiveLabelForOrder(order, activeShipment?.id, 'label_url');
    if (!forceRefresh && existingLabel?.label_url) return order;

    const { res, parsed, okJson } = await fetchJsonSafe(
      `/api/admin/shipping/orders/${order.id}/generate-label`,
      {
        method: 'POST',
        headers: authHeaders,
      }
    );
    const data = parsed.data || {};
    if (!okJson) {
      setFeedback({
        type: 'err',
        text: formatApiError(res.status, parsed, 'Unable to generate shipping label PDF.'),
      });
      try {
        await loadShippingStatus();
      } catch {
        // Non-fatal
      }
      return null;
    }
    try {
      await refreshAll();
    } catch {
      // Non-fatal
    }
    return data.order || order;
  };

  const downloadPdfBlobForOrder = async (
    orderId: string,
    orderNumber: string,
    isTestLabel = false,
    options?: {
      layout?: ShippingLabelLayout;
      source?: ShippingLabelSource;
    }
  ): Promise<{ ok: boolean; error?: string; simulatedPdf?: boolean; labelSource?: string }> => {
    const layout = options?.layout || preferredLabelLayout;
    const source: ShippingLabelSource = isTestLabel
      ? 'custom'
      : options?.source || preferredLabelSource;

    const query = new URLSearchParams({
      download: '1',
      layout,
      source,
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const pdfRes = await fetch(`/api/admin/shipping/orders/${orderId}/label/pdf?${query.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      });
      const contentType = (pdfRes.headers.get('content-type') || '').toLowerCase();

      if (!pdfRes.ok) {
        const parsedErr = await readApiJson(pdfRes);
        if (parsedErr.isStartingServer && attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        return {
          ok: false,
          error: formatApiError(pdfRes.status, parsedErr, 'Shipping label PDF unavailable.'),
        };
      }

      const blob = await pdfRes.blob();
      const textSample = await blob.slice(0, 180).text().catch(() => '');
      const isHtml =
        contentType.includes('text/html') || /<!doctype|<html|<title>\s*Starting Server/i.test(textSample);

      if (isHtml) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        return {
          ok: false,
          error:
            'Server returned an HTML "Starting Server..." page instead of the label PDF. Wait a few seconds and retry.',
        };
      }

      const headerSig = await blob.slice(0, 5).text().catch(() => '');
      if (headerSig !== '%PDF-' && !contentType.includes('application/pdf')) {
        return {
          ok: false,
          error: 'Label endpoint did not return a valid PDF document (%PDF- header missing).',
        };
      }

      const modeHeader = (pdfRes.headers.get('x-vexokart-shiprocket-mode') || '').toLowerCase();
      const sourceHeader = (pdfRes.headers.get('x-vexokart-label-source') || '').toLowerCase();
      const simulatedPdf = isTestLabel || modeHeader === 'test-simulated' || shiprocketMode === 'test';
      const layoutTag = layout === 'thermal' ? '4x6' : 'A4';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = simulatedPdf
        ? `TEST-ONLY-VexoKart-${layoutTag}-Label-${orderNumber}.pdf`
        : sourceHeader === 'shiprocket-official' || source === 'official'
        ? `Shiprocket-Official-Label-${orderNumber}.pdf`
        : `VexoKart-Custom-${layoutTag}-Label-${orderNumber}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return { ok: true, simulatedPdf, labelSource: sourceHeader || source };
    }

    return {
      ok: false,
      error: 'Server returned HTML while starting up. Please retry when the server is ready.',
    };
  };

  const handleOneClickShip = async (
    order: OrderRecord,
    options?: { forceRefreshLabel?: boolean }
  ) => {
    setBusyAction({ orderId: order.id, action: 'one_click_ship' });
    setFeedback(null);
    setExpandedOrderId(order.id);
    setLiveProgressStageByOrder((prev) => ({
      ...prev,
      [order.id]:
        shiprocketMode === 'test'
          ? 'Running Safe Test Mode: Simulated Order → [TEST] Courier → TEST AWB → TEST ONLY Sample Label PDF (Pickup Skipped)...'
          : 'Running Shiprocket dispatch: Order → Courier Serviceability → Real AWB → Official Label PDF → Pickup Booking...',
    }));

    try {
      const chosenCourier = serviceabilityByOrder[order.id]?.selectedCourierId ?? undefined;
      const pickupDate = pickupDateByOrder[order.id] || undefined;

      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/one-click-ship`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            courierCompanyId: chosenCourier,
            pickupDate,
            forceRefreshLabel: Boolean(options?.forceRefreshLabel),
          }),
        }
      );
      const data = parsed.data as OneClickWorkflowResponse | null;

      if (data && typeof data === 'object' && data.steps) {
        setWorkflowByOrder((prev) => ({ ...prev, [order.id]: data }));
      }

      if (!okJson || !data) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Shiprocket dispatch workflow failed.'),
        });
        try {
          await refreshAll();
        } catch {
          // Non-fatal refresh
        }
        return;
      }

      const isSim = Boolean(data.isTestMode || data.simulated || isSimulatedShipmentRecord(data.shipment));
      let pdfDownloadError: string | null = null;
      if (data.labelReady) {
        setLiveProgressStageByOrder((prev) => ({
          ...prev,
          [order.id]: isSim
            ? 'Downloading TEST ONLY sample shipping label PDF...'
            : 'Downloading official Shiprocket shipping label PDF...',
        }));
        const pdfResult = await downloadPdfBlobForOrder(order.id, order.order_number, isSim);
        if (!pdfResult.ok) {
          pdfDownloadError = pdfResult.error || 'Could not download label PDF.';
        }
      }

      if (data.partialSuccess) {
        if (data.failedStep === 'generate_label') {
          setFeedback({
            type: 'err',
            text: `AWB ${data.shipment?.awb_code || ''} (${data.shipment?.courier_name || 'Courier'}) saved, but shipping label generation failed: ${data.error}. Click Retry Label below.`,
          });
        } else if (data.failedStep === 'request_pickup') {
          setFeedback({
            type: 'err',
            text: pdfDownloadError
              ? `AWB ${data.shipment?.awb_code || ''} generated, label download hit "${pdfDownloadError}", and pickup booking failed: ${data.error}. Use Retry Pickup below.`
              : `AWB ${data.shipment?.awb_code || ''} (${data.shipment?.courier_name || 'Courier'}) & shipping label PDF downloaded, but courier pickup confirmation failed: ${data.error}. Click Retry Pickup below without creating another shipment.`,
          });
        } else {
          setFeedback({
            type: 'err',
            text: data.error || 'Shiprocket dispatch completed partially. Review status steps below.',
          });
        }
      } else if (pdfDownloadError) {
        setFeedback({
          type: 'err',
          text: `${isSim ? 'Simulated TEST AWB' : 'AWB'} ${data.shipment?.awb_code || ''} saved, but PDF auto-download failed: ${pdfDownloadError}. Click Download Shipping Label to retry.`,
        });
      } else if (isSim) {
        const layoutLabel = preferredLabelLayout === 'thermal' ? '4×6"' : 'A4';
        setFeedback({
          type: 'ok',
          text: `Safe Test Mode Complete (${order.order_number}): Simulated ${data.shipment?.awb_code || 'TEST-AWB'} & TEST ONLY ${layoutLabel} B&W label PDF downloaded. No real shipment, courier, or pickup was created.`,
        });
      } else {
        const tokenPart = data.steps?.pickupConfirmed?.pickupToken
          ? ` · Pickup Token: ${data.steps.pickupConfirmed.pickupToken}`
          : '';
        const downloadedType =
          preferredLabelSource === 'official'
            ? 'Official Shiprocket compliance PDF'
            : `VexoKart Custom ${preferredLabelLayout === 'thermal' ? '4×6"' : 'A4'} B&W label PDF`;
        setFeedback({
          type: 'ok',
          text: `Dispatched ${order.order_number}: AWB ${data.shipment?.awb_code || '—'} (${data.shipment?.courier_name || 'Courier'})${tokenPart} & ${downloadedType} downloaded.`,
        });
      }

      const nextTab: OrderTabKey | undefined =
        data.steps?.pickupConfirmed?.status === 'completed'
          ? 'pickup_scheduled'
          : data.shipment?.awb_code
          ? 'awb_generated'
          : undefined;
      try {
        await refreshAll(nextTab);
        setExpandedOrderId(order.id);
      } catch {
        // Non-fatal refresh
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Unable to reach Shiprocket dispatch endpoint: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setLiveProgressStageByOrder((prev) => {
        const copy = { ...prev };
        delete copy[order.id];
        return copy;
      });
      setBusyAction(null);
    }
  };

  const handleDownloadOfficialLabelPdf = async (order: OrderRecord, forceRefresh = false) => {
    setBusyAction({ orderId: order.id, action: 'download_label' });
    setFeedback(null);
    try {
      const readyOrder = await ensureLabelGenerated(order, forceRefresh);
      if (!readyOrder) return;

      const ship = getActiveShipmentForOrder(readyOrder);
      const lbl = getActiveLabelForOrder(readyOrder, ship?.id, 'label_url');
      const isSim = shiprocketMode === 'test' || isSimulatedShipmentRecord(ship, lbl);

      const pdfResult = await downloadPdfBlobForOrder(readyOrder.id, readyOrder.order_number, isSim);
      if (!pdfResult.ok) {
        setFeedback({
          type: 'err',
          text: pdfResult.error || 'Shipping label PDF unavailable.',
        });
        return;
      }

      const layoutTag = preferredLabelLayout === 'thermal' ? '4×6" Thermal' : 'A4';
      setFeedback({
        type: 'ok',
        text: isSim
          ? `TEST ONLY simulated VexoKart ${layoutTag} B&W label PDF downloaded for ${readyOrder.order_number}.`
          : pdfResult.labelSource === 'shiprocket-official'
          ? `Official Shiprocket compliance PDF label downloaded for ${readyOrder.order_number}.`
          : `VexoKart Custom ${layoutTag} B&W label PDF downloaded for ${readyOrder.order_number}.`,
      });
      try {
        await refreshAll();
      } catch {
        // Non-fatal
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to download shipping label PDF: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenLabelPreview = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'preview_label' });
    setFeedback(null);
    try {
      const readyOrder = await ensureLabelGenerated(order);
      if (readyOrder) {
        setLabelModalOrder(readyOrder);
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Unable to open label preview: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRequestPickup = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'request_pickup' });
    setFeedback(null);
    try {
      const pickupDate = pickupDateByOrder[order.id] || undefined;
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/request-pickup`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ pickupDate }),
        }
      );
      const data = parsed.data || {};
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Courier pickup booking failed.'),
        });
        try {
          await refreshAll();
        } catch {
          // Non-fatal
        }
      } else {
        setWorkflowByOrder((prev) => {
          const existing = prev[order.id];
          if (!existing) return prev;
          return {
            ...prev,
            [order.id]: {
              ...existing,
              partialSuccess: false,
              failedStep: null,
              error: null,
              canRetryPickup: false,
              steps: {
                ...existing.steps,
                pickupRequested: {
                  status: 'completed',
                  detail: 'Pickup request sent to Shiprocket API',
                },
                pickupConfirmed: {
                  status: 'completed',
                  detail: data.pickupRequest?.pickup_token_number
                    ? `Pickup Confirmed (Token: ${data.pickupRequest.pickup_token_number})`
                    : 'Pickup Scheduled & Confirmed by Shiprocket',
                  pickupToken: data.pickupRequest?.pickup_token_number ?? null,
                  scheduledDate: data.pickupRequest?.scheduled_date ?? null,
                },
              },
            },
          };
        });
        setFeedback({
          type: 'ok',
          text: `Pickup confirmed by Shiprocket for ${order.order_number}${
            data.pickupRequest?.pickup_token_number
              ? ` · Token: ${data.pickupRequest.pickup_token_number}`
              : ''
          }`,
        });
        try {
          await refreshAll('pickup_scheduled');
          setExpandedOrderId(order.id);
        } catch {
          // Non-fatal
        }
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Pickup request failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadManifest = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'manifest' });
    setFeedback(null);
    try {
      const activeShipment = getActiveShipmentForOrder(order);
      const existingManifest = getActiveLabelForOrder(order, activeShipment?.id, 'manifest_url')?.manifest_url;
      if (!existingManifest) {
        const { res: genRes, parsed: parsedGen, okJson } = await fetchJsonSafe(
          `/api/admin/shipping/orders/${order.id}/manifest`,
          {
            method: 'POST',
            headers: authHeaders,
          }
        );
        if (!okJson) {
          setFeedback({
            type: 'err',
            text: formatApiError(genRes.status, parsedGen, 'Manifest generation failed.'),
          });
          return;
        }
        try {
          await refreshAll();
        } catch {
          // Non-fatal
        }
      }

      const pdfRes = await fetch(`/api/admin/shipping/orders/${order.id}/manifest/pdf`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      });
      if (!pdfRes.ok) {
        const parsedErr = await readApiJson(pdfRes);
        setFeedback({
          type: 'err',
          text: formatApiError(pdfRes.status, parsedErr, 'Manifest PDF unavailable.'),
        });
        return;
      }
      const contentType = (pdfRes.headers.get('content-type') || '').toLowerCase();
      const blob = await pdfRes.blob();
      const textSample = await blob.slice(0, 150).text().catch(() => '');
      if (contentType.includes('text/html') || /<!doctype|<html|Starting Server/i.test(textSample)) {
        setFeedback({
          type: 'err',
          text: 'Server returned an HTML startup page instead of the manifest PDF. Please retry.',
        });
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VexoKart-Manifest-${order.order_number}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Failed to download manifest: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleTrackShipment = async (order: OrderRecord) => {
    setBusyAction({ orderId: order.id, action: 'track' });
    setFeedback(null);
    try {
      const { res, parsed, okJson } = await fetchJsonSafe(
        `/api/admin/shipping/orders/${order.id}/track`,
        {
          method: 'POST',
          headers: authHeaders,
        }
      );
      if (!okJson) {
        setFeedback({
          type: 'err',
          text: formatApiError(res.status, parsed, 'Live tracking lookup failed.'),
        });
      } else {
        setFeedback({
          type: 'ok',
          text: parsed.data?.message || `Live tracking synced for ${order.order_number}.`,
        });
        try {
          await refreshAll();
        } catch {
          // Non-fatal
        }
      }
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: `Tracking sync failed: ${err?.message || 'Connection error'}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const isOrderActionBusy = (orderId: string, action?: string) =>
    busyAction?.orderId === orderId && (!action || busyAction.action === action);

  return (
    <div className="space-y-5">
      {/* Safe Test Mode Prominent Banner + Mode Controls */}
      {shiprocketMode === 'test' ? (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <FlaskConical className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-display text-sm font-extrabold text-amber-950 uppercase tracking-wide">
                  Safe Test Mode Active (Simulated Shiprocket Testing)
                </p>
                <p className="text-xs text-amber-900 leading-relaxed">
                  {sandboxAvailable
                    ? 'Official Shiprocket sandbox is enabled.'
                    : 'Shiprocket API v2 does not offer a separate public sandbox account on this integration.'}{' '}
                  Live shipment booking, real AWB charges, courier assignment, and pickup scheduling are <strong>DISABLED</strong>. Dispatch generates clearly marked <span className="font-mono font-bold">TEST-AWB-*</span> codes and a <strong>TEST ONLY</strong> sample PDF label.
                </p>
              </div>
            </div>
            <div className="shrink-0">
              {envLockedToTestMode ? (
                <span className="inline-block px-3 py-2 rounded-xl border border-amber-300 bg-white text-[11px] font-bold text-amber-900">
                  Locked via SHIPROCKET_TEST_MODE=true
                </span>
              ) : (
                <button
                  type="button"
                  disabled={switchingMode}
                  onClick={() => setConfirmProductionModal(true)}
                  className="min-h-[40px] px-3.5 rounded-xl border border-amber-400 bg-white hover:bg-amber-100 text-xs font-bold text-amber-950 cursor-pointer disabled:opacity-50"
                >
                  {switchingMode ? 'Switching...' : 'Switch to Production Mode'}
                </button>
              )}
            </div>
          </div>

          {confirmProductionModal && !envLockedToTestMode && (
            <div className="p-3 rounded-xl border border-red-300 bg-red-50 space-y-2">
              <p className="text-xs font-bold text-red-900">
                Warning: Enabling Production Mode allows real Shiprocket shipments, live AWB wallet charges, and courier pickups.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={switchingMode}
                  onClick={() => handleSwitchMode('production')}
                  className="min-h-[38px] px-3.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {switchingMode ? 'Enabling...' : 'Confirm Live Production Mode'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmProductionModal(false)}
                  className="min-h-[38px] px-3.5 rounded-lg border border-zinc-300 bg-white text-xs font-semibold cursor-pointer"
                >
                  Keep Safe Test Mode
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-emerald-950 font-medium">
            <strong>Shiprocket Production Mode Active:</strong> Orders create live Shiprocket shipments, real AWBs, and courier pickups.
          </p>
          <button
            type="button"
            disabled={switchingMode}
            onClick={() => handleSwitchMode('test')}
            className="min-h-[38px] px-3.5 rounded-xl border border-amber-400 bg-amber-50 hover:bg-amber-100 text-xs font-bold text-amber-950 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>{switchingMode ? 'Switching...' : 'Switch to Safe Test Mode'}</span>
          </button>
        </div>
      )}

      {/* Primary Console View Toggle: Orders & Shipping Pipeline vs Cancellation Management */}
      <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-2xl border border-zinc-200">
        <button
          type="button"
          onClick={() => setConsoleView('pipeline')}
          className={`min-h-[42px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 cursor-pointer transition-colors ${
            consoleView === 'pipeline'
              ? 'bg-[#18181B] text-[#F5C518] shadow-xs'
              : 'text-zinc-600 hover:bg-zinc-100 hover:text-[#18181B]'
          }`}
        >
          <Truck className="w-4 h-4" />
          <span>Orders &amp; Shipping Pipeline</span>
        </button>

        <button
          type="button"
          onClick={() => setConsoleView('cancellations')}
          className={`min-h-[42px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 cursor-pointer transition-colors ${
            consoleView === 'cancellations'
              ? 'bg-[#18181B] text-[#F5C518] shadow-xs'
              : 'text-zinc-600 hover:bg-zinc-100 hover:text-[#18181B]'
          }`}
        >
          <XCircle className="w-4 h-4 text-[#EA580C]" />
          <span>Cancellation Management</span>
          {(cancellationCounts.pendingChecks > 0 || cancellationCounts.failedAttempts > 0) && (
            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-extrabold tabular-nums">
              {cancellationCounts.pendingChecks + cancellationCounts.failedAttempts}
            </span>
          )}
        </button>
      </div>

      {consoleView === 'cancellations' ? (
        <AdminCancellationsPanel
          accessToken={accessToken}
          onOrdersUpdated={() => refreshAll()}
          onCountsChange={setCancellationCounts}
        />
      ) : (
        <>
      {/* Live Shiprocket Connection Status & Warehouse Controls */}
      <div className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            {shiprocketMode === 'test' ? (
              <FlaskConical className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            ) : shiprocketConnected ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base sm:text-lg font-bold text-[#18181B]">
                  Shiprocket Status:
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-md text-xs font-bold ${
                    shiprocketMode === 'test'
                      ? 'bg-amber-100 text-amber-900'
                      : shiprocketConnected
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-800'
                  }`}
                >
                  {shiprocketMode === 'test'
                    ? 'Safe Test Mode (Simulated)'
                    : shiprocketConnected
                    ? 'Connected (Live)'
                    : 'Not Connected'}
                </span>
              </div>

              <p className="text-xs text-zinc-600">
                {shiprocketMode === 'test' ? (
                  <>
                    Pickup Warehouse:{' '}
                    <strong className="text-[#18181B]">{seller?.pickupLocationName || 'Primary'}</strong>{' '}
                    ({seller?.pickupAddress?.pincode || 'Set pincode'}) · Live Booking APIs{' '}
                    <strong>Disabled</strong>
                    {lastCheckedAt && (
                      <> · Checked {new Date(lastCheckedAt).toLocaleTimeString('en-IN')}</>
                    )}
                  </>
                ) : shiprocketConnected ? (
                  <>
                    Pickup Location:{' '}
                    <strong className="text-[#18181B]">{seller?.pickupLocationName || 'Primary'}</strong>{' '}
                    ({seller?.pickupAddress?.pincode || 'Set pincode'}) · Webhook{' '}
                    <strong>{webhookConfigured ? 'Secret Active' : 'Secret Pending'}</strong>
                    {lastCheckedAt && (
                      <> · Verified {new Date(lastCheckedAt).toLocaleTimeString('en-IN')}</>
                    )}
                  </>
                ) : (
                  authError ||
                  'Add SHIPROCKET_EMAIL, SHIPROCKET_PASSWORD, SHIPROCKET_PICKUP_LOCATION, and SHIPROCKET_WEBHOOK_SECRET in AI Studio Secrets, then tap Test Shiprocket Connection.'
                )}
              </p>

              {missingEnvVars.length > 0 && (
                <p className="text-xs text-red-700 font-mono">
                  Missing Server Secrets: {missingEnvVars.join(', ')}
                </p>
              )}

              {connectionWarnings.length > 0 && (
                <div className="space-y-0.5 pt-1">
                  {connectionWarnings.map((w, idx) => (
                    <p key={idx} className="text-xs text-amber-800">
                      Note: {w}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testingConnection}
              onClick={handleTestConnection}
              className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <PlugZap className={`w-4 h-4 ${testingConnection ? 'animate-pulse' : ''}`} />
              <span>
                {testingConnection
                  ? 'Checking...'
                  : shiprocketMode === 'test'
                  ? 'Verify Safe Test Mode'
                  : 'Test Shiprocket Connection'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowWarehouseForm((v) => !v)}
              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Settings className="w-4 h-4 text-[#EA580C]" />
              <span>Pickup &amp; Return Address</span>
            </button>

            <button
              type="button"
              onClick={() => setShowApiLogs((v) => !v)}
              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Terminal className="w-4 h-4 text-zinc-600" />
              <span>API Logs ({apiLogs.length})</span>
            </button>
          </div>
        </div>

        {/* Warehouse Configuration Form */}
        {showWarehouseForm && (
          <form onSubmit={handleSaveWarehouse} className="pt-4 border-t border-zinc-200 space-y-4">
            <h3 className="font-display text-sm font-bold text-[#18181B]">
              Seller Pickup &amp; Return Address (Required for Courier Serviceability &amp; Shiprocket)
            </h3>

            {srPickupLocations.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-zinc-700">
                  Verified Pickup Locations in your Shiprocket Account:
                </p>
                <div className="flex flex-wrap gap-2">
                  {srPickupLocations.map((loc: any) => (
                    <button
                      key={loc.id || loc.pickup_location}
                      type="button"
                      onClick={() => {
                        setWhLocationName(loc.pickup_location || 'Primary');
                        setWhContactName(loc.name || '');
                        setWhPhone(String(loc.phone || '').slice(-10));
                        setWhAddress(loc.address || '');
                        setWhCity(loc.city || '');
                        setWhState(loc.state || '');
                        setWhPincode(String(loc.pin_code || ''));
                      }}
                      className="min-h-[38px] px-3 rounded-lg border border-zinc-300 bg-[#FAFAF8] text-xs font-semibold cursor-pointer"
                    >
                      Use "{loc.pickup_location}" ({loc.pin_code})
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Shiprocket Pickup Location Nickname *
                </label>
                <input
                  type="text"
                  required
                  value={whLocationName}
                  onChange={(e) => setWhLocationName(e.target.value)}
                  placeholder="home"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Seller / Contact Name *
                </label>
                <input
                  type="text"
                  required
                  value={whContactName}
                  onChange={(e) => setWhContactName(e.target.value)}
                  placeholder="VexoKart Dispatch"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Warehouse Mobile (10-digit) *
                </label>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  inputMode="numeric"
                  value={whPhone}
                  onChange={(e) => setWhPhone(e.target.value.replace(/\D/g, ''))}
                  placeholder="9876543210"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Warehouse Street Address *
                </label>
                <input
                  type="text"
                  required
                  value={whAddress}
                  onChange={(e) => setWhAddress(e.target.value)}
                  placeholder="Plot / Shop / Building, Street"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">City *</label>
                <input
                  type="text"
                  required
                  value={whCity}
                  onChange={(e) => setWhCity(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">State *</label>
                <input
                  type="text"
                  required
                  value={whState}
                  onChange={(e) => setWhState(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Pickup Pincode (6-digit) *
                </label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  inputMode="numeric"
                  value={whPincode}
                  onChange={(e) => setWhPincode(e.target.value.replace(/\D/g, ''))}
                  placeholder="110001"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Seller GSTIN (Optional)
                </label>
                <input
                  type="text"
                  value={whGstin}
                  onChange={(e) => setWhGstin(e.target.value.toUpperCase())}
                  placeholder="27ABCDE1234F1Z5"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm uppercase"
                />
              </div>
              <button
                type="submit"
                disabled={savingWarehouse}
                className="min-h-[44px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                {savingWarehouse ? 'Saving...' : 'Save Warehouse Address'}
              </button>
            </div>
          </form>
        )}

        {/* Sanitized API Logs Viewer (Never stores passwords or access tokens) */}
        {showApiLogs && (
          <div className="pt-4 border-t border-zinc-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-bold text-[#18181B]">
                  Shiprocket API Logs ({apiLogs.length})
                </h3>
                <p className="text-[11px] text-zinc-500">
                  Credentials, passwords, and bearer tokens are redacted and never stored.
                </p>
              </div>
              <button
                type="button"
                onClick={loadShippingStatus}
                className="min-h-[36px] px-3 rounded-lg border border-zinc-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
            </div>
            {apiLogs.length === 0 ? (
              <p className="text-xs text-zinc-500">No shipping API calls recorded yet.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-zinc-100 border border-zinc-200 rounded-xl">
                {apiLogs.map((log) => (
                  <div key={log.id} className="p-3 text-xs space-y-0.5 tabular-nums">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-[#18181B]">
                        {log.method} {log.endpoint}
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          log.success ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        HTTP {log.http_status ?? 'ERR'} · {log.duration_ms ?? 0}ms
                      </span>
                    </div>
                    {log.error_message && <p className="text-red-700">{log.error_message}</p>}
                    <p className="text-[11px] text-zinc-500">
                      {new Date(log.created_at).toLocaleString('en-IN')}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-start gap-2.5 p-3.5 rounded-2xl border text-xs sm:text-sm ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Phase 5: Razorpay Gateway & Payment Filters Strip */}
      <div className="bg-white rounded-2xl border border-zinc-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <CreditCard className="w-4 h-4 text-[#EA580C]" />
            <span className="font-display font-bold text-sm text-[#18181B]">
              Payments &amp; Razorpay
            </span>
            <span
              className={`px-2 py-0.5 rounded-md font-bold ${
                paymentGatewayStatus?.razorpayConfigured
                  ? paymentGatewayStatus.razorpayMode === 'test'
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-emerald-100 text-emerald-800'
                  : 'bg-zinc-100 text-zinc-700'
              }`}
            >
              {paymentGatewayStatus?.razorpayConfigured
                ? paymentGatewayStatus.razorpayMode === 'test'
                  ? 'Razorpay Test Mode'
                  : 'Razorpay Live Mode'
                : 'Razorpay Keys Not Set'}
            </span>
            {paymentGatewayStatus?.maskedKeyId && (
              <span className="font-mono text-[11px] text-zinc-500">
                Key: {paymentGatewayStatus.maskedKeyId}
              </span>
            )}
            <span className="text-zinc-500">
              · Webhook: <strong>{paymentGatewayStatus?.webhookConfigured ? 'Verified' : 'Secret Pending'}</strong>
            </span>
            <span className="text-zinc-500">
              · Store Online Pay:{' '}
              <strong>{paymentGatewayStatus?.onlinePaymentEnabled ? 'Enabled' : 'Disabled'}</strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
            <button
              type="button"
              onClick={() => {
                setPaymentMethodFilter('all');
                setPaymentStatusFilter('all');
              }}
              className={`min-h-[34px] px-2.5 rounded-lg border font-semibold cursor-pointer ${
                paymentMethodFilter === 'all' && paymentStatusFilter === 'all'
                  ? 'bg-[#18181B] text-white border-[#18181B]'
                  : 'bg-[#FAFAF8] text-zinc-700 border-zinc-200'
              }`}
            >
              All ({paymentSummary.totalCount})
            </button>
            <button
              type="button"
              onClick={() => setPaymentStatusFilter(paymentStatusFilter === 'paid' ? 'all' : 'paid')}
              className={`min-h-[34px] px-2.5 rounded-lg border font-semibold cursor-pointer ${
                paymentStatusFilter === 'paid'
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200'
              }`}
            >
              Paid ({paymentSummary.paidCount})
            </button>
            <button
              type="button"
              onClick={() =>
                setPaymentStatusFilter(paymentStatusFilter === 'pending' ? 'all' : 'pending')
              }
              className={`min-h-[34px] px-2.5 rounded-lg border font-semibold cursor-pointer ${
                paymentStatusFilter === 'pending'
                  ? 'bg-amber-700 text-white border-amber-700'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              Pending ({paymentSummary.pendingPaymentCount})
            </button>
            <button
              type="button"
              onClick={() =>
                setPaymentStatusFilter(paymentStatusFilter === 'failed' ? 'all' : 'failed')
              }
              className={`min-h-[34px] px-2.5 rounded-lg border font-semibold cursor-pointer ${
                paymentStatusFilter === 'failed'
                  ? 'bg-red-700 text-white border-red-700'
                  : 'bg-red-50 text-red-800 border-red-200'
              }`}
            >
              Failed ({paymentSummary.failedPaymentCount})
            </button>
            <button
              type="button"
              onClick={() =>
                setPaymentStatusFilter(paymentStatusFilter === 'refunded' ? 'all' : 'refunded')
              }
              className={`min-h-[34px] px-2.5 rounded-lg border font-semibold cursor-pointer ${
                paymentStatusFilter === 'refunded'
                  ? 'bg-zinc-800 text-white border-zinc-800'
                  : 'bg-zinc-100 text-zinc-700 border-zinc-200'
              }`}
            >
              Refunded ({paymentSummary.refundedCount})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-zinc-100">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              Filter by Payment Method
            </label>
            <select
              value={paymentMethodFilter}
              onChange={(e) => setPaymentMethodFilter(e.target.value as 'all' | PaymentMethod)}
              className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium"
            >
              <option value="all">All Payment Methods ({paymentSummary.totalCount})</option>
              <option value="cod">Cash on Delivery / COD ({paymentSummary.codCount})</option>
              <option value="razorpay">Razorpay Online ({paymentSummary.razorpayCount})</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              Filter by Payment Status
            </label>
            <select
              value={paymentStatusFilter}
              onChange={(e) => setPaymentStatusFilter(e.target.value as 'all' | PaymentStatus)}
              className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium"
            >
              <option value="all">All Payment Statuses</option>
              <option value="pending">Pending</option>
              <option value="paid">Paid</option>
              <option value="failed">Failed</option>
              <option value="refunded">Refunded</option>
              <option value="partially_refunded">Partially Refunded</option>
            </select>
          </div>
          {(paymentMethodFilter !== 'all' || paymentStatusFilter !== 'all') && (
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => {
                  setPaymentMethodFilter('all');
                  setPaymentStatusFilter('all');
                }}
                className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 cursor-pointer"
              >
                Clear Payment Filters
              </button>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              Shipping Label Print Size
            </label>
            <select
              value={preferredLabelLayout}
              onChange={(e) => setPreferredLabelLayout(e.target.value as ShippingLabelLayout)}
              className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium"
            >
              <option value="a4">A4 Printable PDF (Courier B&amp;W)</option>
              <option value="thermal">4×6&quot; Thermal Label PDF</option>
            </select>
          </div>

          {shiprocketMode === 'production' && (
            <div>
              <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                Production Label Source
              </label>
              <select
                value={preferredLabelSource}
                onChange={(e) => setPreferredLabelSource(e.target.value as 'official' | 'custom')}
                className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium"
              >
                <option value="custom">VexoKart Custom B&amp;W Label (AWB Barcode)</option>
                <option value="official">Official Shiprocket Compliance PDF</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* 11 Order & Shipping Workflow Tabs */}
      <div className="flex items-center gap-1.5 p-1 bg-zinc-200/70 rounded-xl overflow-x-auto">
        {ORDER_TABS.map((tab) => {
          const active = activeTab === tab.key;
          const cnt = counts[tab.key] ?? 0;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`min-h-[42px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer tabular-nums transition-colors ${
                active ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600 hover:text-[#18181B]'
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-[11px] text-[#EA580C]">({cnt})</span>
            </button>
          );
        })}
      </div>

      {/* Orders List */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 text-sm text-zinc-500 flex items-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin text-[#EA580C]" />
          <span>Loading {ORDER_TABS.find((t) => t.key === activeTab)?.label}...</span>
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-2">
          <PackageCheck className="w-8 h-8 text-zinc-300 mx-auto" />
          <p className="text-sm font-semibold text-[#18181B]">
            No orders in "{ORDER_TABS.find((t) => t.key === activeTab)?.label}"
          </p>
          <p className="text-xs text-zinc-500">
            Orders move across stages as you confirm them, assign real AWBs, book pickups, and receive courier tracking updates.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const shipment = getActiveShipmentForOrder(order);
            const pickup = (order.pickup_requests ?? [])[0] || null;
            const label = getActiveLabelForOrder(order, shipment?.id, 'label_url');
            const latestPayment = (order.payments ?? [])[0] || null;
            const isExpanded = expandedOrderId === order.id;
            const isAnyBusy = isOrderActionBusy(order.id);
            const svc = serviceabilityByOrder[order.id];
            const canVerifyRazorpay =
              order.payment_method === 'razorpay' &&
              order.payment_status !== 'paid' &&
              order.payment_status !== 'refunded' &&
              order.payment_status !== 'partially_refunded';
            const canTrackRefund =
              order.payment_status === 'paid' ||
              order.payment_status === 'refunded' ||
              order.payment_status === 'partially_refunded';

            return (
              <article
                key={order.id}
                className="bg-white rounded-2xl border border-zinc-200 overflow-hidden"
              >
                {/* Order Summary Row */}
                <div className="p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                        <span className="font-mono text-sm font-bold text-[#18181B]">
                          {order.order_number}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold uppercase text-[#EA580C]">
                          {shipment?.awb_code && order.status === 'ready_to_ship'
                            ? 'AWB GENERATED'
                            : order.status.replace(/_/g, ' ')}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold uppercase ${
                            order.payment_status === 'paid'
                              ? 'bg-emerald-100 text-emerald-800'
                              : order.payment_status === 'failed'
                              ? 'bg-red-100 text-red-800'
                              : order.payment_status === 'refunded' ||
                                order.payment_status === 'partially_refunded'
                              ? 'bg-zinc-200 text-zinc-800'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {order.payment_method.toUpperCase()} · {order.payment_status.replace(/_/g, ' ')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {new Date(order.created_at).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>

                      <p className="text-sm font-semibold text-[#18181B]">
                        {order.address_snapshot.full_name} ·{' '}
                        <span className="font-mono text-xs text-zinc-600">
                          {order.address_snapshot.city}, {order.address_snapshot.pincode}
                        </span>
                      </p>

                      <p className="text-xs text-zinc-600 tabular-nums">
                        Payment:{' '}
                        <strong>
                          {order.payment_method === 'cod'
                            ? `COD (Collect ₹${Number(order.total_amount).toLocaleString('en-IN')})`
                            : `Prepaid Razorpay (${order.payment_status.replace(/_/g, ' ')})`}
                        </strong>
                        {' · '}
                        {(order.order_items ?? []).reduce((acc, i) => acc + i.quantity, 0)} unit(s)
                        {latestPayment?.provider_payment_id && (
                          <>
                            {' · '}
                            <span className="font-mono text-[11px] text-zinc-700">
                              Txn: {latestPayment.provider_payment_id}
                            </span>
                          </>
                        )}
                        {latestPayment?.method_detail && (
                          <> · {latestPayment.method_detail}</>
                        )}
                      </p>

                      {latestPayment?.failure_reason && order.payment_status !== 'paid' && (
                        <p className="text-[11px] text-red-700">
                          Payment note: {latestPayment.failure_reason}
                        </p>
                      )}

                      {latestPayment?.refund_status && latestPayment.refund_status !== 'none' && (
                        <p className="text-[11px] text-zinc-700 font-medium">
                          Refund tracking:{' '}
                          <span className="uppercase font-bold">
                            {latestPayment.refund_status.replace(/_/g, ' ')}
                          </span>
                          {latestPayment.refund_amount !== null &&
                          latestPayment.refund_amount !== undefined
                            ? ` · ₹${Number(latestPayment.refund_amount).toLocaleString('en-IN')}`
                            : ''}
                          {latestPayment.refund_reference
                            ? ` · Ref: ${latestPayment.refund_reference}`
                            : ''}
                        </p>
                      )}

                      {shipment && (
                        <p className="text-xs text-zinc-700 font-mono">
                          {isSimulatedShipmentRecord(shipment, label) && (
                            <span className="inline-block mr-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-sans text-[10px] font-bold">
                              TEST ONLY
                            </span>
                          )}
                          {shipment.courier_name ? `${shipment.courier_name} · ` : ''}
                          {shipment.awb_code
                            ? `AWB: ${shipment.awb_code} · Shipment #${shipment.provider_shipment_id}`
                            : `Shipment ID: ${shipment.provider_shipment_id} (AWB pending)`}
                        </p>
                      )}

                      {pickup && (
                        <p
                          className={`text-xs font-medium ${
                            pickup.pickup_status === 'scheduled'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                          }`}
                        >
                          Pickup: {pickup.pickup_status.toUpperCase()}
                          {pickup.pickup_token_number ? ` · Token ${pickup.pickup_token_number}` : ''}
                          {pickup.scheduled_date
                            ? ` · ${new Date(pickup.scheduled_date).toLocaleDateString('en-IN')}`
                            : ''}
                          {pickup.failure_reason ? ` — ${pickup.failure_reason}` : ''}
                        </p>
                      )}

                      {order.gst_invoice && (
                        <p className="text-[11px] font-medium text-zinc-700 flex items-center gap-1.5">
                          <FileSpreadsheet className="w-3.5 h-3.5 text-[#EA580C]" />
                          {order.gst_invoice.invoice_status === 'pending_gst_config' ? (
                            <span className="text-amber-800">
                              GST Invoice Pending Seller GSTIN Config
                            </span>
                          ) : (
                            <span className="font-mono font-semibold text-[#18181B]">
                              GST Invoice: {order.gst_invoice.invoice_number} (
                              {order.gst_invoice.invoice_status.replace(/_/g, ' ')})
                            </span>
                          )}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-base font-extrabold text-[#18181B] tabular-nums">
                        ₹{Number(order.total_amount).toLocaleString('en-IN')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>Details</span>
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Mobile-First Workflow Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-100">
                    {(order.status === 'new' || order.status === 'confirmed') && (
                      <>
                        {!(order.payment_method === 'razorpay' && order.payment_status !== 'paid') && (
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleConfirmOrder(order)}
                            className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <PackageCheck className="w-4 h-4" />
                            <span>
                              {isOrderActionBusy(order.id, 'confirm')
                                ? 'Confirming...'
                                : 'Confirm Order (Move to Ready to Ship)'}
                            </span>
                          </button>
                        )}

                        {canVerifyRazorpay && (
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleVerifyRazorpayStatus(order)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <ShieldCheck className="w-4 h-4 text-[#EA580C]" />
                            <span>
                              {isOrderActionBusy(order.id, 'verify_payment')
                                ? 'Verifying with Razorpay...'
                                : 'Verify Payment Status'}
                            </span>
                          </button>
                        )}

                        {confirmCancelId === order.id ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleCancelOrder(order)}
                              className="min-h-[44px] px-3.5 rounded-xl bg-red-600 text-white text-xs font-semibold cursor-pointer"
                            >
                              {isOrderActionBusy(order.id, 'cancel') ? 'Cancelling...' : 'Confirm Cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(null)}
                              className="min-h-[44px] px-3 rounded-xl border border-zinc-300 text-xs cursor-pointer"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(order.id)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-red-200 text-red-700 text-xs font-semibold cursor-pointer"
                          >
                            Cancel Order
                          </button>
                        )}
                      </>
                    )}

                    {order.status === 'ready_to_ship' && (
                      <div className="contents">
                        {confirmCancelId === order.id ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleCancelOrder(order)}
                              className="min-h-[44px] px-3.5 rounded-xl bg-red-600 text-white text-xs font-semibold cursor-pointer"
                            >
                              {isOrderActionBusy(order.id, 'cancel') ? 'Cancelling...' : 'Confirm Cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(null)}
                              className="min-h-[44px] px-3 rounded-xl border border-zinc-300 text-xs cursor-pointer"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(order.id)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold cursor-pointer"
                          >
                            Cancel Order
                          </button>
                        )}
                      </div>
                    )}

                    {(order.status === 'confirmed' || order.status === 'ready_to_ship') &&
                      !shipment?.awb_code &&
                      !(order.payment_method === 'razorpay' && order.payment_status !== 'paid') && (
                        <>
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleOneClickShip(order)}
                            className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {isOrderActionBusy(order.id, 'one_click_ship') ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <FileText className="w-4 h-4" />
                            )}
                            <span>
                              {isOrderActionBusy(order.id, 'one_click_ship')
                                ? shiprocketMode === 'test'
                                  ? 'Simulating TEST AWB & Label...'
                                  : 'Generating AWB, Label & Pickup...'
                                : shiprocketMode === 'test'
                                ? 'Simulate TEST AWB & Sample Label (No Pickup)'
                                : 'Generate AWB & Download Shipping Label'}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleCheckServiceability(order)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Search className="w-4 h-4 text-[#EA580C]" />
                            <span>
                              {isOrderActionBusy(order.id, 'serviceability')
                                ? 'Checking Rates...'
                                : 'Check Serviceability & Rates'}
                            </span>
                          </button>

                          {!shipment && order.status === 'ready_to_ship' && (
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleCreateShipment(order)}
                              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <Truck className="w-4 h-4 text-[#18181B]" />
                              <span>
                                {isOrderActionBusy(order.id, 'create_shipment')
                                  ? 'Creating Shipment...'
                                  : shiprocketMode === 'test'
                                  ? 'Simulate Shipment Only'
                                  : 'Create Shipment Only'}
                              </span>
                            </button>
                          )}

                          {shipment?.provider_order_id && shiprocketMode !== 'test' && !isSimulatedShipmentRecord(shipment, label) && (
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleSyncFromShiprocket(order)}
                              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`w-4 h-4 text-[#EA580C] ${
                                  isOrderActionBusy(order.id, 'sync_shiprocket') ? 'animate-spin' : ''
                                }`}
                              />
                              <span>
                                {isOrderActionBusy(order.id, 'sync_shiprocket')
                                  ? 'Syncing...'
                                  : 'Sync from Shiprocket'}
                              </span>
                            </button>
                          )}

                          {order.status === 'ready_to_ship' && (
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleDiagnoseAwb(order)}
                              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <Terminal className="w-4 h-4 text-zinc-700" />
                              <span>
                                {isOrderActionBusy(order.id, 'diagnose_awb')
                                  ? 'Diagnosing...'
                                  : 'Diagnose AWB'}
                              </span>
                            </button>
                          )}
                        </>
                      )}

                    {shipment?.awb_code && (
                      <>
                        {!label?.label_url || workflowByOrder[order.id]?.canRetryLabel ? (
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleOneClickShip(order, { forceRefreshLabel: true })}
                            className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {isOrderActionBusy(order.id, 'one_click_ship') ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <RotateCcw className="w-4 h-4" />
                            )}
                            <span>
                              {isOrderActionBusy(order.id, 'one_click_ship')
                                ? 'Generating Label...'
                                : 'Retry Label'}
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleDownloadOfficialLabelPdf(order)}
                            className="min-h-[44px] px-3.5 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Download className="w-4 h-4 text-[#F5C518]" />
                            <span>
                              {isOrderActionBusy(order.id, 'download_label')
                                ? 'Fetching PDF...'
                                : shiprocketMode === 'test' || isSimulatedShipmentRecord(shipment, label)
                                ? `Download TEST ${
                                    preferredLabelLayout === 'thermal' ? '4×6"' : 'A4'
                                  } Label`
                                : preferredLabelSource === 'official'
                                ? 'Download Official Shiprocket PDF'
                                : `Download VexoKart ${
                                    preferredLabelLayout === 'thermal' ? '4×6"' : 'A4'
                                  } Label`}
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isAnyBusy}
                          onClick={() => handleOpenLabelPreview(order)}
                          className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Eye className="w-4 h-4 text-[#18181B]" />
                          <span>
                            {isOrderActionBusy(order.id, 'preview_label')
                              ? 'Opening PDF...'
                              : shiprocketMode === 'test' || isSimulatedShipmentRecord(shipment, label)
                              ? 'View TEST Sample PDF'
                              : 'View / Print PDF'}
                          </span>
                        </button>

                        {isSimulatedShipmentRecord(shipment, label) && (
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleResetTestShipment(order)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4 text-amber-800" />
                            <span>
                              {isOrderActionBusy(order.id, 'reset_test')
                                ? 'Clearing Test...'
                                : 'Reset Test Shipment'}
                            </span>
                          </button>
                        )}

                        {shiprocketMode === 'production' &&
                          !isSimulatedShipmentRecord(shipment, label) &&
                          label?.label_url &&
                          (!pickup || pickup.pickup_status !== 'scheduled') &&
                          (order.status === 'ready_to_ship' || order.status === 'confirmed') && (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="date"
                                value={pickupDateByOrder[order.id] || ''}
                                onChange={(e) =>
                                  setPickupDateByOrder((prev) => ({
                                    ...prev,
                                    [order.id]: e.target.value,
                                  }))
                                }
                                aria-label="Pickup date"
                                className="min-h-[44px] px-2.5 rounded-xl border border-zinc-300 text-xs"
                              />
                              <button
                                type="button"
                                disabled={isAnyBusy}
                                onClick={() => handleRequestPickup(order)}
                                className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <CalendarClock className="w-4 h-4" />
                                <span>
                                  {isOrderActionBusy(order.id, 'request_pickup')
                                    ? 'Booking Pickup...'
                                    : pickup?.pickup_status === 'failed' ||
                                      workflowByOrder[order.id]?.canRetryPickup
                                    ? 'Retry Pickup'
                                    : 'Request Pickup'}
                                </span>
                              </button>
                            </div>
                          )}

                        {shiprocketMode === 'production' && !isSimulatedShipmentRecord(shipment, label) && (
                          <>
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleDownloadManifest(order)}
                              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <ClipboardList className="w-4 h-4 text-[#EA580C]" />
                              <span>
                                {isOrderActionBusy(order.id, 'manifest')
                                  ? 'Downloading...'
                                  : 'Download Manifest'}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleTrackShipment(order)}
                              className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`w-4 h-4 text-[#EA580C] ${
                                  isOrderActionBusy(order.id, 'track') ? 'animate-spin' : ''
                                }`}
                              />
                              <span>
                                {isOrderActionBusy(order.id, 'track') ? 'Syncing...' : 'Track Shipment'}
                              </span>
                            </button>
                          </>
                        )}
                      </>
                    )}

                    {order.payment_method === 'cod' &&
                      order.status === 'delivered' &&
                      order.payment_status !== 'paid' && (
                        <button
                          type="button"
                          disabled={isAnyBusy}
                          onClick={() => handleConfirmCodCollection(order)}
                          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Banknote className="w-4 h-4" />
                          <span>
                            {isOrderActionBusy(order.id, 'confirm_cod')
                              ? 'Confirming COD...'
                              : 'Confirm COD Collected'}
                          </span>
                        </button>
                      )}

                    {order.gst_invoice &&
                      order.gst_invoice.invoice_status !== 'pending_gst_config' && (
                        <button
                          type="button"
                          disabled={isAnyBusy}
                          onClick={() => handleDownloadAdminGstInvoice(order)}
                          className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Download className="w-4 h-4 text-[#EA580C]" />
                          <span>
                            {isOrderActionBusy(order.id, 'download_gst')
                              ? 'PDF...'
                              : 'GST Invoice PDF'}
                          </span>
                        </button>
                      )}
                  </div>

                  {/* Live One-Click Dispatch Progress Banner & 6-Step Status Tracker */}
                  {(liveProgressStageByOrder[order.id] ||
                    workflowByOrder[order.id] ||
                    shipment ||
                    pickup ||
                    order.status === 'ready_to_ship') && (
                    <div className="pt-3 border-t border-zinc-200 space-y-2.5">
                      {liveProgressStageByOrder[order.id] && (
                        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2 font-medium">
                          <Loader2 className="w-4 h-4 animate-spin text-[#EA580C] shrink-0" />
                          <span>{liveProgressStageByOrder[order.id]}</span>
                        </div>
                      )}

                      <div className="rounded-xl border border-zinc-200 bg-[#FAFAF8] p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-[#18181B]">
                            Shiprocket Dispatch Workflow Status
                          </p>
                          {workflowByOrder[order.id]?.error && (
                            <span className="text-[11px] font-semibold text-red-700">
                              Stopped at: {workflowByOrder[order.id].failedStep?.replace(/_/g, ' ') || 'step'}
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {deriveOrderWorkflowSteps(
                            order,
                            workflowByOrder[order.id],
                            isOrderActionBusy(order.id, 'one_click_ship'),
                            shiprocketMode
                          ).map((step) => (
                            <div
                              key={step.key}
                              className={`p-2.5 rounded-lg border text-xs flex items-start gap-2 ${
                                step.status === 'completed'
                                  ? 'bg-emerald-50/70 border-emerald-200'
                                  : step.status === 'failed'
                                  ? 'bg-red-50 border-red-200'
                                  : step.status === 'running'
                                  ? 'bg-amber-50 border-amber-300'
                                  : step.status === 'skipped'
                                  ? 'bg-zinc-100 border-zinc-200'
                                  : 'bg-white border-zinc-200'
                              }`}
                            >
                              {step.status === 'completed' ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                              ) : step.status === 'failed' ? (
                                <XCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                              ) : step.status === 'running' ? (
                                <Loader2 className="w-4 h-4 text-[#EA580C] animate-spin shrink-0 mt-0.5" />
                              ) : (
                                <Clock className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                              )}
                              <div className="min-w-0">
                                <p className="font-semibold text-[#18181B] leading-snug">
                                  {step.label}
                                </p>
                                <p
                                  className={`text-[11px] leading-snug mt-0.5 break-words ${
                                    step.status === 'failed'
                                      ? 'text-red-700'
                                      : step.status === 'completed'
                                      ? 'text-emerald-800'
                                      : 'text-zinc-600'
                                  }`}
                                >
                                  {step.detail}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Serviceability Result / Non-Serviceable Alert / Courier Selection */}
                  {svc && !shipment?.awb_code && (
                    <div className="pt-3 border-t border-zinc-200 space-y-2">
                      {svc.serviceable && svc.couriers.length > 0 ? (
                        <>
                          <p className="text-xs font-bold text-[#18181B] tabular-nums">
                            Available Couriers ({svc.pickupPostcode} → {svc.deliveryPostcode} · {svc.weightKg} kg)
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                            {svc.couriers.slice(0, 6).map((c) => {
                              const selected = svc.selectedCourierId === c.courier_company_id;
                              return (
                                <button
                                  key={c.courier_company_id}
                                  type="button"
                                  onClick={() =>
                                    setServiceabilityByOrder((prev) => ({
                                      ...prev,
                                      [order.id]: { ...prev[order.id], selectedCourierId: c.courier_company_id },
                                    }))
                                  }
                                  className={`p-3 rounded-xl border text-left text-xs cursor-pointer transition-colors ${
                                    selected
                                      ? 'border-[#18181B] bg-[#F5C518]/15'
                                      : 'border-zinc-200 bg-[#FAFAF8] hover:border-zinc-400'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-[#18181B] truncate">{c.courier_name}</span>
                                    <span className="font-mono font-extrabold tabular-nums">
                                      ₹{c.rate}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-zinc-600 mt-1 tabular-nums">
                                    Freight ₹{c.freight_charge}
                                    {c.cod_charges > 0 ? ` + COD ₹${c.cod_charges}` : ''} · ETD:{' '}
                                    {c.etd || `${c.estimated_delivery_days}d`} ·{' '}
                                    {c.is_surface ? 'Surface' : 'Air'}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </>
                      ) : (
                        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                          <strong>Not Serviceable:</strong>{' '}
                          {svc.message ||
                            `No courier partners available between ${svc.pickupPostcode} and ${svc.deliveryPostcode}.`}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Read-only AWB Pre-flight Diagnostics */}
                  {awbDiagnosisByOrder[order.id] && !shipment?.awb_code && (
                    <div className="pt-3 border-t border-zinc-200 space-y-2">
                      <p className="text-xs font-bold text-[#18181B]">
                        Shiprocket AWB Pre-Flight Diagnostic ({order.order_number})
                      </p>
                      <div className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-[#FAFAF8]">
                        {awbDiagnosisByOrder[order.id].checks.map((chk) => (
                          <div key={chk.step} className="p-2.5 flex items-start justify-between gap-2 text-xs">
                            <div className="space-y-0.5">
                              <p className="font-mono font-semibold text-[#18181B]">
                                {chk.step} · HTTP {chk.status ?? '—'}
                              </p>
                              <p className={chk.ok ? 'text-emerald-800' : 'text-red-700'}>{chk.detail}</p>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-bold shrink-0 ${
                                chk.ok
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {chk.ok ? 'PASS' : 'FAIL'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Expanded Admin Order Details, Official Shipping Label Download & Tracking Timeline */}
                {isExpanded && (
                  <div className="border-t border-zinc-200 bg-[#FAFAF8] p-4 sm:p-5 space-y-4 text-xs">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-[#EA580C]" />
                          <span>Customer Delivery Address</span>
                        </p>
                        <p className="font-semibold text-[#18181B]">{order.address_snapshot.full_name}</p>
                        <p className="text-zinc-600 leading-relaxed">
                          {order.address_snapshot.address_line1}
                          {order.address_snapshot.address_line2
                            ? `, ${order.address_snapshot.address_line2}`
                            : ''}
                          <br />
                          {order.address_snapshot.city}, {order.address_snapshot.state} —{' '}
                          <span className="font-mono font-semibold">{order.address_snapshot.pincode}</span>
                        </p>
                        <p className="font-mono text-zinc-700 flex items-center gap-1 pt-0.5">
                          <Phone className="w-3 h-3" /> +91 {order.address_snapshot.phone}
                        </p>
                      </div>

                      <div className="space-y-1">
                        <p className="font-bold text-[#18181B]">Order Items ({order.order_items.length})</p>
                        <div className="divide-y divide-zinc-200 bg-white rounded-xl border border-zinc-200 px-3">
                          {order.order_items.map((item) => (
                            <div key={item.id} className="py-2 flex justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-medium text-[#18181B] truncate">{item.product_name}</p>
                                <p className="font-mono text-[11px] text-zinc-500">
                                  SKU: {item.sku} · Qty {item.quantity}
                                </p>
                              </div>
                              <span className="font-mono font-semibold tabular-nums shrink-0">
                                ₹{Number(item.line_total).toLocaleString('en-IN')}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Admin Order Details: Shipping Label & Pickup Status Box */}
                    {(shipment || pickup) && (
                      <div className="bg-white rounded-xl border border-zinc-200 p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <p className="font-bold text-[#18181B]">
                            {isSimulatedShipmentRecord(shipment, label)
                              ? 'Simulated TEST Shipment & Label Details'
                              : 'Shiprocket Shipment & Label Details'}
                          </p>
                          {shipment && (
                            <p className="text-zinc-600 font-mono text-[11px]">
                              Order ID: {shipment.provider_order_id || '—'} · Shipment ID:{' '}
                              {shipment.provider_shipment_id || '—'} · Courier:{' '}
                              {shipment.courier_name || 'Pending'} · AWB:{' '}
                              {shipment.awb_code || 'Pending'} · Label:{' '}
                              {label?.label_url
                                ? isSimulatedShipmentRecord(shipment, label) || shiprocketMode === 'test'
                                  ? 'TEST ONLY Sample PDF Ready'
                                  : 'Official PDF Ready'
                                : 'Not Generated Yet'}
                            </p>
                          )}
                          {pickup && (
                            <p className="text-[11px] text-zinc-600">
                              Pickup Status: <strong>{pickup.pickup_status}</strong>
                              {pickup.pickup_token_number ? ` · Token ${pickup.pickup_token_number}` : ''}
                              {pickup.failure_reason ? ` · ${pickup.failure_reason}` : ''}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {shipment?.awb_code ? (
                            <>
                              <button
                                type="button"
                                disabled={isAnyBusy}
                                onClick={() => handleDownloadOfficialLabelPdf(order)}
                                className="min-h-[40px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <Download className="w-4 h-4" />
                                <span>
                                  {isOrderActionBusy(order.id, 'download_label')
                                    ? 'Fetching PDF...'
                                    : shiprocketMode === 'test' || isSimulatedShipmentRecord(shipment, label)
                                    ? 'Download TEST Label (PDF)'
                                    : label?.label_url
                                    ? 'Download Shipping Label'
                                    : 'Fetch & Download Shipping Label'}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={isAnyBusy}
                                onClick={() => handleOpenLabelPreview(order)}
                                className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-[#18181B] font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <Eye className="w-4 h-4" />
                                <span>
                                  {isOrderActionBusy(order.id, 'preview_label')
                                    ? 'Loading...'
                                    : 'View & Print Label'}
                                </span>
                              </button>
                            </>
                          ) : shipment?.provider_order_id && shiprocketMode !== 'test' && !isSimulatedShipmentRecord(shipment, label) ? (
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleSyncFromShiprocket(order)}
                              className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 text-[#EA580C] ${
                                  isOrderActionBusy(order.id, 'sync_shiprocket') ? 'animate-spin' : ''
                                }`}
                              />
                              <span>Sync AWB from Shiprocket</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )}

                    {/* Phase 5: Payment Transaction Details & Manual Refund Tracking */}
                    <div className="bg-white rounded-xl border border-zinc-200 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                            <CreditCard className="w-3.5 h-3.5 text-[#EA580C]" />
                            <span>Payment &amp; Refund Details</span>
                          </p>
                          <p className="text-[11px] text-zinc-600">
                            Method: <strong>{order.payment_method.toUpperCase()}</strong> · Status:{' '}
                            <strong className="uppercase">{order.payment_status.replace(/_/g, ' ')}</strong>
                            {latestPayment?.method_detail ? ` · ${latestPayment.method_detail}` : ''}
                            {latestPayment?.razorpay_mode ? ` · Mode: ${latestPayment.razorpay_mode}` : ''}
                          </p>
                          {order.payment_method === 'razorpay' && (
                            <p className="font-mono text-[11px] text-zinc-600">
                              Gateway Order: {latestPayment?.provider_order_id || 'Pending'} · Payment ID:{' '}
                              {latestPayment?.provider_payment_id || 'Unpaid'}
                              {latestPayment?.verified_at
                                ? ` · Verified ${new Date(latestPayment.verified_at).toLocaleString('en-IN')}`
                                : ''}
                            </p>
                          )}
                          {latestPayment?.failure_reason && order.payment_status !== 'paid' && (
                            <p className="text-[11px] text-red-700">
                              Failure Reason: {latestPayment.failure_reason}
                            </p>
                          )}
                          {latestPayment?.refund_status && latestPayment.refund_status !== 'none' && (
                            <p className="text-[11px] text-zinc-700">
                              Refund Status:{' '}
                              <strong className="uppercase">
                                {latestPayment.refund_status.replace(/_/g, ' ')}
                              </strong>
                              {latestPayment.refund_amount !== null &&
                              latestPayment.refund_amount !== undefined
                                ? ` · ₹${Number(latestPayment.refund_amount).toLocaleString('en-IN')}`
                                : ''}
                              {latestPayment.refund_reference
                                ? ` · Ref: ${latestPayment.refund_reference}`
                                : ''}
                              {latestPayment.refund_notes ? ` · ${latestPayment.refund_notes}` : ''}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {canVerifyRazorpay && (
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleVerifyRazorpayStatus(order)}
                              className="min-h-[38px] px-3 rounded-lg border border-zinc-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <ShieldCheck className="w-3.5 h-3.5 text-[#EA580C]" />
                              <span>Sync Razorpay Status</span>
                            </button>
                          )}
                          {canTrackRefund && (
                            <button
                              type="button"
                              onClick={() => handleOpenRefundForm(order)}
                              className="min-h-[38px] px-3 rounded-lg border border-zinc-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-zinc-700" />
                              <span>Track Refund Status</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {showRefundFormOrderId === order.id && canTrackRefund && (
                        <div className="pt-3 border-t border-zinc-200 space-y-3">
                          <p className="text-[11px] text-zinc-600">
                            Manual refund tracking only — updating status here records internal status &amp; reference without triggering an automatic Razorpay payout.
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                                Refund Status
                              </label>
                              <select
                                value={refundStatusByOrder[order.id] || 'refund_requested'}
                                onChange={(e) =>
                                  setRefundStatusByOrder((prev) => ({
                                    ...prev,
                                    [order.id]: e.target.value as RefundTrackingStatus,
                                  }))
                                }
                                className="w-full min-h-[40px] px-2.5 rounded-lg border border-zinc-300 bg-white text-xs"
                              >
                                <option value="none">None / Active Paid</option>
                                <option value="refund_requested">Refund Requested</option>
                                <option value="refund_processing">Refund Processing</option>
                                <option value="partially_refunded">Partially Refunded</option>
                                <option value="refunded">Refunded</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                                Refund Amount (₹)
                              </label>
                              <input
                                type="number"
                                min="0"
                                max={Number(order.total_amount)}
                                step="0.01"
                                value={refundAmountByOrder[order.id] ?? ''}
                                onChange={(e) =>
                                  setRefundAmountByOrder((prev) => ({
                                    ...prev,
                                    [order.id]: e.target.value,
                                  }))
                                }
                                className="w-full min-h-[40px] px-2.5 rounded-lg border border-zinc-300 font-mono text-xs"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                                Refund Reference ID
                              </label>
                              <input
                                type="text"
                                placeholder="rfnd_... or UTR"
                                value={refundRefByOrder[order.id] ?? ''}
                                onChange={(e) =>
                                  setRefundRefByOrder((prev) => ({
                                    ...prev,
                                    [order.id]: e.target.value,
                                  }))
                                }
                                className="w-full min-h-[40px] px-2.5 rounded-lg border border-zinc-300 font-mono text-xs"
                              />
                            </div>
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2.5">
                            <input
                              type="text"
                              placeholder="Optional refund reason or admin note..."
                              value={refundNotesByOrder[order.id] ?? ''}
                              onChange={(e) =>
                                setRefundNotesByOrder((prev) => ({
                                  ...prev,
                                  [order.id]: e.target.value,
                                }))
                              }
                              className="flex-1 min-h-[40px] px-2.5 rounded-lg border border-zinc-300 text-xs"
                            />
                            <button
                              type="button"
                              disabled={isAnyBusy}
                              onClick={() => handleSaveRefundTracking(order)}
                              className="min-h-[40px] px-4 rounded-lg bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-xs cursor-pointer disabled:opacity-50"
                            >
                              {isOrderActionBusy(order.id, 'save_refund')
                                ? 'Saving...'
                                : 'Save Refund Tracking'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {(order.shipment_events ?? []).length > 0 && (
                      <div className="space-y-2">
                        <p className="font-bold text-[#18181B]">Live Tracking Timeline</p>
                        <div className="bg-white rounded-xl border border-zinc-200 divide-y divide-zinc-100">
                          {(order.shipment_events ?? []).map((ev) => (
                            <div key={ev.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <p className="font-semibold text-[#18181B]">{ev.event_status}</p>
                                <p className="text-zinc-600">
                                  {ev.description}
                                  {ev.location ? ` · ${ev.location}` : ''}
                                </p>
                              </div>
                              <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                                {new Date(ev.event_time).toLocaleString('en-IN')}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ShippingLabelModal
        isOpen={Boolean(labelModalOrder)}
        accessToken={accessToken}
        order={labelModalOrder}
        seller={seller}
        shiprocketMode={shiprocketMode}
        initialLayout={preferredLabelLayout}
        initialSource={shiprocketMode === 'test' ? 'custom' : preferredLabelSource}
        onOrderUpdated={(updated) => {
          setLabelModalOrder(updated);
          refreshAll();
        }}
        onClose={() => setLabelModalOrder(null)}
      />
        </>
      )}
    </div>
  );
};
