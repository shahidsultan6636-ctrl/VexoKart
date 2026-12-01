import React, { useCallback, useEffect, useState } from 'react';
import {
  Truck,
  PackageCheck,
  Search,
  MapPin,
  FileText,
  Printer,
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
} from 'lucide-react';
import { ShippingLabelModal } from './ShippingLabelModal';
import type {
  CourierOption,
  OrderRecord,
  SellerAddressConfig,
  ShippingApiLogRecord,
} from '../types/vexokart';

interface AdminShippingConsoleProps {
  accessToken: string;
  onOrdersUpdated?: () => void;
}

type OrderTabKey =
  | 'new'
  | 'confirmed'
  | 'ready_to_ship'
  | 'pickup_scheduled'
  | 'shipped'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'rto_returns';

const ORDER_TABS: Array<{ key: OrderTabKey; label: string }> = [
  { key: 'new', label: 'New Orders' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'ready_to_ship', label: 'Ready to Ship' },
  { key: 'pickup_scheduled', label: 'Pickup Scheduled' },
  { key: 'shipped', label: 'Shipped' },
  { key: 'in_transit', label: 'In Transit' },
  { key: 'out_for_delivery', label: 'Out for Delivery' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'rto_returns', label: 'RTO / Returns' },
];

interface SellerInfo {
  storeName: string;
  gstin: string;
  supportPhone: string;
  supportEmail: string;
  pickupLocationName: string;
  pickupAddress: SellerAddressConfig;
  returnAddress: Omit<SellerAddressConfig, 'pickup_location_name' | 'email'>;
}

