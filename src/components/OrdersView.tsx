import React, { useEffect, useMemo, useState } from 'react';
import {
  Package,
  ShoppingBag,
  MapPin,
  AlertCircle,
  RefreshCw,
  Truck,
  ExternalLink,
  CheckCircle2,
  Clock,
  CreditCard,
  RotateCcw,
  Download,
  XCircle,
  ShieldCheck,
  Bell,
  ChevronRight,
  Search,
  Eye,
  ShieldAlert,
  IndianRupee,
  X,
  Info,
  HelpCircle,
} from 'lucide-react';
import { loadRazorpayScript } from './CheckoutModal';
import type {
  CancellationEligibility,
  NotificationRecord,
  OrderRecord,
  PaymentRecord,
  RefundRecord,
  ReturnPolicyConfig,
  ReturnRequestRecord,
  ReturnRequestStatus,
  ShipmentEventRecord,
  ShipmentRecord,
  UserProfile,
} from '../types/vexokart';

interface OrdersViewProps {
  isSignedIn: boolean;
  accessToken: string | null;
  profile: UserProfile | null;
  orders: OrderRecord[];
  loading: boolean;
  onRefresh: () => Promise<void> | void;
  onPaymentCompleted: () => Promise<void> | void;
  onCancelOrder: (orderId: string) => Promise<void>;
  onSignIn: () => void;
  onShopNow: () => void;
}

const TRACKING_STEPS = [
  { key: 'pickup_scheduled', label: 'Pickup Scheduled' },
  { key: 'picked_up', label: 'Picked Up' },
  { key: 'in_transit', label: 'In Transit' },
  { key: 'out_for_delivery', label: 'Out for Delivery' },
  { key: 'delivered', label: 'Delivered' },
] as const;

const CANCELLATION_REASONS = [
  'Ordered by mistake',
  'Found a better price',
  'Delivery taking too long',
  'Changed my mind',
  'Ordered the wrong product',
  'Other',
] as const;

const RETURN_REASONS = [
  'Defective / Not functioning properly',
  'Damaged item / Broken packaging',
  'Received wrong product or variant',
  'Product differs from website description',
  'Quality not as expected',
  'Size / Fit issue',
  'Missing parts or accessories',
  'Other reason',
];

const RETURN_STATUS_CONFIG: Record<
  ReturnRequestStatus,
  { label: string; bg: string; text: string; border: string; step: number }
> = {
  requested: { label: 'Request Submitted', bg: 'bg-amber-50', text: 'text-amber-800', border: 'border-amber-200', step: 1 },
  pending_verification: { label: 'Pending Verification', bg: 'bg-orange-50', text: 'text-orange-800', border: 'border-orange-200', step: 1 },
  approved: { label: 'Approved by Seller', bg: 'bg-blue-50', text: 'text-blue-800', border: 'border-blue-200', step: 2 },
  pickup_scheduled: { label: 'Reverse Pickup Scheduled', bg: 'bg-purple-50', text: 'text-purple-800', border: 'border-purple-200', step: 3 },
  picked_up: { label: 'Picked Up from Address', bg: 'bg-indigo-50', text: 'text-indigo-800', border: 'border-indigo-200', step: 4 },
  received: { label: 'Inspected at Warehouse', bg: 'bg-teal-50', text: 'text-teal-800', border: 'border-teal-200', step: 5 },
  completed: { label: 'Resolved & Completed', bg: 'bg-emerald-50', text: 'text-emerald-800', border: 'border-emerald-200', step: 6 },
  rejected: { label: 'Request Rejected', bg: 'bg-red-50', text: 'text-red-800', border: 'border-red-200', step: 0 },
  failed: { label: 'Cancellation Failed', bg: 'bg-rose-50', text: 'text-rose-800', border: 'border-rose-200', step: 0 },
  cancelled: { label: 'Cancelled', bg: 'bg-zinc-100', text: 'text-zinc-600', border: 'border-zinc-200', step: 0 },
};

const DISPATCHED_STATUSES = new Set([
  'shipped',
  'picked_up',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'rto',
  'rto_delivered',
  'returned',
]);

const SHIPPED_BLOCK_MESSAGE =
  'Your order has already been shipped and cannot be cancelled now. You can contact our support team for assistance.';

function getSafeHttpsUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatMilestoneLabel(rawStatus: string): string {
  const norm = rawStatus.toLowerCase().trim();
  if (norm === 'rto_delivered') return 'RTO Delivered';
  if (norm.includes('rto')) return 'RTO';
  if (norm.includes('fail') || norm.includes('undelivered')) return 'Delivery Failed';
  if (norm === 'cancelled' || norm === 'canceled') return 'Cancelled';
  if (norm === 'delivered') return 'Delivered';
  if (norm === 'out_for_delivery' || norm.includes('out for delivery')) return 'Out for Delivery';
  if (norm === 'in_transit' || norm.includes('transit')) return 'In Transit';
  if (norm === 'picked_up' || norm === 'shipped' || norm.includes('picked')) return 'Shipped / Picked Up';
  if (norm === 'pickup_scheduled' || norm.includes('pickup')) return 'Pickup Scheduled';
  if (norm === 'ready_to_ship') return 'Packed · Ready to Ship';
  if (norm === 'confirmed') return 'Confirmed';
  if (norm === 'new') return 'Order Placed';
  if (norm === 'awb_assigned') return 'AWB Assigned';
  return rawStatus.replace(/_/g, ' ');
}

