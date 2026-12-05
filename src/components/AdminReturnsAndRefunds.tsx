import React, { useEffect, useState } from 'react';
import {
  RotateCcw,
  CheckCircle2,
  XCircle,
  Truck,
  PackageCheck,
  IndianRupee,
  AlertCircle,
  Calendar,
  Search,
  Filter,
  RefreshCw,
  FileText,
  Sliders,
  ArrowRight,
  ShieldAlert,
  Clock,
  Layers,
  Check,
  Undo2,
  PlusCircle,
} from 'lucide-react';
import type {
  ReturnPolicyConfig,
  ReturnRequestRecord,
  ReturnRequestStatus,
  ReturnRequestType,
  RefundRecord,
} from '../types/vexokart';

interface AdminReturnsAndRefundsProps {
  accessToken: string;
  onUpdated?: () => void;
}

type SubTab = 'requests' | 'refunds' | 'policy';

const STATUS_BADGES: Record<ReturnRequestStatus, { label: string; bg: string; text: string; border: string }> = {
  requested: { label: 'Pending Approval', bg: 'bg-amber-50', text: 'text-amber-800', border: 'border-amber-200' },
  pending_verification: { label: 'Pending Verification', bg: 'bg-orange-50', text: 'text-orange-800', border: 'border-orange-200' },
  approved: { label: 'Approved', bg: 'bg-blue-50', text: 'text-blue-800', border: 'border-blue-200' },
  rejected: { label: 'Rejected', bg: 'bg-red-50', text: 'text-red-800', border: 'border-red-200' },
  failed: { label: 'Cancellation Failed', bg: 'bg-rose-50', text: 'text-rose-800', border: 'border-rose-200' },
  pickup_scheduled: { label: 'Pickup Scheduled', bg: 'bg-purple-50', text: 'text-purple-800', border: 'border-purple-200' },
  picked_up: { label: 'Picked Up', bg: 'bg-indigo-50', text: 'text-indigo-800', border: 'border-indigo-200' },
  received: { label: 'Received & Inspected', bg: 'bg-teal-50', text: 'text-teal-800', border: 'border-teal-200' },
  completed: { label: 'Completed', bg: 'bg-emerald-50', text: 'text-emerald-800', border: 'border-emerald-200' },
  cancelled: { label: 'Cancelled by User', bg: 'bg-zinc-100', text: 'text-zinc-600', border: 'border-zinc-200' },
};

const TYPE_BADGES: Record<ReturnRequestType, { label: string; color: string }> = {
  cancellation: { label: 'Cancellation', color: 'bg-rose-100 text-rose-800' },
  return: { label: 'Return', color: 'bg-blue-100 text-blue-800' },
  replacement: { label: 'Replacement', color: 'bg-emerald-100 text-emerald-800' },
};