export const AdminShippingConsole: React.FC<AdminShippingConsoleProps> = ({
  accessToken,
  onOrdersUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<OrderTabKey>('new');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [actionOrderId, setActionOrderId] = useState<string | null>(null);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  // Shiprocket Provider Status & Seller Warehouse
  const [shiprocketConfigured, setShiprocketConfigured] = useState(false);
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  const [seller, setSeller] = useState<SellerInfo | null>(null);
  const [srPickupLocations, setSrPickupLocations] = useState<any[]>([]);
  const [apiLogs, setApiLogs] = useState<ShippingApiLogRecord[]>([]);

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
        couriers: CourierOption[];
        selectedCourierId: number | null;
        weightKg: number;
        pickupPostcode: string;
        deliveryPostcode: string;
      }
    >
  >({});
  const [pickupDateByOrder, setPickupDateByOrder] = useState<Record<string, string>>({});

  // Feedback & Label Modal
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [labelModalOrder, setLabelModalOrder] = useState<OrderRecord | null>(null);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const loadShippingStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/shipping/status', { headers: authHeaders });
      const data = await res.json();
      if (res.ok) {
        setShiprocketConfigured(Boolean(data.shiprocketConfigured));
        setWebhookConfigured(Boolean(data.webhookSecretConfigured));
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
        if (Array.isArray(data.pickupLocations)) setSrPickupLocations(data.pickupLocations);
        if (Array.isArray(data.apiLogs)) setApiLogs(data.apiLogs);
      }
    } catch {
      // Keep safe defaults
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const loadOrders = useCallback(
    async (tab: OrderTabKey = activeTab) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/admin/shipping/orders?status=${encodeURIComponent(tab)}`, {
          headers: authHeaders,
        });
        const data = await res.json();
        if (res.ok) {
          setOrders(data.orders || []);
          setCounts(data.counts || {});
        }
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accessToken, activeTab]
  );

  useEffect(() => {
    loadShippingStatus();
  }, [loadShippingStatus]);

  useEffect(() => {
    loadOrders(activeTab);
  }, [activeTab, loadOrders]);

  const refreshAll = async (nextTab?: OrderTabKey) => {
    const targetTab = nextTab || activeTab;
    if (nextTab && nextTab !== activeTab) setActiveTab(nextTab);
    await Promise.all([loadOrders(targetTab), loadShippingStatus()]);
    if (onOrdersUpdated) onOrdersUpdated();
  };

  const handleSaveWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWarehouse(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/shipping/seller-settings', {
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
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Could not save pickup warehouse details.' });
      } else {
        setSeller(data.seller);
        setShowWarehouseForm(false);
        setFeedback({ type: 'ok', text: 'Pickup & return warehouse address saved.' });
      }
    } finally {
      setSavingWarehouse(false);
    }
  };

  const handleConfirmOrder = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/confirm`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Unable to confirm order.' });
      } else {
        setFeedback({
          type: 'ok',
          text: `Order ${order.order_number} verified and moved to Ready to Ship.`,
        });
        await refreshAll('ready_to_ship');
        setExpandedOrderId(order.id);
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleCancelOrder = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/cancel`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Unable to cancel order.' });
      } else {
        setConfirmCancelId(null);
        setFeedback({ type: 'ok', text: `Order ${order.order_number} cancelled and stock restored.` });
        await refreshAll();
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleCheckServiceability = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/serviceability`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Serviceability check failed.' });
      } else {
        const couriers: CourierOption[] = data.couriers || [];
        setServiceabilityByOrder((prev) => ({
          ...prev,
          [order.id]: {
            couriers,
            selectedCourierId: couriers[0]?.courier_company_id ?? null,
            weightKg: data.packageMetrics?.weightKg ?? 0.5,
            pickupPostcode: data.pickupPostcode,
            deliveryPostcode: data.deliveryPostcode,
          },
        }));
        if (couriers.length === 0) {
          setFeedback({
            type: 'err',
            text: `No courier partners returned serviceability for pincode ${order.address_snapshot.pincode}.`,
          });
        }
        await loadShippingStatus();
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleCreateShipment = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/create-shipment`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Shipment creation failed.' });
      } else {
        setFeedback({
          type: 'ok',
          text: data.duplicatePrevented
            ? `Existing shipment reused for ${order.order_number}.`
            : `Shiprocket shipment #${data.shipment?.provider_shipment_id} created.`,
        });
        await refreshAll();
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleGenerateAwb = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    const chosenCourier = serviceabilityByOrder[order.id]?.selectedCourierId ?? undefined;
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/generate-awb`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ courierCompanyId: chosenCourier }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'AWB generation failed.' });
      } else {
        setFeedback({
          type: 'ok',
          text: `AWB ${data.shipment?.awb_code} assigned (${data.shipment?.courier_name}).`,
        });
        await refreshAll();
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleGenerateAndOpenLabel = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const existingLabel = (order.shipping_labels ?? [])[0];
      if (existingLabel?.label_url) {
        setLabelModalOrder(order);
        return;
      }
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/generate-label`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Unable to generate shipping label PDF.' });
      } else {
        await refreshAll();
        setLabelModalOrder(data.order || order);
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleRequestPickup = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const pickupDate = pickupDateByOrder[order.id] || undefined;
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/request-pickup`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ pickupDate }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Courier pickup booking failed.' });
        await refreshAll();
      } else {
        setFeedback({
          type: 'ok',
          text: `Pickup scheduled for ${order.order_number}${
            data.pickupRequest?.pickup_token_number
              ? ` · Token: ${data.pickupRequest.pickup_token_number}`
              : ''
          }`,
        });
        await refreshAll('pickup_scheduled');
        setExpandedOrderId(order.id);
      }
    } finally {
      setActionOrderId(null);
    }
  };

  const handleDownloadManifest = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const existingManifest = (order.shipping_labels ?? [])[0]?.manifest_url;
      if (!existingManifest) {
        const genRes = await fetch(`/api/admin/shipping/orders/${order.id}/manifest`, {
          method: 'POST',
          headers: authHeaders,
        });
        const genData = await genRes.json();
        if (!genRes.ok) {
          setFeedback({ type: 'err', text: genData.error || 'Manifest generation failed.' });
          return;
        }
        await refreshAll();
      }

      const pdfRes = await fetch(`/api/admin/shipping/orders/${order.id}/manifest/pdf`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!pdfRes.ok) {
        const errData = await pdfRes.json().catch(() => ({}));
        setFeedback({ type: 'err', text: errData.error || 'Manifest PDF unavailable.' });
        return;
      }
      const blob = await pdfRes.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VexoKart-Manifest-${order.order_number}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } finally {
      setActionOrderId(null);
    }
  };

  const handleTrackShipment = async (order: OrderRecord) => {
    setActionOrderId(order.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/track`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Live tracking lookup failed.' });
      } else {
        setFeedback({ type: 'ok', text: `Live tracking synced for ${order.order_number}.` });
        await refreshAll();
      }
    } finally {
      setActionOrderId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Provider Connection & Warehouse Header */}
      <div className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            {shiprocketConfigured ? (
              <Truck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
            )}
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#18181B]">
                {shiprocketConfigured
                  ? 'Shiprocket Live Connected'
                  : 'Shipping Provider Not Connected'}
              </h2>
              <p className="text-xs text-zinc-600 mt-0.5">
                {shiprocketConfigured
                  ? `Pickup: ${seller?.pickupLocationName || 'Primary'} (${
                      seller?.pickupAddress?.pincode || 'Set pincode'
                    }) · Webhook ${webhookConfigured ? 'Verified' : 'Secret Pending'}`
                  : 'Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD in AI Studio Secrets to enable serviceability, AWB, courier PDF labels, pickup booking, and live tracking.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
          <form
            onSubmit={handleSaveWarehouse}
            className="pt-4 border-t border-zinc-200 space-y-4"
          >
            <h3 className="font-display text-sm font-bold text-[#18181B]">
              Seller Pickup &amp; Return Address (Required for Labels &amp; Shiprocket)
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
                  placeholder="Primary"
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
                className="min-h-[44px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
              >
                {savingWarehouse ? 'Saving...' : 'Save Warehouse Address'}
              </button>
            </div>
          </form>
        )}

        {/* API Logs Viewer */}
        {showApiLogs && (
          <div className="pt-4 border-t border-zinc-200 space-y-2">
            <h3 className="font-display text-sm font-bold text-[#18181B]">
              Recent Shiprocket API Audit Logs
            </h3>
            {apiLogs.length === 0 ? (
              <p className="text-xs text-zinc-500">No shipping API calls recorded yet.</p>
            ) : (
              <div className="max-h-60 overflow-y-auto divide-y divide-zinc-100 border border-zinc-200 rounded-xl">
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
                    {log.error_message && (
                      <p className="text-red-700">{log.error_message}</p>
                    )}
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

      {/* 10 Meesho-Style Order Status Tabs */}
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
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 text-sm text-zinc-500">
          Loading {ORDER_TABS.find((t) => t.key === activeTab)?.label}...
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-2">
          <PackageCheck className="w-8 h-8 text-zinc-300 mx-auto" />
          <p className="text-sm font-semibold text-[#18181B]">
            No orders in "{ORDER_TABS.find((t) => t.key === activeTab)?.label}"
          </p>
          <p className="text-xs text-zinc-500">
            Orders move automatically as you confirm them, assign AWBs, book pickups, and track deliveries.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const shipment = (order.shipments ?? []).find((s) => s.status !== 'cancelled') || null;
            const pickup = (order.pickup_requests ?? [])[0] || null;
            const label = (order.shipping_labels ?? [])[0] || null;
            const isExpanded = expandedOrderId === order.id;
            const isBusy = actionOrderId === order.id;
            const svc = serviceabilityByOrder[order.id];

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
                          {order.status.replace(/_/g, ' ')}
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
                            : `Prepaid Razorpay (${order.payment_status})`}
                        </strong>
                        {' · '}
                        {(order.order_items ?? []).reduce((acc, i) => acc + i.quantity, 0)} unit(s)
                      </p>

                      {shipment && (
                        <p className="text-xs text-zinc-700 font-mono">
                          {shipment.courier_name ? `${shipment.courier_name} · ` : ''}
                          {shipment.awb_code
                            ? `AWB: ${shipment.awb_code}`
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
                          {pickup.failure_reason ? ` — ${pickup.failure_reason}` : ''}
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
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleConfirmOrder(order)}
                          className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <PackageCheck className="w-4 h-4" />
                          <span>{isBusy ? 'Verifying...' : 'Confirm Order (Move to Ready to Ship)'}</span>
                        </button>

                        {confirmCancelId === order.id ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleCancelOrder(order)}
                              className="min-h-[44px] px-3.5 rounded-xl bg-red-600 text-white text-xs font-semibold cursor-pointer"
                            >
                              Confirm Cancel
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
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleCheckServiceability(order)}
                          className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Search className="w-4 h-4 text-[#EA580C]" />
                          <span>Check Serviceability &amp; Rates</span>
                        </button>

                        {!shipment && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleCreateShipment(order)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Truck className="w-4 h-4 text-[#18181B]" />
                            <span>Create Shipment</span>
                          </button>
                        )}

                        {!shipment?.awb_code && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleGenerateAwb(order)}
                            className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <FileText className="w-4 h-4" />
                            <span>{isBusy ? 'Processing...' : 'Generate Real AWB'}</span>
                          </button>
                        )}
                      </>
                    )}

                    {shipment?.awb_code && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleGenerateAndOpenLabel(order)}
                          className="min-h-[44px] px-3.5 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Printer className="w-4 h-4 text-[#F5C518]" />
                          <span>{label?.label_url ? 'Download / Print Label' : 'Generate Label PDF'}</span>
                        </button>

                        {(!pickup || pickup.pickup_status !== 'scheduled') &&
                          order.status === 'ready_to_ship' && (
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
                                disabled={isBusy}
                                onClick={() => handleRequestPickup(order)}
                                className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <CalendarClock className="w-4 h-4" />
                                <span>{isBusy ? 'Booking...' : 'Request Pickup'}</span>
                              </button>
                            </div>
                          )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDownloadManifest(order)}
                          className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <ClipboardList className="w-4 h-4 text-[#EA580C]" />
                          <span>Download Manifest</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleTrackShipment(order)}
                          className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-4 h-4 text-[#EA580C] ${isBusy ? 'animate-spin' : ''}`} />
                          <span>Track Shipment</span>
                        </button>
                      </>
                    )}
                  </div>

                  {/* Available Courier Serviceability Selector */}
                  {svc && svc.couriers.length > 0 && !shipment?.awb_code && (
                    <div className="pt-3 border-t border-zinc-200 space-y-2">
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
                                ETD: {c.etd || `${c.estimated_delivery_days}d`} ·{' '}
                                {c.is_surface ? 'Surface' : 'Air'} · Rating {c.rating}/5
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Expanded Order Details & Tracking Timeline */}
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
        onClose={() => setLabelModalOrder(null)}
      />
    </div>
  );
};