function getOrderStatusBadge(order: OrderRecord): { label: string; cls: string } {
  const s = (order.status || '').toLowerCase();
  if (s === 'cancelled') {
    return { label: 'Cancelled', cls: 'bg-rose-100 text-rose-800 border-rose-200' };
  }
  if (s === 'delivered') {
    return { label: 'Delivered', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  }
  if (s === 'out_for_delivery') {
    return { label: 'Out for Delivery', cls: 'bg-amber-100 text-amber-900 border-amber-300' };
  }
  if (s === 'shipped' || s === 'picked_up' || s === 'in_transit') {
    return { label: formatMilestoneLabel(s), cls: 'bg-indigo-100 text-indigo-800 border-indigo-200' };
  }
  if (s === 'ready_to_ship') {
    return { label: 'Packed / Ready to Ship', cls: 'bg-sky-100 text-sky-800 border-sky-200' };
  }
  if (s === 'confirmed') {
    return { label: 'Confirmed', cls: 'bg-blue-100 text-blue-800 border-blue-200' };
  }
  if (s === 'rto' || s === 'returned') {
    return { label: formatMilestoneLabel(s), cls: 'bg-orange-100 text-orange-800 border-orange-200' };
  }
  return { label: 'New Order', cls: 'bg-[#F5C518]/25 text-[#18181B] border-[#F5C518]/60' };
}

function getCompletedStepIndex(orderStatus: string, shipment?: ShipmentRecord): number {
  const s = (shipment?.status || orderStatus).toLowerCase();
  if (s === 'delivered') return 4;
  if (s === 'out_for_delivery') return 3;
  if (s === 'in_transit') return 2;
  if (s === 'shipped' || s === 'picked_up') return 1;
  if (s === 'pickup_scheduled') return 0;
  return -1;
}

function getLatestPayment(order: OrderRecord): PaymentRecord | null {
  const list = [...(order.payments ?? [])];
  if (list.length === 0) return null;
  const captured = list.find((p) => p.status === 'captured' || p.status === 'refunded');
  if (captured) return captured;
  list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return list[0];
}

function getPaymentStatusDisplay(order: OrderRecord) {
  if (order.payment_method === 'cod') {
    if (order.payment_status === 'paid') {
      return { label: 'COD Collected', cls: 'bg-emerald-100 text-emerald-800' };
    }
    if (order.payment_status === 'refunded' || order.payment_status === 'partially_refunded') {
      return {
        label: order.payment_status === 'refunded' ? 'Refunded' : 'Partially Refunded',
        cls: 'bg-zinc-100 text-zinc-800',
      };
    }
    if (order.status === 'cancelled') {
      return { label: 'COD Cancelled (No Charge)', cls: 'bg-zinc-100 text-zinc-700' };
    }
    return {
      label: `COD Payable ₹${Number(order.total_amount).toLocaleString('en-IN')}`,
      cls: 'bg-amber-100 text-amber-900',
    };
  }

  const latestRefundStatus =
    order.refund_records?.[0]?.status || order.payments?.[0]?.refund_status || null;
  if (
    order.payment_status === 'paid' &&
    (latestRefundStatus === 'processing' ||
      latestRefundStatus === 'refund_processing' ||
      latestRefundStatus === 'refund_requested')
  ) {
    return { label: 'Refund Processing', cls: 'bg-amber-100 text-amber-900' };
  }

  switch (order.payment_status) {
    case 'paid':
      return { label: 'Paid (Razorpay)', cls: 'bg-emerald-100 text-emerald-800' };
    case 'failed':
      return { label: 'Payment Failed', cls: 'bg-red-100 text-red-800' };
    case 'refunded':
      return { label: 'Refunded', cls: 'bg-emerald-100 text-emerald-800' };
    case 'partially_refunded':
      return { label: 'Partially Refunded', cls: 'bg-zinc-100 text-zinc-800' };
    default:
      return { label: 'Payment Pending', cls: 'bg-amber-100 text-amber-900' };
  }
}

function getFallbackEligibility(
  order: OrderRecord,
  activeReq?: ReturnRequestRecord
): CancellationEligibility {
  if (order.cancellation_eligibility) {
    return order.cancellation_eligibility;
  }
  const activeShipment =
    order.shipments?.find((s) => s.status !== 'cancelled') ?? order.shipments?.[0];
  const shipStatus = (activeShipment?.status || '').toLowerCase();
  const orderStatus = (order.status || '').toLowerCase();
  const hasPickupScheduled = (order.pickup_requests ?? []).some(
    (p) => p.pickup_status === 'scheduled'
  );
  const refundPreview = {
    refundEligible: order.payment_status === 'paid',
    gateway: (order.payment_status === 'paid'
      ? order.payment_method === 'razorpay'
        ? 'razorpay'
        : 'cod_manual'
      : 'none') as 'razorpay' | 'cod_manual' | 'none',
    amount: order.payment_status === 'paid' ? Number(order.total_amount || 0) : 0,
    label:
      order.payment_status === 'paid'
        ? 'Original Payment Method (Razorpay)'
        : 'COD (No Refund Needed)',
  };

  if (orderStatus === 'cancelled') {
    return {
      eligible: false,
      isDispatched: false,
      hasActiveRequest: false,
      mode: 'blocked_terminal',
      code: 'ALREADY_CANCELLED',
      stageLabel: 'Cancelled',
      blockReason: 'This order is already cancelled.',
      adminBlockReason: 'This order is already cancelled.',
      shipmentStatus: shipStatus || null,
      hasAwb: Boolean(activeShipment?.awb_code),
      awbCode: activeShipment?.awb_code || null,
      hasPickupScheduled,
      refundPreview,
    };
  }
  if (DISPATCHED_STATUSES.has(orderStatus) || DISPATCHED_STATUSES.has(shipStatus)) {
    return {
      eligible: false,
      isDispatched: true,
      hasActiveRequest: false,
      mode: 'blocked_dispatched',
      code: 'ALREADY_DISPATCHED',
      stageLabel: formatMilestoneLabel(shipStatus || orderStatus),
      blockReason: SHIPPED_BLOCK_MESSAGE,
      adminBlockReason: SHIPPED_BLOCK_MESSAGE,
      shipmentStatus: shipStatus || orderStatus,
      hasAwb: Boolean(activeShipment?.awb_code),
      awbCode: activeShipment?.awb_code || null,
      hasPickupScheduled,
      refundPreview,
    };
  }
  if (
    activeReq &&
    activeReq.type === 'cancellation' &&
    ['requested', 'pending_verification'].includes(activeReq.status)
  ) {
    return {
      eligible: false,
      isDispatched: false,
      hasActiveRequest: true,
      mode: 'blocked_active_request',
      code: 'DUPLICATE_REQUEST',
      stageLabel: formatMilestoneLabel(orderStatus),
      blockReason: `Cancellation request ${activeReq.request_number} is already in progress.`,
      adminBlockReason: `Active request ${activeReq.request_number} in progress.`,
      shipmentStatus: shipStatus || null,
      hasAwb: Boolean(activeShipment?.awb_code),
      awbCode: activeShipment?.awb_code || null,
      hasPickupScheduled,
      refundPreview,
    };
  }
  const canAuto = ['new', 'confirmed', 'ready_to_ship'].includes(orderStatus);
  return {
    eligible: canAuto,
    isDispatched: false,
    hasActiveRequest: false,
    mode: canAuto ? (activeShipment?.awb_code ? 'shiprocket_cancel' : 'direct') : 'blocked_terminal',
    code: activeShipment?.awb_code ? 'ELIGIBLE_SHIPROCKET_PRE_DISPATCH' : 'ELIGIBLE_DIRECT',
    stageLabel: formatMilestoneLabel(orderStatus),
    blockReason: canAuto ? null : 'Not eligible for cancellation.',
    adminBlockReason: canAuto ? null : 'Not eligible for cancellation.',
    shipmentStatus: shipStatus || null,
    hasAwb: Boolean(activeShipment?.awb_code),
    awbCode: activeShipment?.awb_code || null,
    hasPickupScheduled,
    refundPreview,
  };
}

function getRefundStatusLabel(order: OrderRecord, activeCancelReq?: ReturnRequestRecord) {
  if (order.payment_status === 'refunded') {
    return { label: 'Refund Completed', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  }
  const refStatus =
    activeCancelReq?.refund_status ||
    order.refund_records?.[0]?.status ||
    order.payments?.[0]?.refund_status ||
    null;
  if (
    refStatus === 'processing' ||
    refStatus === 'initiated' ||
    refStatus === 'refund_processing' ||
    refStatus === 'refund_requested'
  ) {
    return { label: 'Refund Processing (5–7 Days)', cls: 'bg-amber-100 text-amber-900 border-amber-200' };
  }
  if (refStatus === 'completed') {
    return { label: 'Refund Completed', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  }
  if (refStatus === 'failed') {
    return { label: 'Refund Needs Review', cls: 'bg-red-100 text-red-800 border-red-200' };
  }
  if (order.status === 'cancelled' && order.payment_method === 'cod' && order.payment_status !== 'paid') {
    return { label: 'No Refund Needed (Unpaid COD)', cls: 'bg-zinc-100 text-zinc-700 border-zinc-200' };
  }
  if (order.status === 'cancelled' && order.payment_status === 'paid') {
    return { label: 'Refund Pending Initiation', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  }
  return null;
}

export const OrdersView: React.FC<OrdersViewProps> = ({
  isSignedIn,
  accessToken,
  profile,
  orders,
  loading,
  onRefresh,
  onPaymentCompleted,
  onCancelOrder: _onCancelOrder,
  onSignIn,
  onShopNow,
}) => {
  const [activeTab, setActiveTab] = useState<'orders' | 'returns'>('orders');
  const [orderFilter, setOrderFilter] = useState<'all' | 'active' | 'shipped' | 'cancelled'>('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [expandedTrackingId, setExpandedTrackingId] = useState<string | null>(null);
  const [detailOrder, setDetailOrder] = useState<OrderRecord | null>(null);
  const [retryingOrderId, setRetryingOrderId] = useState<string | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Notifications state
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);

  // Smart Cancel Modal State
  const [orderToCancel, setOrderToCancel] = useState<OrderRecord | null>(null);
  const [cancelReason, setCancelReason] = useState<string>(CANCELLATION_REASONS[0]);
  const [cancelNotes, setCancelNotes] = useState('');
  const [submittingCancel, setSubmittingCancel] = useState(false);
  const [cancelResultState, setCancelResultState] = useState<{
    status: 'idle' | 'success' | 'error';
    message?: string;
    order?: OrderRecord | null;
    request?: ReturnRequestRecord | null;
    refundRecord?: RefundRecord | null;
    stockRestoredQty?: number;
  }>({ status: 'idle' });

  // Return / Replace Modal State
  const [orderToReturn, setOrderToReturn] = useState<OrderRecord | null>(null);
  const [returnType, setReturnType] = useState<'return' | 'replacement'>('return');
  const [selectedItems, setSelectedItems] = useState<Record<string, { quantity: number; selected: boolean }>>({});
  const [returnReason, setReturnReason] = useState(RETURN_REASONS[0]);
  const [returnNotes, setReturnNotes] = useState('');
  const [returnImageUrl, setReturnImageUrl] = useState('');
  const [submittingReturn, setSubmittingReturn] = useState(false);

  // Customer Return Requests, Refunds & Policy Data
  const [customerRequests, setCustomerRequests] = useState<ReturnRequestRecord[]>([]);
  const [customerRefunds, setCustomerRefunds] = useState<RefundRecord[]>([]);
  const [policy, setPolicy] = useState<ReturnPolicyConfig>({
    return_window_days: 7,
    cancellation_window_hours: 24,
    replacement_enabled: true,
    return_eligible_categories: [],
  });
  const [cancellingRequestId, setCancellingRequestId] = useState<string | null>(null);

  const loadReturnsAndNotifications = async () => {
    if (!accessToken) return;
    try {
      const [reqRes, polRes, refRes, notifRes] = await Promise.all([
        fetch('/api/returns/my-requests', { headers: { Authorization: `Bearer ${accessToken}` } }),
        fetch('/api/returns/policy'),
        fetch('/api/returns/my-refunds', { headers: { Authorization: `Bearer ${accessToken}` } }),
        fetch('/api/notifications', { headers: { Authorization: `Bearer ${accessToken}` } }),
      ]);

      if (reqRes.ok) {
        const d = await reqRes.json();
        setCustomerRequests(d.requests || []);
      }
      if (polRes.ok) {
        const d = await polRes.json();
        if (d.policy) setPolicy(d.policy);
      }
      if (refRes.ok) {
        const d = await refRes.json();
        setCustomerRefunds(d.refunds || []);
      }
      if (notifRes.ok) {
        const d = await notifRes.json();
        setNotifications(d.notifications || []);
        setUnreadCount(Number(d.unreadCount || 0));
      }
    } catch {
      // Safe fallback
    }
  };

  useEffect(() => {
    if (isSignedIn && accessToken) {
      loadReturnsAndNotifications();
    }
  }, [isSignedIn, accessToken, orders]);

  // Keep detail modal synced with latest refreshed orders
  useEffect(() => {
    if (!detailOrder) return;
    const latest = orders.find((o) => o.id === detailOrder.id);
    if (latest) setDetailOrder(latest);
  }, [orders]);

  const handleMarkNotificationsRead = async () => {
    if (!accessToken || notifications.length === 0) return;
    try {
      const res = await fetch('/api/notifications/mark-read', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setUnreadCount(0);
        setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      }
    } catch {
      // Ignore transient error
    }
  };

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return orders.filter((o) => {
      if (orderFilter === 'cancelled' && o.status !== 'cancelled') return false;
      if (orderFilter === 'shipped' && !DISPATCHED_STATUSES.has((o.status || '').toLowerCase())) return false;
      if (orderFilter === 'active' && (o.status === 'cancelled' || o.status === 'delivered')) return false;
      if (!q) return true;
      const numMatch = (o.order_number || '').toLowerCase().includes(q);
      const itemMatch = (o.order_items ?? []).some((it) =>
        (it.product_name || '').toLowerCase().includes(q)
      );
      return numMatch || itemMatch;
    });
  }, [orders, orderFilter, orderSearch]);

  // Open Smart Cancel Modal
  const openCancelModal = (order: OrderRecord) => {
    setOrderToCancel(order);
    setCancelReason(CANCELLATION_REASONS[0]);
    setCancelNotes('');
    setCancelResultState({ status: 'idle' });
    setError(null);
  };

  // Execute Smart Cancellation via Unified Endpoint
  const handleConfirmCancel = async () => {
    if (!orderToCancel || !accessToken) return;
    setSubmittingCancel(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderToCancel.id}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          reason: cancelReason,
          notes: cancelNotes.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setCancelResultState({
          status: 'error',
          message: data.error || 'Unable to cancel this order right now.',
          request: data.request || null,
        });
        await Promise.all([onRefresh(), loadReturnsAndNotifications()]);
        return;
      }

      setCancelResultState({
        status: 'success',
        message:
          data.message ||
          (data.order?.status === 'cancelled'
            ? `Order ${orderToCancel.order_number} cancelled successfully.`
            : `Cancellation request ${data.request?.request_number || ''} submitted for review.`),
        order: data.order || null,
        request: data.request || null,
        refundRecord: data.refundRecord || null,
        stockRestoredQty: Number(data.stockRestoredQty || 0),
      });
      setNotice(
        data.message ||
          `Order ${orderToCancel.order_number} cancellation updated.`
      );
      await Promise.all([onRefresh(), loadReturnsAndNotifications()]);
    } catch (err: any) {
      setCancelResultState({
        status: 'error',
        message: err?.message || 'Network error while cancelling order.',
      });
    } finally {
      setSubmittingCancel(false);
    }
  };

  // Open Return Modal
  const openReturnModal = (order: OrderRecord) => {
    setOrderToReturn(order);
    setReturnType('return');
    setReturnReason(RETURN_REASONS[0]);
    setReturnNotes('');
    setReturnImageUrl('');
    setError(null);

    const initialMap: Record<string, { quantity: number; selected: boolean }> = {};
    for (const item of order.order_items || []) {
      initialMap[item.id] = { quantity: item.quantity, selected: true };
    }
    setSelectedItems(initialMap);
  };

  const handleConfirmReturn = async () => {
    if (!orderToReturn || !accessToken) return;

    const itemsToSubmit = Object.entries(selectedItems)
      .filter(([_, val]) => val.selected && val.quantity > 0)
      .map(([orderItemId, val]) => ({
        orderItemId,
        quantity: val.quantity,
        reason: returnReason,
      }));

    if (itemsToSubmit.length === 0) {
      setError('Please select at least one item to return or replace.');
      return;
    }

    setSubmittingReturn(true);
    setError(null);
    try {
      const res = await fetch('/api/returns/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          orderId: orderToReturn.id,
          type: returnType,
          reason: returnReason,
          customerNotes: returnNotes.trim(),
          images: returnImageUrl.trim() ? [returnImageUrl.trim()] : [],
          items: itemsToSubmit,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to submit return request.');
      }

      setNotice(
        `${returnType === 'replacement' ? 'Replacement' : 'Return'} request #${data.request?.request_number || ''} submitted successfully!`
      );
      setOrderToReturn(null);
      await Promise.all([loadReturnsAndNotifications(), onRefresh()]);
      setActiveTab('returns');
    } catch (err: any) {
      setError(err.message || 'Unable to submit return request.');
    } finally {
      setSubmittingReturn(false);
    }
  };

  const handleCustomerCancelRequest = async (requestId: string) => {
    if (!accessToken) return;
    setCancellingRequestId(requestId);
    setError(null);
    try {
      const res = await fetch(`/api/returns/${requestId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not cancel request.');
      setNotice('Your pending request has been withdrawn.');
      await loadReturnsAndNotifications();
    } catch (err: any) {
      setError(err.message || 'Failed to withdraw request.');
    } finally {
      setCancellingRequestId(null);
    }
  };

  const handleDownloadGstInvoice = async (order: OrderRecord) => {
    if (!accessToken || !order.gst_invoice) return;
    setError(null);
    setDownloadingInvoiceId(order.id);
    try {
      const res = await fetch(`/api/orders/${order.id}/invoice/pdf?download=1`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData.error || 'Unable to download GST Tax Invoice PDF.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeInv = order.gst_invoice.invoice_number.replace(/[^A-Za-z0-9-_]/g, '_');
      a.download = `VexoKart-Invoice-${safeInv}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setError('Network error downloading GST invoice.');
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  const handleRetryPayment = async (order: OrderRecord) => {
    if (!accessToken || !profile) return;
    setError(null);
    setNotice(null);
    setRetryingOrderId(order.id);

    try {
      const retryRes = await fetch(`/api/orders/${order.id}/retry-payment`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const retryData = await retryRes.json();
      if (!retryRes.ok) {
        setError(retryData.error || 'Unable to initiate Razorpay payment retry.');
        setRetryingOrderId(null);
        return;
      }

      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        setError('Unable to load Razorpay Checkout script. Check your internet connection.');
        setRetryingOrderId(null);
        return;
      }

      let handled = false;
      const markFailure = async (params: {
        cancelled: boolean;
        razorpayPaymentId?: string;
        reason?: string;
      }) => {
        try {
          await fetch('/api/checkout/razorpay/mark-failed', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              orderId: order.id,
              razorpayOrderId: retryData.razorpayOrderId,
              razorpayPaymentId: params.razorpayPaymentId,
              cancelled: params.cancelled,
              reason: params.reason,
            }),
          });
          await onRefresh();
        } catch {
          // Non-fatal
        }
      };

      const rzp = new window.Razorpay({
        key: retryData.keyId,
        amount: retryData.amountPaise,
        currency: retryData.currency,
        name: 'VexoKart',
        description: `Retry Order ${order.order_number}`,
        order_id: retryData.razorpayOrderId,
        prefill: {
          name: profile.full_name,
          email: profile.email,
          contact: profile.phone || '',
        },
        theme: { color: '#F5C518' },
        modal: {
          ondismiss: async () => {
            if (handled) return;
            handled = true;
            await markFailure({
              cancelled: true,
              reason: 'Payment retry cancelled before completion.',
            });
            setError(`Payment retry was cancelled for Order ${order.order_number}.`);
            setRetryingOrderId(null);
          },
        },
        handler: async (response: any) => {
          handled = true;
          setRetryingOrderId(order.id);
          try {
            const verifyRes = await fetch('/api/checkout/razorpay/verify', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`,
              },
              body: JSON.stringify({
                orderId: order.id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok) {
              setError(verifyData.error || 'Payment verification failed.');
              return;
            }
            setNotice(`Payment of ₹${Number(order.total_amount).toLocaleString('en-IN')} verified successfully!`);
            await onPaymentCompleted();
          } catch {
            setError('Payment verification network error. Please refresh to check status.');
          } finally {
            setRetryingOrderId(null);
          }
        },
      });

      rzp.open();
    } catch {
      setError('Unable to initiate Razorpay checkout. Please try again.');
      setRetryingOrderId(null);
    }
  };

  if (!isSignedIn) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-10">
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 sm:p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#F5C518]/25 flex items-center justify-center mx-auto">
            <Package className="w-6 h-6 text-[#EA580C]" />
          </div>
          <h1 className="font-display text-2xl font-bold text-[#18181B]">My Orders &amp; Tracking</h1>
          <p className="text-sm text-zinc-600 max-w-md mx-auto">
            Sign in to track live courier shipments, manage cancellations or refunds, and download GST invoices.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={onSignIn}
              className="min-h-[44px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-semibold text-sm cursor-pointer"
            >
              Sign In to View Orders
            </button>
            <button
              type="button"
              onClick={onShopNow}
              className="min-h-[44px] px-5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-sm font-semibold text-[#18181B] cursor-pointer inline-flex items-center gap-2"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>Continue Shopping</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#EA580C]">
            VexoKart Customer Hub
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B]">
            My Orders, Cancellations &amp; Refunds
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNotifications((v) => !v)}
            className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-2 cursor-pointer transition-colors ${
              unreadCount > 0
                ? 'border-[#F5C518] bg-[#F5C518]/15 text-[#18181B]'
                : 'border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-700'
            }`}
          >
            <Bell className={`w-4 h-4 ${unreadCount > 0 ? 'text-[#EA580C]' : 'text-zinc-500'}`} />
            <span>Updates</span>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-extrabold bg-[#18181B] text-[#F5C518] rounded">
                {unreadCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={async () => {
              await Promise.all([onRefresh(), loadReturnsAndNotifications()]);
            }}
            disabled={loading}
            className="min-h-[40px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Notifications Drawer */}
      {showNotifications && (
        <div className="bg-white rounded-2xl border border-zinc-200 shadow-sm p-4 space-y-3 transition-all">
          <div className="flex items-center justify-between border-b border-zinc-100 pb-2.5">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#EA580C]" />
              <h2 className="text-sm font-bold text-[#18181B]">Order &amp; Cancellation Notifications</h2>
            </div>
            <div className="flex items-center gap-3">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkNotificationsRead}
                  className="text-xs font-bold text-[#EA580C] hover:underline cursor-pointer"
                >
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowNotifications(false)}
                className="text-zinc-400 hover:text-zinc-700 cursor-pointer"
                aria-label="Close notifications"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {notifications.length === 0 ? (
            <p className="text-xs text-zinc-500 py-3 text-center">No notifications yet.</p>
          ) : (
            <div className="divide-y divide-zinc-100 max-h-64 overflow-y-auto">
              {notifications.slice(0, 12).map((notif) => (
                <div
                  key={notif.id}
                  className={`py-2.5 px-2 rounded-lg flex items-start justify-between gap-3 text-xs ${
                    notif.is_read ? 'opacity-75' : 'bg-amber-50/60'
                  }`}
                >
                  <div className="space-y-0.5">
                    <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                      {!notif.is_read && (
                        <span className="w-2 h-2 rounded-sm bg-[#EA580C] inline-block" />
                      )}
                      <span>{notif.title}</span>
                    </p>
                    <p className="text-zinc-600 leading-relaxed">{notif.message}</p>
                  </div>
                  <span className="text-[10px] text-zinc-400 shrink-0 tabular-nums">
                    {new Date(notif.created_at).toLocaleString('en-IN', {
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Primary Section Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('orders')}
          className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors cursor-pointer ${
            activeTab === 'orders'
              ? 'bg-[#18181B] text-white shadow-sm'
              : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <ShoppingBag className="w-4 h-4 text-[#F5C518]" />
          <span>My Orders ({orders.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('returns')}
          className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors cursor-pointer ${
            activeTab === 'returns'
              ? 'bg-[#18181B] text-white shadow-sm'
              : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <RotateCcw className="w-4 h-4 text-[#EA580C]" />
          <span>Cancellations, Returns &amp; Refunds ({customerRequests.length})</span>
          {customerRequests.filter((r) => ['requested', 'pending_verification'].includes(r.status)).length > 0 && (
            <span className="ml-1 px-1.5 py-0.5 text-[10px] font-extrabold bg-amber-500 text-white rounded">
              {customerRequests.filter((r) => ['requested', 'pending_verification'].includes(r.status)).length}
            </span>
          )}
        </button>
      </div>

      {notice && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-900">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-700 hover:text-emerald-900 font-bold text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-700 hover:text-red-900 font-bold text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* TAB 1: ALL ORDERS VIEW */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {activeTab === 'orders' && (
        <>
          {/* Filter + Search Bar */}
          {orders.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-zinc-200">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `All (${orders.length})` },
                    {
                      id: 'active',
                      label: `Active (${orders.filter((o) => o.status !== 'cancelled' && o.status !== 'delivered').length})`,
                    },
                    {
                      id: 'shipped',
                      label: `Shipped & Delivered (${orders.filter((o) => DISPATCHED_STATUSES.has((o.status || '').toLowerCase())).length})`,
                    },
                    {
                      id: 'cancelled',
                      label: `Cancelled (${orders.filter((o) => o.status === 'cancelled').length})`,
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setOrderFilter(f.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      orderFilter === f.id
                        ? 'bg-[#F5C518] text-[#18181B]'
                        : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Search Order # or product..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-zinc-200 bg-[#FAFAF8] focus:bg-white focus:outline-none focus:border-[#18181B]"
                />
              </div>
            </div>
          )}

          {orders.length === 0 ? (
            <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-4">
              <Package className="w-9 h-9 text-zinc-300 mx-auto" />
              <p className="text-sm text-zinc-600">You have not placed any orders yet.</p>
              <button
                type="button"
                onClick={onShopNow}
                className="min-h-[44px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
              >
                Browse Products
              </button>
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-2">
              <p className="text-sm font-bold text-zinc-700">No orders match your filter</p>
              <button
                type="button"
                onClick={() => {
                  setOrderFilter('all');
                  setOrderSearch('');
                }}
                className="text-xs font-bold text-[#EA580C] hover:underline cursor-pointer"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredOrders.map((order) => {
                const activeShipment =
                  order.shipments?.find((s) => s.status !== 'cancelled') ?? order.shipments?.[0];
                const events: ShipmentEventRecord[] = order.shipment_events ?? [];
                const trackingUrl = getSafeHttpsUrl(activeShipment?.tracking_url);
                const activeStepIdx = getCompletedStepIndex(order.status, activeShipment);
                const latestPayment = getLatestPayment(order);
                const payBadge = getPaymentStatusDisplay(order);
                const statusBadge = getOrderStatusBadge(order);

                const canRetryRazorpay =
                  order.payment_method === 'razorpay' &&
                  (order.payment_status === 'failed' || order.payment_status === 'pending') &&
                  order.status !== 'cancelled';

                // Check cancellation/return requests on this order
                const orderRequests = customerRequests.filter((r) => r.order_id === order.id);
                const activeOrderReq = orderRequests.find((r) => r.status !== 'cancelled');
                const activeCancelReq =
                  (order.return_requests ?? []).find(
                    (r) => r.type === 'cancellation' && r.status !== 'cancelled'
                  ) ||
                  orderRequests.find((r) => r.type === 'cancellation' && r.status !== 'cancelled');

                const eligibility = getFallbackEligibility(order, activeCancelReq);
                const refundBadge = getRefundStatusLabel(order, activeCancelReq);

                // Return eligibility: delivered within returnWindowDays
                const isDelivered = order.status === 'delivered';
                const daysSinceOrder = Math.floor(
                  (Date.now() - new Date(order.created_at).getTime()) / (1000 * 60 * 60 * 24)
                );
                const canReturn = isDelivered && daysSinceOrder <= (policy.return_window_days || 7);

                const showTrackingPanel = expandedTrackingId === order.id;

                return (
                  <article
                    key={order.id}
                    className={`bg-white rounded-2xl border overflow-hidden shadow-sm transition-all ${
                      order.status === 'cancelled' ? 'border-rose-200/80' : 'border-zinc-200'
                    }`}
                  >
                    {/* Top Order Summary Header */}
                    <div className="px-5 py-4 bg-[#FAFAF8] border-b border-zinc-200 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                          <span className="font-mono font-extrabold text-[#18181B] text-sm">
                            {order.order_number}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${statusBadge.cls}`}
                          >
                            {statusBadge.label}
                          </span>
                          <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${payBadge.cls}`}>
                            {payBadge.label}
                          </span>
                          {refundBadge && (
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${refundBadge.cls}`}
                            >
                              {refundBadge.label}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-600 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>
                            Ordered:{' '}
                            <strong className="text-zinc-800">
                              {new Date(order.created_at).toLocaleDateString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Method:{' '}
                            <strong className="text-zinc-800">
                              {order.payment_method === 'cod'
                                ? 'Cash on Delivery (COD)'
                                : latestPayment?.method_detail || 'Razorpay Online'}
                            </strong>
                          </span>
                          {activeShipment && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                Shipment:{' '}
                                <strong className="text-[#EA580C]">
                                  {formatMilestoneLabel(activeShipment.status)}
                                </strong>
                              </span>
                            </>
                          )}
                        </p>
                      </div>

                      <div className="text-right tabular-nums">
                        <p className="text-lg font-extrabold text-[#18181B]">
                          ₹{Number(order.total_amount).toLocaleString('en-IN')}
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          {Number(order.delivery_fee) === 0
                            ? 'Free Delivery'
                            : `Incl. ₹${Number(order.delivery_fee)} delivery`}
                        </p>
                      </div>
                    </div>

                    {/* Cancellation Status Banner when cancelled or active cancellation request */}
                    {(order.status === 'cancelled' || activeCancelReq) && (
                      <div
                        className={`px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2 text-xs ${
                          activeCancelReq?.status === 'failed'
                            ? 'bg-rose-50 border-rose-200 text-rose-900'
                            : activeCancelReq?.status === 'rejected'
                            ? 'bg-red-50 border-red-200 text-red-900'
                            : order.status === 'cancelled'
                            ? 'bg-zinc-50 border-zinc-200 text-zinc-800'
                            : 'bg-amber-50 border-amber-200 text-amber-900'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#EA580C]" />
                          <div>
                            <p className="font-bold">
                              {order.status === 'cancelled'
                                ? `Order Cancelled${order.cancellation_reason ? ` — ${order.cancellation_reason}` : ''}`
                                : activeCancelReq?.status === 'failed'
                                ? `Cancellation Requires Admin Attention (${activeCancelReq.request_number})`
                                : activeCancelReq?.status === 'rejected'
                                ? `Cancellation Request Rejected (${activeCancelReq.request_number})`
                                : `Cancellation ${
                                    (activeCancelReq
                                      ? RETURN_STATUS_CONFIG[activeCancelReq.status]?.label
                                      : null) || 'Requested'
                                  } (${activeCancelReq?.request_number || ''})`}
                            </p>
                            {activeCancelReq?.shiprocket_error && activeCancelReq.status === 'failed' && (
                              <p className="text-[11px] text-rose-700 mt-0.5">
                                Courier sync paused: {activeCancelReq.shiprocket_error}. Our admin team has been alerted.
                              </p>
                            )}
                            {activeCancelReq?.rejection_reason && activeCancelReq.status === 'rejected' && (
                              <p className="text-[11px] text-red-700 mt-0.5">
                                Reason: {activeCancelReq.rejection_reason}
                              </p>
                            )}
                            {order.status === 'cancelled' && order.cancelled_at && (
                              <p className="text-[11px] text-zinc-500 mt-0.5">
                                Cancelled on{' '}
                                {new Date(order.cancelled_at).toLocaleString('en-IN', {
                                  dateStyle: 'medium',
                                  timeStyle: 'short',
                                })}
                              </p>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setDetailOrder(order)}
                          className="text-xs font-bold text-[#EA580C] hover:underline cursor-pointer"
                        >
                          View Timeline &rarr;
                        </button>
                      </div>
                    )}

                    {/* Non-cancellation Active Return/Replacement Banner */}
                    {activeOrderReq && activeOrderReq.type !== 'cancellation' && (
                      <div className="px-5 py-2.5 bg-blue-50/70 border-b border-blue-200/80 flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 text-blue-900 font-semibold">
                          <RotateCcw className="w-3.5 h-3.5 text-blue-700" />
                          <span>
                            {activeOrderReq.type === 'replacement' ? 'Replacement Request' : 'Return Request'}{' '}
                            <strong className="font-mono">{activeOrderReq.request_number}</strong>:
                          </span>
                          <span className="px-2 py-0.5 bg-blue-100 text-blue-900 font-bold rounded">
                            {RETURN_STATUS_CONFIG[activeOrderReq.status]?.label || activeOrderReq.status}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab('returns')}
                          className="text-[#EA580C] hover:underline font-bold text-xs cursor-pointer"
                        >
                          Track Return &rarr;
                        </button>
                      </div>
                    )}

                    <div className="p-5 space-y-4">
                      {/* Products List */}
                      <div className="divide-y divide-zinc-100">
                        {order.order_items.map((item) => (
                          <div
                            key={item.id}
                            className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-4"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-14 h-14 rounded-xl bg-zinc-100 border border-zinc-200 overflow-hidden shrink-0 flex items-center justify-center">
                                {item.product_image_url ? (
                                  <img
                                    src={item.product_image_url}
                                    alt={item.product_name}
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <Package className="w-5 h-5 text-zinc-400" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs sm:text-sm font-bold text-[#18181B] truncate">
                                  {item.product_name}
                                </p>
                                <p className="text-[11px] text-zinc-500 mt-0.5">
                                  Qty: <strong className="text-zinc-800">{item.quantity}</strong> · Unit Price: ₹
                                  {Number(item.unit_price).toLocaleString('en-IN')}
                                  {item.variant_title ? ` · ${item.variant_title}` : ''}
                                </p>
                              </div>
                            </div>
                            <p className="text-xs sm:text-sm font-extrabold text-[#18181B] tabular-nums shrink-0">
                              ₹{Number(item.total_price).toLocaleString('en-IN')}
                            </p>
                          </div>
                        ))}
                      </div>

                      {/* Razorpay Retry Notice */}
                      {canRetryRazorpay && (
                        <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 flex flex-wrap items-center justify-between gap-3">
                          <p className="text-xs text-amber-900 font-medium">
                            Online payment is pending or failed. Complete payment to confirm dispatch.
                          </p>
                          <button
                            type="button"
                            disabled={retryingOrderId === order.id}
                            onClick={() => handleRetryPayment(order)}
                            className="px-3.5 py-1.5 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold rounded-xl cursor-pointer"
                          >
                            {retryingOrderId === order.id ? 'Loading...' : 'Pay Online Now'}
                          </button>
                        </div>
                      )}

                      {/* Compact AWB / Courier Info */}
                      {activeShipment && (
                        <div className="p-3 bg-zinc-50 rounded-xl border border-zinc-200 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-zinc-700">
                          <div>
                            Courier: <strong className="text-[#18181B]">{activeShipment.courier_name || 'Assigned shortly'}</strong>
                          </div>
                          <div>
                            AWB Number: <strong className="font-mono text-[#18181B]">{activeShipment.awb_code || 'Pending AWB'}</strong>
                          </div>
                          <div>
                            Shipment Status:{' '}
                            <strong className="text-[#EA580C]">{formatMilestoneLabel(activeShipment.status)}</strong>
                          </div>
                        </div>
                      )}

                      {/* Dispatched Friendly Lock Notice (Strict Rule) */}
                      {eligibility.isDispatched && order.status !== 'cancelled' && (
                        <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 flex items-start gap-2.5 text-xs text-zinc-700">
                          <ShieldAlert className="w-4 h-4 text-[#EA580C] shrink-0 mt-0.5" />
                          <span>{SHIPPED_BLOCK_MESSAGE}</span>
                        </div>
                      )}

                      {/* Expandable Live Tracking Panel */}
                      {showTrackingPanel && (
                        <div className="p-4 rounded-xl bg-[#FAFAF8] border border-zinc-200 space-y-3">
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-bold text-[#18181B] flex items-center gap-1.5">
                              <Truck className="w-4 h-4 text-[#EA580C]" />
                              <span>Live Shipment Tracking</span>
                            </p>
                            {trackingUrl && (
                              <a
                                href={trackingUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-xs font-bold text-[#EA580C] hover:underline inline-flex items-center gap-1"
                              >
                                <span>Open Carrier Page</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                            {TRACKING_STEPS.map((step, idx) => {
                              const done = activeStepIdx >= idx && order.status !== 'cancelled';
                              return (
                                <div
                                  key={step.key}
                                  className={`p-2 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 ${
                                    done
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                      : 'bg-white border-zinc-200 text-zinc-400'
                                  }`}
                                >
                                  <CheckCircle2
                                    className={`w-3.5 h-3.5 shrink-0 ${
                                      done ? 'text-emerald-600' : 'text-zinc-300'
                                    }`}
                                  />
                                  <span className="truncate">{step.label}</span>
                                </div>
                              );
                            })}
                          </div>

                          {events.length > 0 && (
                            <div className="space-y-1.5 pt-1 border-t border-zinc-200/70">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                                Recent Tracking Scans
                              </p>
                              {events.slice(0, 4).map((ev) => (
                                <div key={ev.id} className="flex items-center justify-between text-[11px] text-zinc-600">
                                  <span>
                                    <strong className="text-zinc-800">{formatMilestoneLabel(ev.event_status)}</strong>
                                    {ev.location ? ` · ${ev.location}` : ''}
                                    {ev.description ? ` — ${ev.description}` : ''}
                                  </span>
                                  <span className="text-zinc-400 tabular-nums shrink-0">
                                    {new Date(ev.event_time).toLocaleDateString('en-IN', {
                                      day: 'numeric',
                                      month: 'short',
                                    })}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Card Footer Actions */}
                      <div className="pt-3 border-t border-zinc-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                        <div className="flex items-start gap-1.5 text-zinc-500">
                          <MapPin className="w-3.5 h-3.5 text-[#EA580C] shrink-0 mt-0.5" />
                          <span>
                            {order.address_snapshot.full_name}, {order.address_snapshot.address_line1},{' '}
                            {order.address_snapshot.city} — {order.address_snapshot.pincode}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailOrder(order)}
                            className="px-3 py-1.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 font-bold inline-flex items-center gap-1.5 cursor-pointer text-[#18181B]"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View Details</span>
                          </button>

                          {order.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTrackingId((prev) => (prev === order.id ? null : order.id))
                              }
                              className={`px-3 py-1.5 rounded-xl border font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                                showTrackingPanel
                                  ? 'bg-[#18181B] text-[#F5C518] border-[#18181B]'
                                  : 'border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-700'
                              }`}
                            >
                              <Truck className="w-3.5 h-3.5" />
                              <span>{showTrackingPanel ? 'Hide Tracking' : 'Track Order'}</span>
                            </button>
                          )}

                          {order.gst_invoice && (
                            <button
                              type="button"
                              disabled={downloadingInvoiceId === order.id}
                              onClick={() => handleDownloadGstInvoice(order)}
                              className="px-3 py-1.5 rounded-xl border border-zinc-300 hover:bg-zinc-50 font-bold inline-flex items-center gap-1.5 cursor-pointer text-zinc-700"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{downloadingInvoiceId === order.id ? 'Downloading...' : 'GST Invoice'}</span>
                            </button>
                          )}

                          {/* Smart Cancel Order Button: ONLY shown when eligible pre-dispatch */}
                          {eligibility.eligible && (
                            <button
                              type="button"
                              onClick={() => openCancelModal(order)}
                              className="px-3.5 py-1.5 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Cancel Order</span>
                            </button>
                          )}

                          {/* Return / Replace Button (Delivered within policy window) */}
                          {canReturn && !activeOrderReq && (
                            <button
                              type="button"
                              onClick={() => openReturnModal(order)}
                              className="px-3.5 py-1.5 rounded-xl bg-zinc-900 hover:bg-black text-[#F5C518] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Return / Replace</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* TAB 2: CANCELLATIONS, RETURNS & REFUNDS VIEW */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {activeTab === 'returns' && (
        <div className="space-y-4">
          <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 text-xs text-amber-950 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-[#EA580C] shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">VexoKart Buyer Protection — Smart Cancellations &amp; Returns</p>
                <p className="text-amber-800 text-[11px] mt-0.5">
                  Pre-dispatch orders cancel cleanly with automatic Razorpay refund initiation when paid online. Delivered orders have a{' '}
                  <strong>{policy.return_window_days || 7}-day</strong> return/replacement window.
                </p>
              </div>
            </div>
          </div>

          {customerRequests.length === 0 ? (
            <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-3">
              <RotateCcw className="w-10 h-10 text-zinc-300 mx-auto" />
              <p className="text-sm font-semibold text-zinc-700">No cancellation or return records yet</p>
              <p className="text-xs text-zinc-500 max-w-sm mx-auto">
                Any cancellations, returns, or refund updates appear here with live status tracking.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('orders')}
                className="px-4 py-2 bg-[#18181B] text-[#F5C518] font-bold text-xs rounded-xl cursor-pointer"
              >
                Go to My Orders
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {customerRequests.map((req) => {
                const statusCfg = RETURN_STATUS_CONFIG[req.status] || RETURN_STATUS_CONFIG.requested;
                const order = req.orders;

                return (
                  <div
                    key={req.id}
                    className="bg-white rounded-2xl border border-zinc-200 p-5 shadow-sm space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-zinc-100">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-bold ${
                            req.type === 'cancellation'
                              ? 'bg-rose-100 text-rose-800'
                              : req.type === 'replacement'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {req.type.toUpperCase()}
                        </span>
                        <span className="font-mono text-xs font-bold text-zinc-900">{req.request_number}</span>
                        <span className="text-zinc-300">·</span>
                        <span className="text-xs text-zinc-600">
                          Order <strong className="text-zinc-900">{order?.order_number || 'N/A'}</strong>
                        </span>
                        <span className="text-zinc-300">·</span>
                        <span className="text-xs text-zinc-400">
                          {new Date(req.created_at).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                      </div>

                      <span
                        className={`px-2.5 py-1 text-xs font-bold rounded-lg border ${statusCfg.bg} ${statusCfg.text} ${statusCfg.border}`}
                      >
                        {statusCfg.label}
                      </span>
                    </div>

                    {req.type !== 'cancellation' && statusCfg.step > 0 && (
                      <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 pt-1">
                        {[
                          { step: 1, label: 'Submitted' },
                          { step: 2, label: 'Approved' },
                          { step: 3, label: 'Pickup Scheduled' },
                          { step: 4, label: 'Picked Up' },
                          { step: 5, label: 'Inspected' },
                          { step: 6, label: 'Completed' },
                        ].map((s) => {
                          const reached = statusCfg.step >= s.step;
                          return (
                            <div
                              key={s.step}
                              className={`p-2 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 ${
                                reached
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                  : 'bg-zinc-50 border-zinc-200 text-zinc-400'
                              }`}
                            >
                              <CheckCircle2
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  reached ? 'text-emerald-600' : 'text-zinc-300'
                                }`}
                              />
                              <span className="truncate">{s.label}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-1.5">
                        <p className="text-zinc-400 font-medium">Reason &amp; Notes</p>
                        <p className="font-bold text-zinc-900">{req.reason}</p>
                        {req.customer_notes && (
                          <p className="text-zinc-600 italic">&ldquo;{req.customer_notes}&rdquo;</p>
                        )}
                        {req.rejection_reason && (
                          <p className="text-red-700 font-bold bg-red-50 p-2 rounded-lg border border-red-200">
                            Rejection Reason: {req.rejection_reason}
                          </p>
                        )}
                        {req.shiprocket_error && req.status === 'failed' && (
                          <p className="text-rose-700 font-semibold bg-rose-50 p-2 rounded-lg border border-rose-200">
                            Courier Sync Alert: {req.shiprocket_error}
                          </p>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <p className="text-zinc-400 font-medium">Resolution &amp; Refund Status</p>
                        {req.type === 'cancellation' ? (
                          <div className="p-2.5 bg-zinc-50 rounded-xl border border-zinc-200 text-zinc-700 space-y-1">
                            <p>
                              Refund State:{' '}
                              <strong className="text-[#18181B] uppercase">
                                {(req.refund_status || 'not_applicable').replace(/_/g, ' ')}
                              </strong>
                            </p>
                            {req.shiprocket_cancel_status && (
                              <p>
                                Courier Sync:{' '}
                                <strong className="text-[#18181B]">
                                  {req.shiprocket_cancel_status.replace(/_/g, ' ')}
                                </strong>
                              </p>
                            )}
                          </div>
                        ) : req.pickup_tracking_number ? (
                          <div className="p-2.5 bg-purple-50 rounded-xl border border-purple-200 text-purple-900">
                            <p className="font-bold">Reverse Pickup Scheduled</p>
                            <p className="text-[11px] mt-0.5">
                              Courier: <strong>{req.pickup_courier_name}</strong> · AWB:{' '}
                              <strong className="font-mono">{req.pickup_tracking_number}</strong>
                            </p>
                          </div>
                        ) : req.status === 'requested' ? (
                          <p className="text-zinc-500">
                            Under review. Reverse pickup will be arranged once approved.
                          </p>
                        ) : null}

                        {req.approved_refund_amount && Number(req.approved_refund_amount) > 0 && (
                          <p className="text-teal-800 font-bold">
                            Refund Amount: ₹{Number(req.approved_refund_amount).toLocaleString('en-IN')}
                          </p>
                        )}
                      </div>
                    </div>

                    {req.timeline && req.timeline.length > 0 && (
                      <div className="p-3 bg-[#FAFAF8] rounded-xl border border-zinc-200 space-y-1.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                          Timeline
                        </p>
                        {req.timeline.map((step, idx) => (
                          <div key={idx} className="flex items-center justify-between text-[11px]">
                            <span className="font-medium text-zinc-800">
                              {step.label}{step.detail ? ` — ${step.detail}` : ''}
                            </span>
                            <span className="text-zinc-400 tabular-nums shrink-0">
                              {new Date(step.timestamp).toLocaleString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {['requested', 'pending_verification'].includes(req.status) && (
                      <div className="pt-2 border-t border-zinc-100 flex items-center justify-end">
                        <button
                          type="button"
                          disabled={cancellingRequestId === req.id}
                          onClick={() => handleCustomerCancelRequest(req.id)}
                          className="px-3 py-1.5 text-xs font-bold text-zinc-600 hover:text-red-700 hover:bg-zinc-100 rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{cancellingRequestId === req.id ? 'Withdrawing...' : 'Withdraw Request'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Customer Refunds Ledger */}
          {customerRefunds.length > 0 && (
            <div className="bg-white rounded-2xl border border-zinc-200 p-5 space-y-3">
              <h3 className="font-display text-base font-bold text-zinc-900">
                Refund History ({customerRefunds.length})
              </h3>
              <div className="divide-y divide-zinc-100">
                {customerRefunds.map((ref) => (
                  <div key={ref.id} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-bold text-zinc-900">
                        ₹{Number(ref.amount).toLocaleString('en-IN')} via{' '}
                        {ref.gateway === 'razorpay' ? 'Razorpay Gateway' : 'Bank Transfer / Manual'}
                      </p>
                      <p className="text-[11px] text-zinc-500 font-mono">
                        Ref #{ref.refund_number}
                        {ref.gateway_refund_id || ref.manual_reference_number
                          ? ` · UTR/ID: ${ref.gateway_refund_id || ref.manual_reference_number}`
                          : ''}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        ref.status === 'completed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : ref.status === 'failed'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {ref.status.toUpperCase()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SMART ORDER CANCELLATION MODAL ("Cancel Your Order?") */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {orderToCancel && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-[2px] z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-zinc-200 animate-in fade-in zoom-in-95 duration-200">
            {/* Dark/Yellow Brand Header */}
            <div className="bg-[#18181B] px-6 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#F5C518] text-[#18181B] flex items-center justify-center">
                  {cancelResultState.status === 'success' ? (
                    <CheckCircle2 className="w-5 h-5" />
                  ) : (
                    <HelpCircle className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="font-display text-base font-bold">
                    {cancelResultState.status === 'success'
                      ? 'Cancellation Confirmed'
                      : cancelResultState.status === 'error'
                      ? 'Cancellation Status'
                      : 'Cancel Your Order?'}
                  </h3>
                  <p className="text-[11px] text-zinc-400 font-mono">{orderToCancel.order_number}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOrderToCancel(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {cancelResultState.status === 'idle' && (
                <>
                  {/* Product Summary */}
                  <div className="flex items-center gap-3 p-3 bg-[#FAFAF8] rounded-xl border border-zinc-200">
                    <div className="w-12 h-12 rounded-lg bg-white border border-zinc-200 overflow-hidden shrink-0 flex items-center justify-center">
                      {orderToCancel.order_items?.[0]?.product_image_url ? (
                        <img
                          src={orderToCancel.order_items[0].product_image_url}
                          alt={orderToCancel.order_items[0].product_name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Package className="w-5 h-5 text-zinc-400" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-[#18181B] truncate">
                        {orderToCancel.order_items?.[0]?.product_name || 'Order Items'}
                        {(orderToCancel.order_items?.length || 0) > 1
                          ? ` + ${(orderToCancel.order_items?.length || 1) - 1} more item(s)`
                          : ''}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Total Amount:{' '}
                        <strong className="text-[#18181B]">
                          ₹{Number(orderToCancel.total_amount).toLocaleString('en-IN')}
                        </strong>{' '}
                        · {orderToCancel.payment_method === 'cod' ? 'Cash on Delivery' : 'Razorpay Prepaid'}
                      </p>
                    </div>
                  </div>

                  {/* Refund Preview Banner */}
                  {orderToCancel.payment_status === 'paid' ? (
                    <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-950 flex items-start gap-2.5">
                      <IndianRupee className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">Refund Preview: ₹{Number(orderToCancel.total_amount).toLocaleString('en-IN')}</p>
                        <p className="text-[11px] text-emerald-800 mt-0.5">
                          Your prepaid amount will be refunded automatically to your original payment method. Typical bank settlement takes 5–7 business days.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-950 flex items-start gap-2.5">
                      <CreditCard className="w-4 h-4 text-[#EA580C] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">No Refund Needed</p>
                        <p className="text-[11px] text-amber-900 mt-0.5">
                          This order has not been charged online. Confirming cancellation will cancel the order immediately with zero charges.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Selectable Cancellation Reasons (Exact 6 Options) */}
                  <div className="space-y-2">
                    <label className="block text-xs font-bold text-[#18181B]">
                      Select Cancellation Reason
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {CANCELLATION_REASONS.map((reason) => {
                        const selected = cancelReason === reason;
                        return (
                          <button
                            key={reason}
                            type="button"
                            onClick={() => setCancelReason(reason)}
                            className={`p-2.5 rounded-xl border text-left text-xs font-semibold flex items-center gap-2 cursor-pointer transition-all ${
                              selected
                                ? 'border-[#18181B] bg-[#F5C518]/20 text-[#18181B] shadow-xs'
                                : 'border-zinc-200 bg-white hover:bg-zinc-50 text-zinc-700'
                            }`}
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded-sm border flex items-center justify-center shrink-0 ${
                                selected ? 'bg-[#18181B] border-[#18181B]' : 'border-zinc-300 bg-white'
                              }`}
                            >
                              {selected && <span className="w-1.5 h-1.5 bg-[#F5C518] rounded-[1px]" />}
                            </span>
                            <span className="leading-tight">{reason}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Optional Comment */}
                  <div>
                    <label className="block text-xs font-bold text-zinc-700 mb-1">
                      Additional Comments (Optional)
                    </label>
                    <textarea
                      value={cancelNotes}
                      onChange={(e) => setCancelNotes(e.target.value)}
                      placeholder="Share any details so we can serve you better..."
                      rows={2}
                      className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#18181B]"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-zinc-100">
                    <button
                      type="button"
                      onClick={() => setOrderToCancel(null)}
                      className="px-4 py-2.5 text-xs font-bold text-zinc-700 bg-zinc-100 hover:bg-zinc-200 rounded-xl cursor-pointer"
                    >
                      Keep My Order
                    </button>
                    <button
                      type="button"
                      disabled={submittingCancel}
                      onClick={handleConfirmCancel}
                      className="px-5 py-2.5 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl cursor-pointer disabled:opacity-50"
                    >
                      {submittingCancel ? 'Cancelling Order...' : 'Confirm Cancellation'}
                    </button>
                  </div>
                </>
              )}

              {/* Success Confirmation State */}
              {cancelResultState.status === 'success' && (
                <div className="space-y-4 text-center py-2">
                  <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="font-display text-lg font-bold text-[#18181B]">
                      {cancelResultState.order?.status === 'cancelled'
                        ? 'Order Cancelled Successfully'
                        : 'Cancellation Request Received'}
                    </h4>
                    <p className="text-xs text-zinc-600">{cancelResultState.message}</p>
                  </div>

                  <div className="bg-[#FAFAF8] border border-zinc-200 rounded-xl p-3.5 text-left text-xs space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-zinc-500">Order ID:</span>
                      <strong className="font-mono text-[#18181B]">{orderToCancel.order_number}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-500">Reason:</span>
                      <strong className="text-[#18181B]">{cancelReason}</strong>
                    </div>
                    {cancelResultState.refundRecord && (
                      <div className="flex justify-between">
                        <span className="text-zinc-500">Refund Status:</span>
                        <strong className="text-amber-800 uppercase">
                          ₹{Number(cancelResultState.refundRecord.amount).toLocaleString('en-IN')} ·{' '}
                          {cancelResultState.refundRecord.status}
                        </strong>
                      </div>
                    )}
                    {typeof cancelResultState.stockRestoredQty === 'number' &&
                      cancelResultState.stockRestoredQty > 0 && (
                        <div className="flex justify-between">
                          <span className="text-zinc-500">Inventory Updated:</span>
                          <strong className="text-emerald-700">
                            {cancelResultState.stockRestoredQty} item(s) released
                          </strong>
                        </div>
                      )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setOrderToCancel(null)}
                    className="w-full py-2.5 bg-[#18181B] hover:bg-black text-[#F5C518] font-bold text-xs rounded-xl cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              )}

              {/* Friendly Error State */}
              {cancelResultState.status === 'error' && (
                <div className="space-y-4 text-center py-2">
                  <div className="w-14 h-14 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
                    <AlertCircle className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="font-display text-lg font-bold text-[#18181B]">
                      Cancellation Could Not Complete Automatically
                    </h4>
                    <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 leading-relaxed">
                      {cancelResultState.message}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOrderToCancel(null)}
                    className="w-full py-2.5 bg-[#18181B] text-white font-bold text-xs rounded-xl cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* ORDER DETAILS + TIMELINE DRAWER / MODAL */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {detailOrder && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-[2px] z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-zinc-200">
            <div className="sticky top-0 bg-[#18181B] text-white px-6 py-4 flex items-center justify-between z-10">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#F5C518]">
                  Order Summary &amp; Audit Timeline
                </p>
                <h3 className="font-mono text-base font-bold">{detailOrder.order_number}</h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailOrder(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              {/* Status & Totals */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#FAFAF8] p-4 rounded-xl border border-zinc-200">
                <div>
                  <p className="text-zinc-500">Order Status</p>
                  <p className="font-bold text-[#18181B] mt-0.5">
                    {formatMilestoneLabel(detailOrder.status)}
                  </p>
                </div>
                <div>
                  <p className="text-zinc-500">Payment</p>
                  <p className="font-bold text-[#18181B] mt-0.5">
                    {getPaymentStatusDisplay(detailOrder).label}
                  </p>
                </div>
                <div>
                  <p className="text-zinc-500">Order Total</p>
                  <p className="font-extrabold text-[#18181B] mt-0.5">
                    ₹{Number(detailOrder.total_amount).toLocaleString('en-IN')}
                  </p>
                </div>
                <div>
                  <p className="text-zinc-500">Placed On</p>
                  <p className="font-bold text-[#18181B] mt-0.5">
                    {new Date(detailOrder.created_at).toLocaleDateString('en-IN', {
                      dateStyle: 'medium',
                    })}
                  </p>
                </div>
              </div>

              {/* Delivery Address */}
              <div className="p-4 rounded-xl border border-zinc-200 space-y-1">
                <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>Delivery Address</span>
                </p>
                <p className="text-zinc-700 font-semibold">{detailOrder.address_snapshot.full_name}</p>
                <p className="text-zinc-600">
                  {detailOrder.address_snapshot.address_line1}
                  {detailOrder.address_snapshot.address_line2
                    ? `, ${detailOrder.address_snapshot.address_line2}`
                    : ''}
                  , {detailOrder.address_snapshot.city}, {detailOrder.address_snapshot.state} —{' '}
                  {detailOrder.address_snapshot.pincode}
                </p>
                <p className="text-zinc-500">Phone: {detailOrder.address_snapshot.phone}</p>
              </div>

              {/* Items */}
              <div className="border border-zinc-200 rounded-xl divide-y divide-zinc-100 overflow-hidden">
                <div className="px-4 py-2.5 bg-zinc-50 font-bold text-zinc-700">
                  Items ({detailOrder.order_items.length})
                </div>
                {detailOrder.order_items.map((it) => (
                  <div key={it.id} className="p-3.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-zinc-100 border border-zinc-200 overflow-hidden shrink-0 flex items-center justify-center">
                        {it.product_image_url ? (
                          <img src={it.product_image_url} alt={it.product_name} className="w-full h-full object-cover" />
                        ) : (
                          <Package className="w-4 h-4 text-zinc-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-[#18181B] truncate">{it.product_name}</p>
                        <p className="text-zinc-500">
                          Qty {it.quantity} × ₹{Number(it.unit_price).toLocaleString('en-IN')}
                        </p>
                      </div>
                    </div>
                    <p className="font-bold text-[#18181B] tabular-nums">
                      ₹{Number(it.total_price).toLocaleString('en-IN')}
                    </p>
                  </div>
                ))}
              </div>

              {/* Cancellation & Refund Audit Timeline */}
              {(() => {
                const detailCancelReq =
                  (detailOrder.return_requests ?? []).find((r) => r.type === 'cancellation') ||
                  customerRequests.find((r) => r.order_id === detailOrder.id && r.type === 'cancellation');
                const timelineList = detailCancelReq?.timeline ?? [];
                const auditList = detailOrder.cancellation_audit_logs ?? [];
                if (!detailCancelReq && auditList.length === 0) return null;
                return (
                  <div className="p-4 rounded-xl bg-rose-50/50 border border-rose-200 space-y-2.5">
                    <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#EA580C]" />
                      <span>Cancellation &amp; Refund Activity Timeline</span>
                    </p>
                    <div className="space-y-2">
                      {timelineList.map((entry, idx) => (
                        <div key={idx} className="flex items-start justify-between gap-3 bg-white p-2.5 rounded-lg border border-zinc-200">
                          <div>
                            <p className="font-bold text-[#18181B]">
                              {entry.label}{entry.detail ? ` — ${entry.detail}` : ''}
                            </p>
                            <p className="text-[10px] text-zinc-500 uppercase">{entry.status} · {entry.step}</p>
                          </div>
                          <span className="text-[10px] text-zinc-400 shrink-0">
                            {new Date(entry.timestamp).toLocaleString('en-IN', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })}
                          </span>
                        </div>
                      ))}
                      {timelineList.length === 0 &&
                        auditList.map((log) => (
                          <div key={log.id} className="flex items-start justify-between gap-3 bg-white p-2.5 rounded-lg border border-zinc-200">
                            <div>
                              <p className="font-bold text-[#18181B]">{log.message}</p>
                              <p className="text-[10px] text-zinc-500 uppercase">{log.actor_role} · {log.event_type}</p>
                            </div>
                            <span className="text-[10px] text-zinc-400 shrink-0">
                              {new Date(log.created_at).toLocaleString('en-IN', {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                );
              })()}

              <div className="flex justify-end gap-2 pt-2">
                {detailOrder.gst_invoice && (
                  <button
                    type="button"
                    onClick={() => handleDownloadGstInvoice(detailOrder)}
                    className="px-4 py-2 rounded-xl border border-zinc-300 font-bold text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download GST Invoice</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailOrder(null)}
                  className="px-5 py-2 rounded-xl bg-[#18181B] text-[#F5C518] font-bold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* RETURN / REPLACE MODAL */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {orderToReturn && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl my-8">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold text-zinc-900">
                  Request Return or Replacement
                </h3>
                <p className="text-xs text-zinc-500 font-mono">
                  Order #{orderToReturn.order_number}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOrderToReturn(null)}
                className="text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1.5">
                Resolution Preference
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setReturnType('return')}
                  className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                    returnType === 'return'
                      ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                      : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                  }`}
                >
                  <p className="font-bold text-xs">Return for Refund</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">
                    Return the item and receive money back to original payment source.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setReturnType('replacement')}
                  className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                    returnType === 'replacement'
                      ? 'border-emerald-600 bg-emerald-50/70 text-emerald-900'
                      : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                  }`}
                >
                  <p className="font-bold text-xs">Replace with Same Item</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5">
                    Exchange for a brand-new identical item at zero extra cost.
                  </p>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-zinc-700">
                Select Item(s) to {returnType === 'replacement' ? 'Replace' : 'Return'}
              </label>
              <div className="border border-zinc-200 rounded-xl divide-y divide-zinc-100 max-h-48 overflow-y-auto">
                {orderToReturn.order_items.map((it) => {
                  const state = selectedItems[it.id] || { quantity: it.quantity, selected: false };
                  return (
                    <div key={it.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <label className="flex items-center gap-2 cursor-pointer min-w-0">
                        <input
                          type="checkbox"
                          checked={state.selected}
                          onChange={(e) =>
                            setSelectedItems({
                              ...selectedItems,
                              [it.id]: { ...state, selected: e.target.checked },
                            })
                          }
                          className="w-4 h-4 rounded text-[#EA580C] focus:ring-[#EA580C]"
                        />
                        <div className="min-w-0 truncate">
                          <p className="font-semibold text-zinc-900 truncate">{it.product_name}</p>
                          <p className="text-[11px] text-zinc-400">
                            Purchased: {it.quantity} · ₹{Number(it.unit_price).toLocaleString('en-IN')}
                          </p>
                        </div>
                      </label>

                      {state.selected && it.quantity > 1 && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[11px] text-zinc-500 font-medium">Qty:</span>
                          <select
                            value={state.quantity}
                            onChange={(e) =>
                              setSelectedItems({
                                ...selectedItems,
                                [it.id]: { ...state, quantity: Number(e.target.value) },
                              })
                            }
                            className="text-xs p-1 rounded border border-zinc-300 bg-white"
                          >
                            {Array.from({ length: it.quantity }, (_, i) => i + 1).map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Reason for Return
              </label>
              <select
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 bg-white focus:outline-none focus:border-[#EA580C]"
              >
                {RETURN_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Description / Details
              </label>
              <textarea
                value={returnNotes}
                onChange={(e) => setReturnNotes(e.target.value)}
                placeholder="Explain the defect, mismatch, or issue..."
                rows={2}
                className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Product Image / Proof URL (Optional)
              </label>
              <input
                type="url"
                value={returnImageUrl}
                onChange={(e) => setReturnImageUrl(e.target.value)}
                placeholder="https://images.unsplash.com/photo-..."
                className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOrderToReturn(null)}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingReturn}
                onClick={handleConfirmReturn}
                className="px-5 py-2 text-xs font-bold bg-[#EA580C] hover:bg-[#C2410C] text-white rounded-xl disabled:opacity-50 cursor-pointer"
              >
                {submittingReturn
                  ? 'Submitting Request...'
                  : `Submit ${returnType === 'replacement' ? 'Replacement' : 'Return'} Request`}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