export const AdminReturnsAndRefunds: React.FC<AdminReturnsAndRefundsProps> = ({
  accessToken,
  onUpdated,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('requests');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Data
  const [requests, setRequests] = useState<ReturnRequestRecord[]>([]);
  const [stats, setStats] = useState({
    total: 0,
    pending: 0,
    activeReturns: 0,
    replacements: 0,
    cancellations: 0,
    totalRefunded: 0,
  });
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [policy, setPolicy] = useState<ReturnPolicyConfig>({
    return_window_days: 7,
    cancellation_window_hours: 24,
    replacement_enabled: true,
    return_eligible_categories: [],
  });

  // Action Modals State
  const [selectedRequest, setSelectedRequest] = useState<ReturnRequestRecord | null>(null);
  const [actionType, setActionType] = useState<
    'approve' | 'reject' | 'pickup' | 'picked_up' | 'receive' | 'replacement' | 'refund' | 'details' | null
  >(null);

  // Form Inputs for Actions
  const [adminNotes, setAdminNotes] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [courierName, setCourierName] = useState('Shiprocket In-House');
  const [pickupDate, setPickupDate] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [restockChecked, setRestockChecked] = useState(true);
  const [processingAction, setProcessingAction] = useState(false);

  // Refund Modal Inputs
  const [refundGateway, setRefundGateway] = useState<'razorpay' | 'manual'>('manual');
  const [refundAmount, setRefundAmount] = useState<string>('');
  const [refundManualMethod, setRefundManualMethod] = useState<'upi' | 'bank_transfer' | 'cash' | 'cheque'>('bank_transfer');
  const [refundReference, setRefundReference] = useState('');
  const [refundReason, setRefundReason] = useState('Return / Cancellation Refund');

  // Policy Settings Inputs
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyForm, setPolicyForm] = useState<ReturnPolicyConfig>({
    return_window_days: 7,
    cancellation_window_hours: 24,
    replacement_enabled: true,
    return_eligible_categories: [],
  });

  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  const loadRequests = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await fetch(`/api/admin/returns?${params.toString()}`, {
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load return requests.');
      }
      setRequests(data.requests || []);
      if (data.stats) {
        setStats(data.stats);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load return requests.');
    } finally {
      setLoading(false);
    }
  };

  const loadRefunds = async () => {
    try {
      const res = await fetch('/api/admin/returns/refunds', { headers: authHeaders });
      const data = await res.json();
      if (res.ok) {
        setRefunds(data.refunds || []);
      }
    } catch {
      // safe fallback
    }
  };

  const loadPolicy = async () => {
    try {
      const res = await fetch('/api/admin/returns/policy', { headers: authHeaders });
      const data = await res.json();
      if (res.ok && data.policy) {
        setPolicy(data.policy);
        setPolicyForm(data.policy);
      }
    } catch {
      // safe fallback
    }
  };

  useEffect(() => {
    loadRequests();
    loadRefunds();
    loadPolicy();
  }, [statusFilter, typeFilter]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadRequests();
  };

  const resetActionModal = () => {
    setActionType(null);
    setSelectedRequest(null);
    setAdminNotes('');
    setRejectionReason('');
    setCourierName('Shiprocket In-House');
    setPickupDate('');
    setTrackingNumber('');
    setRestockChecked(true);
    setRefundAmount('');
    setRefundReference('');
    setRefundReason('Return / Cancellation Refund');
  };

  // Open action modal
  const openAction = (
    req: ReturnRequestRecord,
    type: 'approve' | 'reject' | 'pickup' | 'picked_up' | 'receive' | 'replacement' | 'refund' | 'details'
  ) => {
    setSelectedRequest(req);
    setActionType(type);
    setAdminNotes(req.admin_notes || '');
    setRejectionReason(req.rejection_reason || '');

    if (type === 'refund') {
      const maxEligible = Number(req.approved_refund_amount || req.requested_refund_amount || req.orders?.total_amount || 0);
      setRefundAmount(maxEligible > 0 ? String(maxEligible) : '');
      const isPrepaid = req.orders?.payment_method === 'razorpay';
      setRefundGateway(isPrepaid ? 'razorpay' : 'manual');
      setRefundReason(
        req.type === 'cancellation'
          ? `Order #${req.orders?.order_number || ''} cancellation refund`
          : `Return #${req.request_number} refund for ${req.orders?.order_number || ''}`
      );
    }
  };

  // Handle status update
  const handleUpdateStatus = async (
    targetStatus: ReturnRequestStatus,
    extraPayload: Record<string, any> = {}
  ) => {
    if (!selectedRequest) return;
    setProcessingAction(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/returns/${selectedRequest.id}/status`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          status: targetStatus,
          adminNotes,
          rejectionReason: targetStatus === 'rejected' ? rejectionReason : undefined,
          ...extraPayload,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update request status.');
      }
      setSuccessMsg(data.message || `Request updated to ${targetStatus}`);
      resetActionModal();
      await loadRequests();
      await loadRefunds();
      onUpdated?.();
    } catch (err: any) {
      setError(err.message || 'Operation failed.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Handle create replacement order
  const handleCreateReplacement = async () => {
    if (!selectedRequest) return;
    setProcessingAction(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/returns/${selectedRequest.id}/create-replacement`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ adminNotes }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to create replacement order.');
      }
      setSuccessMsg(`Replacement order ${data.order?.order_number || ''} created successfully!`);
      resetActionModal();
      await loadRequests();
      onUpdated?.();
    } catch (err: any) {
      setError(err.message || 'Failed to create replacement order.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Handle process refund
  const handleProcessRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRequest) return;
    const amountNum = Number(refundAmount);
    if (!amountNum || amountNum <= 0) {
      setError('Please enter a valid refund amount.');
      return;
    }
    if (refundGateway === 'manual' && !refundReference.trim()) {
      setError('Reference / UTR number is required for manual / COD refunds.');
      return;
    }

    setProcessingAction(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/returns/refunds/process', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          returnRequestId: selectedRequest.id,
          orderId: selectedRequest.order_id,
          amount: amountNum,
          gateway: refundGateway,
          manualPaymentMethod: refundGateway === 'manual' ? refundManualMethod : undefined,
          manualReferenceNumber: refundGateway === 'manual' ? refundReference.trim() : undefined,
          reason: refundReason.trim(),
          notes: adminNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to process refund.');
      }
      setSuccessMsg(
        refundGateway === 'razorpay'
          ? `Razorpay Refund of ₹${amountNum.toLocaleString('en-IN')} initiated successfully! (Gateway ID: ${data.refund?.gateway_refund_id || 'N/A'})`
          : `Manual COD Refund of ₹${amountNum.toLocaleString('en-IN')} recorded with UTR ${refundReference}!`
      );
      resetActionModal();
      await loadRequests();
      await loadRefunds();
      onUpdated?.();
    } catch (err: any) {
      setError(err.message || 'Refund processing failed.');
    } finally {
      setProcessingAction(false);
    }
  };

  // Save policy
  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/returns/policy', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(policyForm),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save return policy.');
      }
      setPolicy(data.policy);
      setSuccessMsg('Return & cancellation policy updated successfully.');
    } catch (err: any) {
      setError(err.message || 'Failed to save return policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner & Alert Messages */}
      {error && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-600 hover:text-red-800 font-bold text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-800">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-600 hover:text-emerald-800 font-bold text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Metric Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 tabular-nums">
        <div className="bg-white rounded-2xl border border-zinc-200 p-4">
          <p className="text-xs text-zinc-500">Total Requests</p>
          <p className="font-display text-2xl font-extrabold text-[#18181B] mt-1">{stats.total}</p>
        </div>
        <div className="bg-amber-50/60 rounded-2xl border border-amber-200/80 p-4">
          <p className="text-xs text-amber-700 font-semibold">Pending Approvals</p>
          <p className="font-display text-2xl font-extrabold text-amber-900 mt-1">{stats.pending}</p>
        </div>
        <div className="bg-blue-50/60 rounded-2xl border border-blue-200/80 p-4">
          <p className="text-xs text-blue-700 font-semibold">Active Returns</p>
          <p className="font-display text-2xl font-extrabold text-blue-900 mt-1">{stats.activeReturns}</p>
        </div>
        <div className="bg-emerald-50/60 rounded-2xl border border-emerald-200/80 p-4">
          <p className="text-xs text-emerald-700 font-semibold">Replacements</p>
          <p className="font-display text-2xl font-extrabold text-emerald-900 mt-1">{stats.replacements}</p>
        </div>
        <div className="bg-rose-50/60 rounded-2xl border border-rose-200/80 p-4">
          <p className="text-xs text-rose-700 font-semibold">Cancellations</p>
          <p className="font-display text-2xl font-extrabold text-rose-900 mt-1">{stats.cancellations}</p>
        </div>
        <div className="bg-zinc-900 text-white rounded-2xl border border-zinc-800 p-4">
          <p className="text-xs text-zinc-400">Total Refunded</p>
          <p className="font-display text-2xl font-extrabold text-emerald-400 mt-1">
            ₹{stats.totalRefunded.toLocaleString('en-IN')}
          </p>
        </div>
      </div>

      {/* Sub Tabs: Requests | Refunds History | Policy */}
      <div className="flex items-center justify-between gap-3 border-b border-zinc-200 pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('requests')}
            className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors ${
              subTab === 'requests'
                ? 'bg-[#18181B] text-white shadow-sm'
                : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <RotateCcw className="w-4 h-4 text-[#F5C518]" />
            <span>Returns &amp; Cancellations</span>
            {stats.pending > 0 && (
              <span className="ml-1 px-1.5 py-0.5 text-[10px] font-extrabold bg-amber-500 text-white rounded-md">
                {stats.pending}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('refunds')}
            className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors ${
              subTab === 'refunds'
                ? 'bg-[#18181B] text-white shadow-sm'
                : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <IndianRupee className="w-4 h-4 text-emerald-400" />
            <span>Refunds Ledger ({refunds.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('policy')}
            className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors ${
              subTab === 'policy'
                ? 'bg-[#18181B] text-white shadow-sm'
                : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <Sliders className="w-4 h-4 text-[#EA580C]" />
            <span>Return Policy Config</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            loadRequests();
            loadRefunds();
          }}
          className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 1: REQUESTS LIST WITH FILTERS & ACTIONS */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'requests' && (
        <div className="space-y-4">
          {/* Filters Bar */}
          <div className="bg-white p-4 rounded-2xl border border-zinc-200 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
            <form onSubmit={handleSearchSubmit} className="flex-1 flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  placeholder="Search Request #, Order #, Customer..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 bg-zinc-900 hover:bg-black text-white text-xs font-bold rounded-xl"
              >
                Search
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs text-zinc-500 font-medium">
                <Filter className="w-3.5 h-3.5" />
                <span>Status:</span>
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-xl border border-zinc-300 bg-white font-medium focus:outline-none focus:border-[#EA580C]"
              >
                <option value="all">All Statuses</option>
                <option value="requested">Pending Approval</option>
                <option value="approved">Approved</option>
                <option value="pickup_scheduled">Pickup Scheduled</option>
                <option value="picked_up">Picked Up</option>
                <option value="received">Received & Inspected</option>
                <option value="completed">Completed</option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>

              <div className="flex items-center gap-1.5 text-xs text-zinc-500 font-medium ml-2">
                <span>Type:</span>
              </div>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-xl border border-zinc-300 bg-white font-medium focus:outline-none focus:border-[#EA580C]"
              >
                <option value="all">All Types</option>
                <option value="return">Return</option>
                <option value="replacement">Replacement</option>
                <option value="cancellation">Cancellation</option>
              </select>
            </div>
          </div>

          {/* Requests List */}
          {loading ? (
            <div className="p-12 text-center text-sm text-zinc-500 bg-white rounded-2xl border border-zinc-200">
              Loading requests...
            </div>
          ) : requests.length === 0 ? (
            <div className="p-12 text-center bg-white rounded-2xl border border-zinc-200">
              <PackageCheck className="w-10 h-10 text-zinc-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-zinc-700">No requests match your current filters</p>
              <p className="text-xs text-zinc-400 mt-1">Check back when customers submit return, replacement, or cancellation requests.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {requests.map((req) => {
                const statusBadge = STATUS_BADGES[req.status] || STATUS_BADGES.requested;
                const typeBadge = TYPE_BADGES[req.type] || TYPE_BADGES.return;
                const order = req.orders;
                const customer = req.profiles;
                const totalReqAmount = Number(req.requested_refund_amount || order?.total_amount || 0);

                return (
                  <div
                    key={req.id}
                    className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 shadow-sm space-y-4"
                  >
                    {/* Header Row */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-zinc-100">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`px-2 py-0.5 text-xs font-bold rounded-md ${typeBadge.color}`}>
                          {typeBadge.label}
                        </span>
                        <span className="font-mono text-xs font-bold text-zinc-900">
                          {req.request_number}
                        </span>
                        <span className="text-zinc-300">·</span>
                        <span className="text-xs text-zinc-600">
                          Order <strong className="text-zinc-900">{order?.order_number || 'N/A'}</strong>
                        </span>
                        <span className="text-zinc-300">·</span>
                        <span className="text-xs text-zinc-400">
                          {new Date(req.created_at).toLocaleString('en-IN', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2.5 py-1 text-xs font-bold rounded-lg border ${statusBadge.bg} ${statusBadge.text} ${statusBadge.border}`}
                        >
                          {statusBadge.label}
                        </span>
                      </div>
                    </div>

                    {/* Middle Info Grid */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                      {/* Customer & Reason */}
                      <div className="space-y-1.5">
                        <p className="text-zinc-400 font-medium">Customer Details</p>
                        <p className="font-semibold text-zinc-900">{customer?.full_name || 'Customer'}</p>
                        <p className="text-zinc-500">{customer?.email || 'No email'}</p>
                        {customer?.phone && <p className="text-zinc-500">{customer?.phone}</p>}
                      </div>

                      {/* Request Reason & Notes */}
                      <div className="space-y-1.5">
                        <p className="text-zinc-400 font-medium">Reason &amp; Customer Note</p>
                        <p className="font-bold text-zinc-900">{req.reason}</p>
                        {req.customer_notes && (
                          <p className="text-zinc-600 italic">"{req.customer_notes}"</p>
                        )}
                        {req.images && req.images.length > 0 && (
                          <div className="flex items-center gap-1.5 pt-1">
                            <span className="text-zinc-400 text-[11px] font-medium">Proof images:</span>
                            {req.images.map((imgUrl, idx) => (
                              <a
                                key={idx}
                                href={imgUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="w-6 h-6 rounded border border-zinc-200 overflow-hidden inline-block"
                              >
                                <img src={imgUrl} alt="proof" className="w-full h-full object-cover" />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Financials / Logistics */}
                      <div className="space-y-1.5">
                        <p className="text-zinc-400 font-medium">Financial &amp; Resolution</p>
                        <p className="text-zinc-700">
                          Order Total:{' '}
                          <strong className="text-zinc-900">
                            ₹{Number(order?.total_amount || 0).toLocaleString('en-IN')}
                          </strong>{' '}
                          ({order?.payment_method?.toUpperCase() || 'COD'})
                        </p>
                        <p className="text-zinc-700">
                          Requested Refund:{' '}
                          <strong className="text-emerald-700">
                            ₹{totalReqAmount.toLocaleString('en-IN')}
                          </strong>
                        </p>
                        {req.replacement_order_id && (
                          <p className="text-emerald-800 font-bold">
                            Replacement Order Created: {req.replacement_order_id}
                          </p>
                        )}
                        {req.pickup_tracking_number && (
                          <p className="text-purple-700 font-semibold">
                            Pickup AWB: {req.pickup_tracking_number} ({req.pickup_courier_name})
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Return Items Breakdown */}
                    {req.return_items && req.return_items.length > 0 && (
                      <div className="bg-zinc-50 rounded-xl p-3 space-y-2 border border-zinc-100">
                        <p className="text-[11px] font-bold text-zinc-500 uppercase tracking-wider">
                          Items in Request ({req.return_items.length})
                        </p>
                        <div className="divide-y divide-zinc-200/60">
                          {req.return_items.map((item) => (
                            <div key={item.id} className="py-1.5 flex items-center justify-between text-xs">
                              <div>
                                <span className="font-semibold text-zinc-900">{item.product_name}</span>
                                {item.variant_title && (
                                  <span className="text-zinc-500 ml-1.5">({item.variant_title})</span>
                                )}
                              </div>
                              <div className="flex items-center gap-4 text-zinc-600">
                                <span>Qty: <strong>{item.quantity}</strong></span>
                                <span>₹{Number(item.total_price).toLocaleString('en-IN')}</span>
                                {item.restocked && (
                                  <span className="text-[10px] font-bold text-teal-700 bg-teal-100 px-1.5 py-0.5 rounded">
                                    Restocked
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Admin Action Toolbar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100">
                      <div className="text-xs text-zinc-500">
                        {req.admin_notes && (
                          <span>
                            Internal Note: <em className="text-zinc-700">{req.admin_notes}</em>
                          </span>
                        )}
                        {req.rejection_reason && (
                          <span className="text-red-700 font-semibold">
                            Rejection Note: {req.rejection_reason}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {/* 1. APPROVE / REJECT (Only when status === 'requested') */}
                        {req.status === 'requested' && (
                          <>
                            <button
                              type="button"
                              onClick={() => openAction(req, 'approve')}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Approve Request</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openAction(req, 'reject')}
                              className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Reject</span>
                            </button>
                          </>
                        )}

                        {/* 2. SCHEDULE PICKUP (For approved returns/replacements) */}
                        {req.status === 'approved' && req.type !== 'cancellation' && (
                          <button
                            type="button"
                            onClick={() => openAction(req, 'pickup')}
                            className="px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                          >
                            <Truck className="w-3.5 h-3.5" />
                            <span>Schedule Pickup</span>
                          </button>
                        )}

                        {/* 3. MARK PICKED UP */}
                        {req.status === 'pickup_scheduled' && (
                          <button
                            type="button"
                            onClick={() => handleUpdateStatus('picked_up')}
                            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                          >
                            <PackageCheck className="w-3.5 h-3.5" />
                            <span>Mark Picked Up</span>
                          </button>
                        )}

                        {/* 4. MARK RECEIVED & INSPECT */}
                        {(req.status === 'picked_up' || req.status === 'pickup_scheduled') && (
                          <button
                            type="button"
                            onClick={() => openAction(req, 'receive')}
                            className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Receive &amp; Inspect</span>
                          </button>
                        )}

                        {/* 5. CREATE REPLACEMENT ORDER (If replacement type and received or approved) */}
                        {req.type === 'replacement' &&
                          !req.replacement_order_id &&
                          ['approved', 'picked_up', 'received'].includes(req.status) && (
                            <button
                              type="button"
                              onClick={() => openAction(req, 'replacement')}
                              className="px-3 py-1.5 bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                            >
                              <PlusCircle className="w-3.5 h-3.5" />
                              <span>Dispatch Replacement Order</span>
                            </button>
                          )}

                        {/* 6. PROCESS REFUND (For cancellations or returns) */}
                        {(req.type === 'cancellation' || req.type === 'return') &&
                          ['approved', 'received', 'completed'].includes(req.status) && (
                            <button
                              type="button"
                              onClick={() => openAction(req, 'refund')}
                              className="px-3 py-1.5 bg-zinc-900 hover:bg-black text-[#F5C518] text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                            >
                              <IndianRupee className="w-3.5 h-3.5" />
                              <span>Process / Record Refund</span>
                            </button>
                          )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 2: REFUNDS LEDGER */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'refunds' && (
        <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm">
          <div className="p-4 border-b border-zinc-200 flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-bold text-zinc-900">
                Verified Refunds Ledger ({refunds.length})
              </h3>
              <p className="text-xs text-zinc-500">
                Audit trail of all online Razorpay gateway refunds and verified manual COD payouts.
              </p>
            </div>
          </div>

          {refunds.length === 0 ? (
            <div className="p-12 text-center text-sm text-zinc-500">
              No refunds have been processed yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-zinc-50 text-zinc-500 uppercase tracking-wider font-semibold border-b border-zinc-200">
                  <tr>
                    <th className="px-4 py-3">Refund #</th>
                    <th className="px-4 py-3">Order #</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Gateway / Method</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Gateway / UTR Reference</th>
                    <th className="px-4 py-3">Processed At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 font-medium">
                  {refunds.map((ref) => (
                    <tr key={ref.id} className="hover:bg-zinc-50/70">
                      <td className="px-4 py-3 font-mono font-bold text-zinc-900">{ref.refund_number}</td>
                      <td className="px-4 py-3 font-semibold text-zinc-700">
                        {ref.orders?.order_number || 'N/A'}
                      </td>
                      <td className="px-4 py-3 font-bold text-emerald-700">
                        ₹{Number(ref.amount).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            ref.gateway === 'razorpay'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-zinc-100 text-zinc-800'
                          }`}
                        >
                          {ref.gateway === 'razorpay'
                            ? 'Razorpay Online'
                            : `Manual (${ref.manual_payment_method?.toUpperCase() || 'COD'})`}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            ref.status === 'completed'
                              ? 'bg-emerald-100 text-emerald-800'
                              : ref.status === 'failed'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {ref.status.toUpperCase()}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-600">
                        {ref.gateway_refund_id || ref.manual_reference_number || 'N/A'}
                      </td>
                      <td className="px-4 py-3 text-zinc-500">
                        {ref.processed_at
                          ? new Date(ref.processed_at).toLocaleString('en-IN', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })
                          : 'Pending'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 3: POLICY SETTINGS */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {subTab === 'policy' && (
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 max-w-2xl shadow-sm">
          <h3 className="font-display text-lg font-bold text-zinc-900 mb-1">
            Store Return &amp; Cancellation Policy Settings
          </h3>
          <p className="text-xs text-zinc-500 mb-6">
            Configure windows and eligibility for customer self-service returns, cancellations, and replacements.
          </p>

          <form onSubmit={handleSavePolicy} className="space-y-5 text-xs sm:text-sm">
            <div>
              <label className="block font-bold text-zinc-700 mb-1">
                Return Window (Days after Delivery)
              </label>
              <input
                type="number"
                min="0"
                max="90"
                value={policyForm.return_window_days}
                onChange={(e) =>
                  setPolicyForm({ ...policyForm, return_window_days: Number(e.target.value) })
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
              <p className="text-xs text-zinc-400 mt-1">
                Default: 7 days. Delivered orders older than this cannot be returned by customers.
              </p>
            </div>

            <div>
              <label className="block font-bold text-zinc-700 mb-1">
                Cancellation Window (Hours after Placing Order)
              </label>
              <input
                type="number"
                min="0"
                max="720"
                value={policyForm.cancellation_window_hours}
                onChange={(e) =>
                  setPolicyForm({ ...policyForm, cancellation_window_hours: Number(e.target.value) })
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
              <p className="text-xs text-zinc-400 mt-1">
                Default: 24 hours. Orders dispatched (shipped/in-transit) are strictly non-cancellable regardless of hours.
              </p>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <input
                type="checkbox"
                id="replacementsEnabled"
                checked={policyForm.replacement_enabled}
                onChange={(e) =>
                  setPolicyForm({ ...policyForm, replacement_enabled: e.target.checked })
                }
                className="w-4 h-4 rounded text-[#EA580C] focus:ring-[#EA580C]"
              />
              <label htmlFor="replacementsEnabled" className="font-bold text-zinc-800 cursor-pointer">
                Allow Customers to Request Replacements (Exchange for same item)
              </label>
            </div>

            <div className="pt-4 border-t border-zinc-200">
              <button
                type="submit"
                disabled={savingPolicy}
                className="px-5 py-2.5 bg-[#EA580C] hover:bg-[#C2410C] text-white font-bold rounded-xl inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {savingPolicy ? 'Saving...' : 'Save Return Policy'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* INTERACTIVE ACTION MODALS */}
      {/* ────────────────────────────────────────────────────────────────────────── */}

      {/* 1. APPROVE MODAL */}
      {actionType === 'approve' && selectedRequest && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Approve {selectedRequest.type.toUpperCase()} Request
            </h3>
            <p className="text-xs text-zinc-600">
              Confirm approval for request <strong className="font-mono">{selectedRequest.request_number}</strong> on order{' '}
              <strong>{selectedRequest.orders?.order_number}</strong>.
            </p>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Internal Admin Notes (Optional)
              </label>
              <textarea
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                placeholder="Reason or instructions for warehouse / customer..."
                rows={3}
                className="w-full text-xs p-3 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetActionModal}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingAction}
                onClick={() => handleUpdateStatus('approved')}
                className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl disabled:opacity-50"
              >
                {processingAction ? 'Approving...' : 'Confirm Approval'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. REJECT MODAL */}
      {actionType === 'reject' && selectedRequest && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Reject {selectedRequest.type.toUpperCase()} Request
            </h3>
            <p className="text-xs text-zinc-600">
              Please provide the official rejection reason which will be shown to the customer.
            </p>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Rejection Reason (Required)
              </label>
              <input
                type="text"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g. Return window expired, physical damage not covered, item altered"
                className="w-full text-xs p-3 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Internal Admin Notes
              </label>
              <textarea
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                placeholder="Internal audit notes..."
                rows={2}
                className="w-full text-xs p-3 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetActionModal}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingAction || !rejectionReason.trim()}
                onClick={() => handleUpdateStatus('rejected')}
                className="px-4 py-2 text-xs font-bold bg-red-600 hover:bg-red-700 text-white rounded-xl disabled:opacity-50"
              >
                {processingAction ? 'Rejecting...' : 'Confirm Rejection'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. SCHEDULE PICKUP MODAL */}
      {actionType === 'pickup' && selectedRequest && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Schedule Return Reverse Pickup
            </h3>
            <p className="text-xs text-zinc-600">
              Assign reverse pickup logistics for customer{' '}
              <strong>{selectedRequest.profiles?.full_name || 'Customer'}</strong>.
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-zinc-700 mb-1">
                  Courier / Logistics Partner
                </label>
                <input
                  type="text"
                  value={courierName}
                  onChange={(e) => setCourierName(e.target.value)}
                  placeholder="e.g. Shiprocket In-House, Delhivery Reverse, Blue Dart"
                  className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-zinc-700 mb-1">
                  Scheduled Pickup Date
                </label>
                <input
                  type="date"
                  value={pickupDate}
                  onChange={(e) => setPickupDate(e.target.value)}
                  className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-zinc-700 mb-1">
                  Reverse AWB / Tracking Number
                </label>
                <input
                  type="text"
                  value={trackingNumber}
                  onChange={(e) => setTrackingNumber(e.target.value)}
                  placeholder="e.g. SR-REV-10928374"
                  className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-zinc-700 mb-1">
                  Notes / Instructions
                </label>
                <textarea
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  placeholder="Pickup instructions..."
                  rows={2}
                  className="w-full text-xs p-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetActionModal}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingAction}
                onClick={() =>
                  handleUpdateStatus('pickup_scheduled', {
                    pickupCourierName: courierName.trim(),
                    pickupDate: pickupDate || undefined,
                    pickupTrackingNumber: trackingNumber.trim(),
                  })
                }
                className="px-4 py-2 text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white rounded-xl disabled:opacity-50"
              >
                {processingAction ? 'Scheduling...' : 'Save Pickup Schedule'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. RECEIVE & INSPECT MODAL */}
      {actionType === 'receive' && selectedRequest && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Receive &amp; Inspect Returned Goods
            </h3>
            <p className="text-xs text-zinc-600">
              Confirm package arrived at warehouse and inspection has been completed.
            </p>

            <div className="p-3 bg-zinc-50 border border-zinc-200 rounded-xl space-y-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restockChecked}
                  onChange={(e) => setRestockChecked(e.target.checked)}
                  className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500"
                />
                <span className="text-xs font-bold text-zinc-800">
                  Restock returned items to warehouse inventory
                </span>
              </label>
              <p className="text-[11px] text-zinc-500 pl-6">
                If checked, product inventory counts will be incremented automatically and an audit log will be created. Uncheck if items are damaged or unsellable.
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Inspection Notes
              </label>
              <textarea
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                placeholder="Product condition, packaging status..."
                rows={2}
                className="w-full text-xs p-3 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetActionModal}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingAction}
                onClick={() =>
                  handleUpdateStatus('received', {
                    restockInventory: restockChecked,
                  })
                }
                className="px-4 py-2 text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white rounded-xl disabled:opacity-50"
              >
                {processingAction ? 'Processing...' : 'Confirm Received & Inspected'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. CREATE REPLACEMENT MODAL */}
      {actionType === 'replacement' && selectedRequest && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Create Replacement Order
            </h3>
            <p className="text-xs text-zinc-600">
              This will generate an official zero-cost replacement order (e.g. <span className="font-mono font-bold text-zinc-900">REP-...</span>) with the same items and delivery address, deduct stock for replacement items, and complete this return request.
            </p>

            <div>
              <label className="block text-xs font-bold text-zinc-700 mb-1">
                Admin Notes for Replacement Order
              </label>
              <textarea
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                placeholder="e.g. Fast-track dispatch, verified defect replacement"
                rows={2}
                className="w-full text-xs p-3 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetActionModal}
                className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingAction}
                onClick={handleCreateReplacement}
                className="px-4 py-2 text-xs font-bold bg-[#EA580C] hover:bg-[#C2410C] text-white rounded-xl disabled:opacity-50"
              >
                {processingAction ? 'Creating...' : 'Confirm Replacement Order'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. PROCESS REFUND MODAL */}
      {actionType === 'refund' && selectedRequest && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Process &amp; Issue Refund
            </h3>
            <p className="text-xs text-zinc-600">
              Issue refund for Order <strong className="font-mono">{selectedRequest.orders?.order_number}</strong> (Request{' '}
              <strong className="font-mono">{selectedRequest.request_number}</strong>).
            </p>

            <form onSubmit={handleProcessRefund} className="space-y-4 text-xs sm:text-sm">
              {/* Payment Method / Gateway selector */}
              <div>
                <label className="block font-bold text-zinc-700 mb-1.5">
                  Refund Method / Gateway
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRefundGateway('razorpay')}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                      refundGateway === 'razorpay'
                        ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                        : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                    }`}
                  >
                    <p className="font-bold text-xs">Razorpay Online Gateway</p>
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Server calls Razorpay API directly; returns official gateway refund ID.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRefundGateway('manual')}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                      refundGateway === 'manual'
                        ? 'border-emerald-600 bg-emerald-50/70 text-emerald-900'
                        : 'border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                    }`}
                  >
                    <p className="font-bold text-xs">Manual / COD Payout</p>
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Record verified bank transfer, UPI, or cash refund with transaction UTR.
                    </p>
                  </button>
                </div>
              </div>

              {/* Amount */}
              <div>
                <label className="block font-bold text-zinc-700 mb-1">
                  Refund Amount (₹ INR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:border-[#EA580C] font-bold"
                />
                <p className="text-xs text-zinc-400 mt-1">
                  Order Total: ₹{Number(selectedRequest.orders?.total_amount || 0).toLocaleString('en-IN')}. Prevents refunds exceeding total paid balance.
                </p>
              </div>

              {/* Manual Fields if manual / COD */}
              {refundGateway === 'manual' && (
                <div className="grid grid-cols-2 gap-3 p-3 bg-zinc-50 rounded-xl border border-zinc-200">
                  <div>
                    <label className="block text-xs font-bold text-zinc-700 mb-1">
                      Payment Mode
                    </label>
                    <select
                      value={refundManualMethod}
                      onChange={(e: any) => setRefundManualMethod(e.target.value)}
                      className="w-full text-xs p-2 rounded-lg border border-zinc-300 bg-white"
                    >
                      <option value="bank_transfer">Bank Transfer (NEFT/IMPS)</option>
                      <option value="upi">UPI</option>
                      <option value="cash">Cash on Hand</option>
                      <option value="cheque">Cheque</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-zinc-700 mb-1">
                      Bank UTR / Transaction Ref #
                    </label>
                    <input
                      type="text"
                      value={refundReference}
                      onChange={(e) => setRefundReference(e.target.value)}
                      placeholder="e.g. UTR10928374928"
                      className="w-full text-xs p-2 rounded-lg border border-zinc-300"
                    />
                  </div>
                </div>
              )}

              {/* Reason */}
              <div>
                <label className="block font-bold text-zinc-700 mb-1">
                  Refund Reason / Reference
                </label>
                <input
                  type="text"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-zinc-300 text-xs"
                />
              </div>

              {/* Notes */}
              <div>
                <label className="block font-bold text-zinc-700 mb-1">
                  Internal Notes
                </label>
                <textarea
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  placeholder="Audit notes..."
                  rows={2}
                  className="w-full px-3 py-2 rounded-xl border border-zinc-300 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={resetActionModal}
                  className="px-4 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={processingAction}
                  className="px-5 py-2 text-xs font-bold bg-zinc-900 hover:bg-black text-[#F5C518] rounded-xl disabled:opacity-50"
                >
                  {processingAction ? 'Processing Refund...' : 'Confirm & Issue Refund'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
