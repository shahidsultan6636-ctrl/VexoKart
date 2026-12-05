import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  CreditCard,
  Eye,
  IndianRupee,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CancellationAuditLogRecord,
  OrderRecord,
  ReturnRequestRecord,
} from '../types/vexokart';

interface AdminCancellationsPayload {
  stats: {
    totalRequests: number;
    pendingChecks: number;
    failedAttempts: number;
    cancelledOrdersCount: number;
    approvedOrCompleted: number;
    rejectedCount: number;
  };
  requests: ReturnRequestRecord[];
  cancelledOrders: OrderRecord[];
  pendingChecks: ReturnRequestRecord[];
  failedAttempts: ReturnRequestRecord[];
  auditLogs?: CancellationAuditLogRecord[];
}

interface AdminCancellationsPanelProps {
  accessToken: string;
  onOrdersUpdated?: () => Promise<void> | void;
  onCountsChange?: (counts: { pendingChecks: number; failedAttempts: number }) => void;
}

type CancelSubTab = 'requests' | 'cancelled_orders' | 'pending_checks' | 'failed_attempts';

const REQUEST_STATUS_STYLE: Record<string, { label: string; cls: string }> = {
  requested: { label: 'Pending Check', cls: 'bg-amber-100 text-amber-900 border-amber-200' },
  pending_verification: { label: 'Pending Verification', cls: 'bg-orange-100 text-orange-900 border-orange-200' },
  approved: { label: 'Approved', cls: 'bg-blue-100 text-blue-800 border-blue-200' },
  completed: { label: 'Cancelled & Resolved', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  rejected: { label: 'Rejected', cls: 'bg-red-100 text-red-800 border-red-200' },
  failed: { label: 'Failed Attempt', cls: 'bg-rose-100 text-rose-800 border-rose-300' },
  cancelled: { label: 'Withdrawn', cls: 'bg-zinc-100 text-zinc-600 border-zinc-200' },
};

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

export const AdminCancellationsPanel: React.FC<AdminCancellationsPanelProps> = ({
  accessToken,
  onOrdersUpdated,
  onCountsChange,
}) => {
  const [subTab, setSubTab] = useState<CancelSubTab>('requests');
  const [payload, setPayload] = useState<AdminCancellationsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modals
  const [detailTarget, setDetailTarget] = useState<{
    request?: ReturnRequestRecord | null;
    order?: OrderRecord | null;
    focusRefund?: boolean;
  } | null>(null);
  const [rejectModalReq, setRejectModalReq] = useState<ReturnRequestRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectNotes, setRejectNotes] = useState('');

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch('/api/admin/cancellations', {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to load cancellation management data.');
        }
        setPayload(data);
        if (onCountsChange && data.stats) {
          onCountsChange({
            pendingChecks: Number(data.stats.pendingChecks || 0),
            failedAttempts: Number(data.stats.failedAttempts || 0),
          });
        }
      } catch (err: any) {
        if (!silent) {
          setFeedback({ type: 'err', text: err?.message || 'Unable to load cancellations.' });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [accessToken, onCountsChange]
  );

  useEffect(() => {
    loadData(false);
    const id = window.setInterval(() => loadData(true), 20000);
    return () => window.clearInterval(id);
  }, [loadData]);

  const handleApproveRequest = async (req: ReturnRequestRecord) => {
    setBusyId(req.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/cancellations/${req.id}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          adminNotes: 'Approved from Admin Cancellation Management console',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Approval failed.');
      }
      setFeedback({
        type: 'ok',
        text: data.message || `Cancellation ${req.request_number} approved and processed.`,
      });
      await loadData(false);
      if (onOrdersUpdated) await onOrdersUpdated();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Unable to approve cancellation.' });
      await loadData(true);
    } finally {
      setBusyId(null);
    }
  };

  const handleRetryShiprocket = async (req: ReturnRequestRecord) => {
    setBusyId(req.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/cancellations/${req.id}/retry-shiprocket`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Shiprocket cancellation retry failed.');
      }
      setFeedback({
        type: 'ok',
        text: data.message || `Shiprocket cancellation retry succeeded for ${req.request_number}.`,
      });
      await loadData(false);
      if (onOrdersUpdated) await onOrdersUpdated();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Retry failed.' });
      await loadData(true);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectModalReq) return;
    if (rejectReason.trim().length < 4) {
      setFeedback({ type: 'err', text: 'Please enter a clear rejection reason (at least 4 characters).' });
      return;
    }
    setBusyId(rejectModalReq.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/cancellations/${rejectModalReq.id}/reject`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          rejectionReason: rejectReason.trim(),
          adminNotes: rejectNotes.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not reject request.');
      }
      setFeedback({
        type: 'ok',
        text: data.message || `Cancellation ${rejectModalReq.request_number} rejected.`,
      });
      setRejectModalReq(null);
      setRejectReason('');
      setRejectNotes('');
      await loadData(false);
      if (onOrdersUpdated) await onOrdersUpdated();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Rejection failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const q = searchQuery.trim().toLowerCase();

  const filteredRequests = useMemo(() => {
    const list =
      subTab === 'pending_checks'
        ? payload?.pendingChecks ?? []
        : subTab === 'failed_attempts'
        ? payload?.failedAttempts ?? []
        : payload?.requests ?? [];

    if (!q) return list;
    return list.filter((r) => {
      const ordNum = (r.orders?.order_number || '').toLowerCase();
      const reqNum = (r.request_number || '').toLowerCase();
      const custName = (r.profiles?.full_name || r.orders?.address_snapshot?.full_name || '').toLowerCase();
      const awb = (
        r.orders?.shipments?.find((s) => s.awb_code)?.awb_code || ''
      ).toLowerCase();
      const itemsText = (r.orders?.order_items ?? [])
        .map((i) => i.product_name.toLowerCase())
        .join(' ');
      return (
        ordNum.includes(q) ||
        reqNum.includes(q) ||
        custName.includes(q) ||
        awb.includes(q) ||
        itemsText.includes(q) ||
        (r.reason || '').toLowerCase().includes(q)
      );
    });
  }, [payload, subTab, q]);

  const filteredCancelledOrders = useMemo(() => {
    const list = payload?.cancelledOrders ?? [];
    if (!q) return list;
    return list.filter((o) => {
      const ordNum = (o.order_number || '').toLowerCase();
      const custName = (o.address_snapshot?.full_name || '').toLowerCase();
      const reason = (o.cancellation_reason || '').toLowerCase();
      const itemsText = (o.order_items ?? []).map((i) => i.product_name.toLowerCase()).join(' ');
      return ordNum.includes(q) || custName.includes(q) || reason.includes(q) || itemsText.includes(q);
    });
  }, [payload, q]);

  const stats = payload?.stats || {
    totalRequests: 0,
    pendingChecks: 0,
    failedAttempts: 0,
    cancelledOrdersCount: 0,
    approvedOrCompleted: 0,
    rejectedCount: 0,
  };

  const renderRequestCard = (req: ReturnRequestRecord) => {
    const order = req.orders;
    const shipment =
      order?.shipments?.find((s) => s.status !== 'cancelled') ?? order?.shipments?.[0];
    const badge = REQUEST_STATUS_STYLE[req.status] || REQUEST_STATUS_STYLE.requested;
    const customerName =
      req.profiles?.full_name || order?.address_snapshot?.full_name || 'Customer';
    const customerPhone =
      req.profiles?.phone || order?.address_snapshot?.phone || '';
    const isBusy = busyId === req.id;
    const isActionablePending = ['requested', 'pending_verification'].includes(req.status);
    const isFailed = req.status === 'failed';
    const orderItems = order?.order_items ?? [];
    const refundState =
      req.refund_status ||
      (order?.payment_status === 'refunded'
        ? 'completed'
        : order?.refund_records?.[0]?.status === 'processing' ||
          order?.payments?.[0]?.refund_status === 'refund_processing'
        ? 'processing'
        : order?.payment_method === 'cod' && order?.payment_status !== 'paid'
        ? 'not_applicable'
        : 'none');

    return (
      <article
        key={req.id}
        className={`bg-white rounded-2xl border p-4 sm:p-5 space-y-3 shadow-xs ${
          isFailed
            ? 'border-rose-300 bg-rose-50/20'
            : isActionablePending
            ? 'border-amber-300'
            : 'border-zinc-200'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-extrabold text-[#18181B]">
                {order?.order_number || req.order_id}
              </span>
              <span className="font-mono text-[11px] text-zinc-500">({req.request_number})</span>
              <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${badge.cls}`}>
                {badge.label}
              </span>
              {order?.status && (
                <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-800 text-[11px] font-bold uppercase">
                  Order: {order.status.replace(/_/g, ' ')}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-800 text-[11px] font-bold uppercase">
                {order?.payment_method === 'cod' ? 'COD' : 'Razorpay'} ·{' '}
                {(order?.payment_status || 'pending').replace(/_/g, ' ')}
              </span>
            </div>

            <p className="text-xs text-zinc-700 font-semibold">
              Customer: {customerName}
              {customerPhone ? ` · ${customerPhone}` : ''}
              {req.profiles?.email ? ` · ${req.profiles.email}` : ''}
            </p>
            <p className="text-[11px] text-zinc-500">
              Requested: <strong>{formatDateTime(req.created_at)}</strong>
              {shipment && (
                <>
                  {' · '}Shipment:{' '}
                  <strong className="text-[#EA580C]">
                    {shipment.status.replace(/_/g, ' ')}
                  </strong>
                  {shipment.awb_code ? ` (AWB: ${shipment.awb_code})` : ''}
                </>
              )}
            </p>
          </div>

          <div className="text-right tabular-nums">
            <p className="font-mono text-base font-extrabold text-[#18181B]">
              ₹{Number(order?.total_amount || 0).toLocaleString('en-IN')}
            </p>
            <p className="text-[11px] font-bold text-zinc-600 uppercase">
              Refund: {refundState.replace(/_/g, ' ')}
            </p>
          </div>
        </div>

        {/* Product Details & Reason */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-zinc-100 text-xs">
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
              Product Details
            </p>
            {orderItems.length === 0 ? (
              <p className="text-zinc-500">Order items synced</p>
            ) : (
              orderItems.map((it) => (
                <div key={it.id} className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-zinc-100 border border-zinc-200 overflow-hidden shrink-0 flex items-center justify-center">
                    {it.product_image_url ? (
                      <img src={it.product_image_url} alt={it.product_name} className="w-full h-full object-cover" />
                    ) : (
                      <Package className="w-4 h-4 text-zinc-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-[#18181B] truncate">{it.product_name}</p>
                    <p className="text-[11px] text-zinc-500">
                      Qty: {it.quantity} · ₹{Number(it.total_price).toLocaleString('en-IN')}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="space-y-1.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
              Cancellation Reason &amp; Courier Sync
            </p>
            <p className="font-bold text-[#18181B]">{req.reason}</p>
            {req.customer_notes && (
              <p className="text-zinc-600 italic">&ldquo;{req.customer_notes}&rdquo;</p>
            )}
            {req.shiprocket_cancel_status && (
              <p className="text-[11px] text-zinc-600">
                Shiprocket Sync: <strong className="uppercase">{req.shiprocket_cancel_status.replace(/_/g, ' ')}</strong>
              </p>
            )}
            {req.shiprocket_error && (
              <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-800 font-semibold flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>Shiprocket Error: {req.shiprocket_error}</span>
              </div>
            )}
          </div>
        </div>

        {/* Admin Actions */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-zinc-100">
          <button
            type="button"
            onClick={() => setDetailTarget({ request: req, order: order || null, focusRefund: false })}
            className="min-h-[38px] px-3 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer text-[#18181B]"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>View Details</span>
          </button>

          <button
            type="button"
            onClick={() => setDetailTarget({ request: req, order: order || null, focusRefund: true })}
            className="min-h-[38px] px-3 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer text-zinc-700"
          >
            <IndianRupee className="w-3.5 h-3.5 text-[#EA580C]" />
            <span>View Refund Status</span>
          </button>

          {isActionablePending && (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleApproveRequest(req)}
                className="min-h-[38px] px-3.5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                <span>Approve Cancellation</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setRejectModalReq(req);
                  setRejectReason('');
                  setRejectNotes('');
                }}
                className="min-h-[38px] px-3.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Reject Cancellation</span>
              </button>
            </>
          )}

          {isFailed && (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleRetryShiprocket(req)}
                className="min-h-[38px] px-3.5 rounded-xl bg-[#18181B] hover:bg-black text-[#F5C518] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                <span>Retry Shiprocket Cancellation</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setRejectModalReq(req);
                  setRejectReason('Unable to cancel because courier dispatch check rejected cancellation.');
                  setRejectNotes('');
                }}
                className="min-h-[38px] px-3.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Reject Cancellation</span>
              </button>
            </>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header & KPI Strip */}
      <div className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#EA580C]">
              Phase 11 · Smart Order Cancellation Console
            </p>
            <h2 className="font-display text-xl font-bold text-[#18181B]">
              Cancellation Requests, Shiprocket Sync &amp; Refunds
            </h2>
          </div>

          <button
            type="button"
            onClick={() => loadData(false)}
            disabled={loading}
            className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Console</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
          <div className="p-3 rounded-xl bg-[#FAFAF8] border border-zinc-200">
            <p className="text-zinc-500">Cancellation Requests</p>
            <p className="text-xl font-extrabold text-[#18181B] mt-0.5">{stats.totalRequests}</p>
          </div>
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
            <p className="text-amber-800 font-medium">Pending Checks</p>
            <p className="text-xl font-extrabold text-amber-950 mt-0.5">{stats.pendingChecks}</p>
          </div>
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
            <p className="text-rose-800 font-medium">Failed Attempts</p>
            <p className="text-xl font-extrabold text-rose-950 mt-0.5">{stats.failedAttempts}</p>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <p className="text-emerald-800 font-medium">Cancelled Orders</p>
            <p className="text-xl font-extrabold text-emerald-950 mt-0.5">{stats.cancelledOrdersCount}</p>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-start justify-between gap-3 p-3.5 rounded-2xl border text-xs sm:text-sm ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-start gap-2">
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-bold text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 4 Sub-tabs + Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 p-1 bg-zinc-200/70 rounded-xl overflow-x-auto">
          {(
            [
              { id: 'requests', label: 'Cancellation Requests', count: stats.totalRequests },
              { id: 'cancelled_orders', label: 'Cancelled Orders', count: stats.cancelledOrdersCount },
              { id: 'pending_checks', label: 'Pending Cancellation Checks', count: stats.pendingChecks },
              { id: 'failed_attempts', label: 'Failed Cancellation Attempts', count: stats.failedAttempts },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer tabular-nums transition-colors ${
                subTab === t.id
                  ? 'bg-white text-[#18181B] shadow-xs'
                  : 'text-zinc-600 hover:text-[#18181B]'
              }`}
            >
              <span>{t.label}</span>
              <span
                className={`font-mono text-[11px] ${
                  t.id === 'failed_attempts' && t.count > 0
                    ? 'text-rose-600 font-extrabold'
                    : 'text-[#EA580C]'
                }`}
              >
                ({t.count})
              </span>
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search order #, customer, AWB..."
            className="w-full min-h-[40px] pl-8 pr-3 text-xs rounded-xl border border-zinc-300 bg-white focus:outline-none focus:border-[#18181B]"
          />
        </div>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 text-xs text-zinc-500 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#EA580C]" />
          <span>Loading cancellation management console...</span>
        </div>
      ) : subTab === 'cancelled_orders' ? (
        filteredCancelledOrders.length === 0 ? (
          <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center text-xs text-zinc-500">
            No cancelled orders found matching your filter.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredCancelledOrders.map((order) => {
              const shipment =
                order.shipments?.find((s) => s.awb_code) ?? order.shipments?.[0];
              const cancelReq =
                (order.return_requests ?? []).find((r) => r.type === 'cancellation') || null;
              return (
                <article
                  key={order.id}
                  className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-extrabold text-[#18181B]">
                          {order.order_number}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-200 text-[11px] font-bold">
                          CANCELLED
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-800 text-[11px] font-bold uppercase">
                          {order.payment_method.toUpperCase()} · {order.payment_status.replace(/_/g, ' ')}
                        </span>
                        {order.stock_restored && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                            Stock Restored
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-zinc-700">
                        Customer: {order.address_snapshot?.full_name} · {order.address_snapshot?.phone}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Reason: <strong className="text-zinc-800">{order.cancellation_reason || cancelReq?.reason || 'Cancelled'}</strong>
                        {order.cancelled_at ? ` · Cancelled at ${formatDateTime(order.cancelled_at)}` : ''}
                      </p>
                      {shipment?.awb_code && (
                        <p className="text-[11px] font-mono text-zinc-600">
                          Shipment AWB: {shipment.awb_code} ({shipment.status})
                        </p>
                      )}
                    </div>

                    <div className="text-right tabular-nums">
                      <p className="font-mono text-base font-extrabold text-[#18181B]">
                        ₹{Number(order.total_amount).toLocaleString('en-IN')}
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          setDetailTarget({
                            request: cancelReq,
                            order,
                            focusRefund: false,
                          })
                        }
                        className="mt-1 px-3 py-1.5 rounded-xl border border-zinc-300 hover:bg-zinc-50 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View Details</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : filteredRequests.length === 0 ? (
        <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-2">
          <ShieldCheck className="w-8 h-8 text-emerald-500 mx-auto" />
          <p className="text-sm font-bold text-[#18181B]">No items in this cancellation queue</p>
          <p className="text-xs text-zinc-500">
            All pre-dispatch checks, Shiprocket syncs, and refund statuses are up to date.
          </p>
        </div>
      ) : (
        <div className="space-y-3">{filteredRequests.map(renderRequestCard)}</div>
      )}

      {/* Details + Audit Timeline + Refund Modal */}
      {detailTarget && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-[2px] z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-zinc-200">
            <div className="sticky top-0 bg-[#18181B] text-white px-6 py-4 flex items-center justify-between z-10">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#F5C518]">
                  {detailTarget.focusRefund ? 'Refund & Settlement Status' : 'Cancellation & Audit Details'}
                </p>
                <h3 className="font-mono text-base font-bold">
                  {detailTarget.order?.order_number || detailTarget.request?.request_number || 'Details'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailTarget(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              {detailTarget.order && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-[#FAFAF8] border border-zinc-200">
                  <div>
                    <p className="text-zinc-500">Order Status</p>
                    <p className="font-bold text-[#18181B] uppercase mt-0.5">
                      {detailTarget.order.status.replace(/_/g, ' ')}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">Payment</p>
                    <p className="font-bold text-[#18181B] uppercase mt-0.5">
                      {detailTarget.order.payment_method} · {detailTarget.order.payment_status.replace(/_/g, ' ')}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">Amount</p>
                    <p className="font-extrabold text-[#18181B] mt-0.5">
                      ₹{Number(detailTarget.order.total_amount).toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">Stock Restored</p>
                    <p className="font-bold text-emerald-700 mt-0.5">
                      {detailTarget.order.stock_restored ? 'Yes (Once)' : 'No / Not Required'}
                    </p>
                  </div>
                </div>
              )}

              {/* Refund Ledger Details */}
              <div
                className={`p-4 rounded-xl border space-y-1.5 ${
                  detailTarget.focusRefund ? 'bg-amber-50/70 border-amber-300' : 'bg-zinc-50 border-zinc-200'
                }`}
              >
                <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>Refund Ledger &amp; Payment Verification</span>
                </p>
                <p>
                  Refund Status:{' '}
                  <strong className="uppercase">
                    {(
                      detailTarget.request?.refund_status ||
                      (detailTarget.order?.payment_method === 'cod' &&
                      detailTarget.order?.payment_status !== 'paid'
                        ? 'not_applicable'
                        : detailTarget.order?.payment_status || 'none')
                    ).replace(/_/g, ' ')}
                  </strong>
                </p>
                {detailTarget.order?.refund_records && detailTarget.order.refund_records.length > 0 ? (
                  <div className="space-y-1 pt-1">
                    {detailTarget.order.refund_records.map((ref) => (
                      <div key={ref.id} className="p-2 bg-white rounded-lg border border-zinc-200 flex justify-between">
                        <span className="font-mono">
                          {ref.refund_number} · {ref.gateway_refund_id || 'Gateway Pending'}
                        </span>
                        <span className="font-bold uppercase">
                          ₹{Number(ref.amount).toLocaleString('en-IN')} ({ref.status})
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-zinc-600">
                    {detailTarget.order?.payment_method === 'cod' &&
                    detailTarget.order?.payment_status !== 'paid'
                      ? 'Unpaid COD order: no refund record required.'
                      : 'No refund record created yet.'}
                  </p>
                )}
              </div>

              {/* Timeline */}
              {(detailTarget.request?.timeline?.length || 0) > 0 && (
                <div className="space-y-2">
                  <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>Cancellation Timeline</span>
                  </p>
                  <div className="space-y-1.5">
                    {detailTarget.request?.timeline?.map((step, i) => (
                      <div key={i} className="p-2.5 rounded-lg border border-zinc-200 flex items-center justify-between gap-3">
                        <div>
                          <p className="font-semibold text-[#18181B]">
                            {step.label}{step.detail ? ` — ${step.detail}` : ''}
                          </p>
                          <p className="text-[10px] text-zinc-500 uppercase">
                            {step.status} · {step.step}
                          </p>
                        </div>
                        <span className="text-[10px] text-zinc-400 shrink-0">
                          {formatDateTime(step.timestamp)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Audit Logs */}
              {(detailTarget.order?.cancellation_audit_logs?.length || 0) > 0 && (
                <div className="space-y-2">
                  <p className="font-bold text-[#18181B] flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>Security &amp; Action Audit Logs</span>
                  </p>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {detailTarget.order?.cancellation_audit_logs?.map((log) => (
                      <div key={log.id} className="p-2.5 rounded-lg bg-[#FAFAF8] border border-zinc-200 flex items-center justify-between gap-2">
                        <div>
                          <p className="font-mono font-bold text-[#18181B]">
                            {log.event_type} ({log.actor_role})
                          </p>
                          <p className="text-[11px] text-zinc-600">{log.message}</p>
                        </div>
                        <span className="text-[10px] text-zinc-400 shrink-0">
                          {formatDateTime(log.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setDetailTarget(null)}
                  className="px-5 py-2 rounded-xl bg-[#18181B] text-[#F5C518] font-bold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reject Cancellation Modal */}
      {rejectModalReq && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-zinc-200">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-[#18181B]">
                  Reject Cancellation Request
                </h3>
                <p className="text-xs text-zinc-500 font-mono">{rejectModalReq.request_number}</p>
              </div>
              <button
                type="button"
                onClick={() => setRejectModalReq(null)}
                className="text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-zinc-700 mb-1">
                  Mandatory Rejection Reason (Shown to Customer)
                </label>
                <textarea
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="e.g., Shipment was already handed over to courier partner prior to verification."
                  rows={3}
                  className="w-full p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#18181B]"
                />
              </div>

              <div>
                <label className="block font-bold text-zinc-700 mb-1">
                  Internal Admin Notes (Optional)
                </label>
                <input
                  type="text"
                  value={rejectNotes}
                  onChange={(e) => setRejectNotes(e.target.value)}
                  placeholder="Internal verification reference..."
                  className="w-full p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#18181B]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectModalReq(null)}
                className="px-4 py-2 rounded-xl border border-zinc-300 text-xs font-bold text-zinc-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === rejectModalReq.id}
                onClick={handleConfirmReject}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {busyId === rejectModalReq.id ? 'Rejecting...' : 'Confirm Rejection'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
