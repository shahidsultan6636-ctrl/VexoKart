import React, { useCallback, useEffect, useState } from 'react';
import {
  FileSpreadsheet,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  Settings,
  RefreshCw,
  Upload,
  X,
  Ban,
  Search,
  PlusCircle,
} from 'lucide-react';
import type {
  GstInvoiceRecord,
  GstSellerConfig,
} from '../types/vexokart';

interface GstStateOption {
  code: string;
  name: string;
}

interface PendingGstOrder {
  order_id: string;
  order_number: string;
  order_status: string;
  payment_method: string;
  payment_status: string;
  total_amount: number;
  customer_name: string;
  created_at: string;
  invoice_status: string;
  reason: string;
}

interface AdminGstInvoicesProps {
  accessToken: string;
  onUpdated?: () => void;
}

export const AdminGstInvoices: React.FC<AdminGstInvoicesProps> = ({
  accessToken,
  onUpdated,
}) => {
  const [loading, setLoading] = useState(true);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [config, setConfig] = useState<GstSellerConfig | null>(null);
  const [states, setStates] = useState<GstStateOption[]>([]);
  const [summary, setSummary] = useState({
    totalInvoices: 0,
    prepaidInvoices: 0,
    codInvoices: 0,
    pendingInvoices: 0,
    cancelledInvoices: 0,
  });
  const [invoices, setInvoices] = useState<GstInvoiceRecord[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingGstOrder[]>([]);

  // Filters
  const [methodFilter, setMethodFilter] = useState<'all' | 'razorpay' | 'cod'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'issued' | 'credit_note_issued' | 'cancelled'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Seller GST Configuration Drawer
  const [showConfigForm, setShowConfigForm] = useState(false);
  const [legalName, setLegalName] = useState('');
  const [gstin, setGstin] = useState('');
  const [addrLine1, setAddrLine1] = useState('');
  const [addrLine2, setAddrLine2] = useState('');
  const [city, setCity] = useState('');
  const [pincode, setPincode] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [invoicePrefix, setInvoicePrefix] = useState('VK');
  const [fySeparator, setFySeparator] = useState<'/' | '-'>('/');
  const [logoUrl, setLogoUrl] = useState('');
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // Actions / Modals
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<GstInvoiceRecord | null>(null);
  const [cancellingInvoice, setCancellingInvoice] = useState<GstInvoiceRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [issueCreditNote, setIssueCreditNote] = useState(true);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const syncFormFromConfig = (cfg: GstSellerConfig) => {
    setLegalName(cfg.legal_business_name || '');
    setGstin(cfg.gstin || '');
    setAddrLine1(cfg.registered_address?.address_line1 || '');
    setAddrLine2(cfg.registered_address?.address_line2 || '');
    setCity(cfg.registered_address?.city || '');
    setPincode(cfg.registered_address?.pincode || '');
    setStateCode(cfg.seller_state_code || '');
    setInvoicePrefix(cfg.invoice_prefix || 'VK');
    setFySeparator(cfg.invoice_fy_separator === '-' ? '-' : '/');
    setLogoUrl(cfg.logo_url || '');
  };

  const loadGstDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (methodFilter !== 'all') qs.set('paymentMethod', methodFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());

      const res = await fetch(`/api/admin/gst/invoices?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Failed to load GST invoices.' });
      } else {
        setSchemaMissing(Boolean(data.schemaMissing));
        if (data.config) {
          setConfig(data.config);
          syncFormFromConfig(data.config);
        }
        if (Array.isArray(data.states)) setStates(data.states);
        if (data.summary) setSummary(data.summary);
        if (Array.isArray(data.invoices)) setInvoices(data.invoices);
        if (Array.isArray(data.pendingOrders)) setPendingOrders(data.pendingOrders);
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error loading GST & Invoice Management.' });
    } finally {
      setLoading(false);
    }
  }, [accessToken, methodFilter, statusFilter, searchQuery]);

  useEffect(() => {
    loadGstDashboard();
  }, [loadGstDashboard]);

  const handleUploadLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setFeedback({ type: 'err', text: 'Logo must be PNG, JPEG, or WebP.' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setFeedback({ type: 'err', text: 'Logo file size must be under 2 MB.' });
      return;
    }
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Read failed'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/admin/upload-image', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type,
          base64Data,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        setFeedback({ type: 'err', text: data.error || 'Unable to upload logo.' });
      } else {
        setLogoUrl(data.url);
        setFeedback({ type: 'ok', text: 'Logo uploaded. Click Save GST Settings to apply to invoices.' });
      }
    } catch {
      setFeedback({ type: 'err', text: 'Failed to upload invoice logo.' });
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setFeedback(null);
    try {
      const matchedState = states.find((s) => s.code === stateCode);
      const res = await fetch('/api/admin/gst/config', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          legalBusinessName: legalName,
          gstin,
          registeredAddress: {
            address_line1: addrLine1,
            address_line2: addrLine2,
            city,
            pincode,
          },
          sellerStateCode: stateCode,
          sellerState: matchedState?.name || '',
          invoicePrefix,
          invoiceFySeparator: fySeparator,
          logoUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Could not save GST configuration.' });
      } else {
        setConfig(data.config);
        setShowConfigForm(false);
        setFeedback({ type: 'ok', text: 'GST business profile & invoice numbering saved.' });
        await loadGstDashboard();
        if (onUpdated) onUpdated();
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error saving GST configuration.' });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleGenerateInvoice = async (orderId: string) => {
    setBusyId(orderId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/gst/invoices/${orderId}/generate`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Unable to issue GST tax invoice.' });
        if (data.pendingConfig) setShowConfigForm(true);
      } else {
        setFeedback({
          type: 'ok',
          text: data.alreadyExisted
            ? `Invoice ${data.invoice.invoice_number} is already issued.`
            : `GST Tax Invoice ${data.invoice.invoice_number} issued successfully.`,
        });
        await loadGstDashboard();
        if (onUpdated) onUpdated();
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error generating GST invoice.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadPdf = async (orderId: string, invoiceNumber: string) => {
    setBusyId(`pdf-${orderId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/gst/invoices/${orderId}/pdf?download=1`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setFeedback({ type: 'err', text: errData.error || 'Unable to download GST PDF.' });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = invoiceNumber.replace(/[^A-Za-z0-9-_]/g, '_');
      a.download = `VexoKart-Invoice-${safeName}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setFeedback({ type: 'err', text: 'Network error downloading GST Invoice PDF.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleCancelOrCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingInvoice) return;
    setBusyId(`cancel-${cancellingInvoice.order_id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/gst/invoices/${cancellingInvoice.order_id}/cancel`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          reason: cancelReason,
          issueCreditNote,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Failed to update invoice status.' });
      } else {
        setFeedback({
          type: 'ok',
          text: issueCreditNote
            ? `Credit Note ${data.invoice?.credit_note_number || ''} recorded against ${cancellingInvoice.invoice_number}.`
            : `Invoice ${cancellingInvoice.invoice_number} marked Cancelled.`,
        });
        setCancellingInvoice(null);
        setCancelReason('');
        await loadGstDashboard();
      }
    } catch {
      setFeedback({ type: 'err', text: 'Network error updating invoice status.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F5C518]/25 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5 text-[#EA580C]" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-[#18181B]">
                GST &amp; Invoice Management
              </h2>
              <p className="text-xs text-zinc-600">
                Sequential FY tax invoices for verified Prepaid orders &amp; COD dispatch, CGST/SGST vs IGST calculation, and Credit Notes.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowConfigForm((v) => !v)}
              className="min-h-[42px] px-4 rounded-xl bg-[#18181B] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Settings className="w-4 h-4 text-[#F5C518]" />
              <span>{showConfigForm ? 'Close GST Settings' : 'GST Business Config'}</span>
            </button>
            <button
              type="button"
              onClick={loadGstDashboard}
              className="min-h-[42px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Schema or GST Config Warnings */}
        {schemaMissing && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Run SQL migration <strong>007_gst_invoices_phase6.sql</strong> in your Supabase SQL Editor (open Setup Guide) to enable GST tax invoice tables.
            </span>
          </div>
        )}

        {config && !config.is_gst_valid && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2 text-xs text-amber-950">
                <AlertTriangle className="w-4 h-4 text-[#EA580C] shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Seller GST Configuration Incomplete</p>
                  <p className="text-amber-900 mt-0.5">
                    GST numbers, legal names, and HSN codes are never invented automatically. Configure your real business details to issue tax invoices:
                  </p>
                </div>
              </div>
              {!showConfigForm && (
                <button
                  type="button"
                  onClick={() => setShowConfigForm(true)}
                  className="min-h-[36px] px-3 rounded-lg bg-[#F5C518] text-[#18181B] text-xs font-bold shrink-0 cursor-pointer"
                >
                  Configure GSTIN
                </button>
              )}
            </div>
            <ul className="list-disc list-inside text-xs text-amber-900 space-y-0.5 pl-1">
              {config.validation_errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        {config?.is_gst_valid && !showConfigForm && (
          <div className="p-3 rounded-xl bg-[#FAFAF8] border border-zinc-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-zinc-700">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              <strong className="text-[#18181B]">{config.legal_business_name}</strong>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-bold text-[#18181B]">GSTIN: {config.gstin}</span>
              <span aria-hidden="true">·</span>
              <span>
                Origin: {config.seller_state} ({config.seller_state_code})
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                Format: {config.invoice_prefix}
                {config.invoice_fy_separator}2026-27{config.invoice_fy_separator}0001
              </span>
            </div>
          </div>
        )}

        {/* GST Seller Configuration Form */}
        {showConfigForm && (
          <form onSubmit={handleSaveConfig} className="pt-4 border-t border-zinc-200 space-y-4">
            <h3 className="font-display text-sm font-bold text-[#18181B]">
              Seller Legal &amp; GSTIN Configuration (Printed on Tax Invoices)
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Legal Business Name *
                </label>
                <input
                  type="text"
                  required
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                  placeholder="e.g. VexoKart Retail Enterprises"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  15-Digit GSTIN *
                </label>
                <input
                  type="text"
                  required
                  maxLength={15}
                  value={gstin}
                  onChange={(e) => {
                    const val = e.target.value.toUpperCase().replace(/\s+/g, '');
                    setGstin(val);
                    if (val.length >= 2 && /^\d{2}$/.test(val.slice(0, 2))) {
                      const code = val.slice(0, 2);
                      if (states.some((s) => s.code === code)) {
                        setStateCode(code);
                      }
                    }
                  }}
                  placeholder="27ABCDE1234F1Z5"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Registered State &amp; Code *
                </label>
                <select
                  required
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                >
                  <option value="">Select Indian State / UT</option>
                  {states.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Registered Office Address Line 1 *
                </label>
                <input
                  type="text"
                  required
                  value={addrLine1}
                  onChange={(e) => setAddrLine1(e.target.value)}
                  placeholder="Building / Plot No., Street"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">City *</label>
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">6-Digit Pincode *</label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  inputMode="numeric"
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Invoice Series Prefix
                </label>
                <input
                  type="text"
                  maxLength={10}
                  value={invoicePrefix}
                  onChange={(e) => setInvoicePrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
                  placeholder="VK"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  FY Number Format
                </label>
                <select
                  value={fySeparator}
                  onChange={(e) => setFySeparator(e.target.value === '-' ? '-' : '/')}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                >
                  <option value="/">{invoicePrefix || 'VK'}/2026-27/0001</option>
                  <option value="-">{invoicePrefix || 'VK'}-2026-27-0001</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Invoice Logo (Optional PNG/JPG)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={logoUrl}
                    onChange={(e) => setLogoUrl(e.target.value)}
                    placeholder="https://... or upload"
                    className="flex-1 min-h-[44px] px-3 rounded-xl border border-zinc-300 text-xs"
                  />
                  <label className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-[#FAFAF8] hover:bg-zinc-100 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingLogo ? '...' : 'Upload'}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleUploadLogo}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={savingConfig}
                className="min-h-[44px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                {savingConfig ? 'Saving GST Config...' : 'Save GST Settings'}
              </button>
              <button
                type="button"
                onClick={() => setShowConfigForm(false)}
                className="min-h-[44px] px-4 rounded-xl border border-zinc-300 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>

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

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
        {[
          { label: 'Total Invoices', value: summary.totalInvoices },
          { label: 'Prepaid Invoices', value: summary.prepaidInvoices },
          { label: 'COD Invoices', value: summary.codInvoices },
          { label: 'Pending Invoices', value: summary.pendingInvoices },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white rounded-2xl border border-zinc-200 p-4">
            <p className="text-xs text-zinc-500">{kpi.label}</p>
            <p className="font-display text-2xl font-extrabold text-[#18181B] mt-1">{kpi.value}</p>
          </div>
        ))}
      </div>

      {/* Pending Invoices Queue */}
      {pendingOrders.length > 0 && (
        <div className="bg-white rounded-2xl border border-amber-200 p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-[#18181B]">
                Pending GST Invoices ({pendingOrders.length})
              </h3>
              <p className="text-xs text-zinc-600">
                Verified Paid online orders and Ready-to-Ship COD orders awaiting GST invoice issuance.
              </p>
            </div>
          </div>

          <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-xl">
            {pendingOrders.map((po) => (
              <div
                key={po.order_id}
                className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-[#18181B]">{po.order_number}</span>
                    <span className="px-2 py-0.5 rounded bg-zinc-100 font-semibold uppercase text-[11px]">
                      {po.payment_method === 'cod' ? 'COD' : 'Prepaid'}
                    </span>
                    <span className="text-zinc-500 uppercase font-semibold">
                      Stage: {po.order_status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-zinc-600">
                    {po.customer_name} · ₹{Number(po.total_amount).toLocaleString('en-IN')} ·{' '}
                    <span className="text-[#EA580C] font-medium">{po.reason}</span>
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busyId === po.order_id}
                  onClick={() => handleGenerateInvoice(po.order_id)}
                  className="min-h-[38px] px-3.5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>{busyId === po.order_id ? 'Issuing...' : 'Issue GST Invoice'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Issued Invoices Table & Filters */}
      <div className="bg-white rounded-2xl border border-zinc-200 p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Invoice No, Order No, Customer..."
              className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-zinc-300 text-xs"
            />
          </div>
          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value as any)}
            className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium"
          >
            <option value="all">All Payment Methods</option>
            <option value="razorpay">Prepaid (Razorpay)</option>
            <option value="cod">Cash on Delivery (COD)</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 bg-white text-xs font-medium"
          >
            <option value="all">All Invoice Statuses</option>
            <option value="issued">Issued</option>
            <option value="credit_note_issued">Credit Note Issued</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>

        {invoices.length === 0 ? (
          <div className="py-10 text-center text-xs text-zinc-500">
            No issued GST tax invoices match the current filter. Invoices generate automatically when Razorpay payments verify or COD orders are confirmed for dispatch.
          </div>
        ) : (
          <div className="divide-y divide-zinc-200 border border-zinc-200 rounded-xl">
            {invoices.map((inv) => {
              const isCancelled =
                inv.invoice_status === 'cancelled' || inv.invoice_status === 'credit_note_issued';
              const codCollected =
                inv.payment_method === 'cod' && inv.current_payment_status === 'paid';
              return (
                <div
                  key={inv.id}
                  className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-[#18181B]">
                        {inv.invoice_number}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                          inv.invoice_status === 'issued'
                            ? 'bg-emerald-100 text-emerald-800'
                            : inv.invoice_status === 'credit_note_issued'
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {inv.invoice_status.replace(/_/g, ' ')}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-800 font-semibold uppercase text-[10px]">
                        {inv.payment_method === 'cod'
                          ? codCollected
                            ? 'COD · Collected'
                            : 'COD · Pending Collection'
                          : 'Prepaid · Paid'}
                      </span>
                    </div>

                    <p className="text-zinc-600">
                      Order <strong className="font-mono text-[#18181B]">{inv.order_number}</strong> ·{' '}
                      {inv.buyer_snapshot?.full_name} · Issued{' '}
                      {new Date(inv.invoice_date).toLocaleDateString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </p>

                    <p className="text-zinc-500 tabular-nums">
                      Supply: <strong className="text-zinc-800">{inv.place_of_supply}</strong> (
                      {inv.supply_type === 'intra_state'
                        ? `CGST ₹${inv.cgst_total} + SGST ₹${inv.sgst_total}`
                        : `IGST ₹${inv.igst_total}`}
                      ) · Total GST: <strong className="text-[#18181B]">₹{inv.total_tax}</strong> ·{' '}
                      Grand Total: <strong className="text-[#18181B]">₹{inv.grand_total}</strong>
                    </p>

                    {inv.credit_note_number && (
                      <p className="text-purple-800 font-mono text-[11px]">
                        Credit Note: {inv.credit_note_number} ({inv.cancellation_reason})
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setViewingInvoice(inv)}
                      className="min-h-[38px] px-3 rounded-lg border border-zinc-300 bg-white hover:bg-zinc-50 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>View</span>
                    </button>

                    <button
                      type="button"
                      disabled={busyId === `pdf-${inv.order_id}`}
                      onClick={() => handleDownloadPdf(inv.order_id, inv.invoice_number)}
                      className="min-h-[38px] px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 text-[#F5C518]" />
                      <span>{busyId === `pdf-${inv.order_id}` ? 'PDF...' : 'Download PDF'}</span>
                    </button>

                    {!isCancelled && (
                      <button
                        type="button"
                        onClick={() => {
                          setCancellingInvoice(inv);
                          setCancelReason('');
                          setIssueCreditNote(true);
                        }}
                        className="min-h-[38px] px-3 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>Credit Note</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* View Invoice Details Modal (React-rendered, zero raw HTML injection) */}
      {viewingInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full sm:max-w-3xl max-h-[92vh] bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-[#EA580C]">
                  Tax Invoice Preview · Original for Recipient
                </p>
                <h3 className="font-display text-lg font-bold text-[#18181B]">
                  {viewingInvoice.invoice_number}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setViewingInvoice(null)}
                className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-zinc-500 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-xl bg-[#FAFAF8] border border-zinc-200 space-y-1">
                  <p className="font-bold text-[#EA580C]">SELLER DETAILS</p>
                  <p className="font-bold text-sm text-[#18181B]">
                    {viewingInvoice.seller_snapshot.legal_business_name}
                  </p>
                  <p className="font-mono font-semibold text-[#18181B]">
                    GSTIN: {viewingInvoice.seller_snapshot.gstin}
                  </p>
                  <p className="text-zinc-600">
                    {viewingInvoice.seller_snapshot.registered_address?.address_line1},{' '}
                    {viewingInvoice.seller_snapshot.registered_address?.city},{' '}
                    {viewingInvoice.seller_snapshot.seller_state} -{' '}
                    {viewingInvoice.seller_snapshot.registered_address?.pincode}
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[#FAFAF8] border border-zinc-200 space-y-1">
                  <p className="font-bold text-[#EA580C]">BUYER &amp; PLACE OF SUPPLY</p>
                  <p className="font-bold text-sm text-[#18181B]">
                    {viewingInvoice.buyer_snapshot.full_name}
                  </p>
                  <p className="text-zinc-600">{viewingInvoice.buyer_snapshot.delivery_address}</p>
                  <p className="text-zinc-800">
                    Place of Supply: <strong>{viewingInvoice.place_of_supply}</strong>
                  </p>
                  {viewingInvoice.transaction_id && (
                    <p className="font-mono text-[11px] text-zinc-600">
                      Txn ID: {viewingInvoice.transaction_id}
                    </p>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto border border-zinc-200 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#18181B] text-white">
                    <tr>
                      <th className="p-2.5">Item</th>
                      <th className="p-2.5">HSN</th>
                      <th className="p-2.5 text-right">Qty</th>
                      <th className="p-2.5 text-right">Taxable</th>
                      <th className="p-2.5 text-right">GST %</th>
                      {viewingInvoice.supply_type === 'intra_state' ? (
                        <>
                          <th className="p-2.5 text-right">CGST</th>
                          <th className="p-2.5 text-right">SGST</th>
                        </>
                      ) : (
                        <th className="p-2.5 text-right">IGST</th>
                      )}
                      <th className="p-2.5 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 tabular-nums">
                    {(viewingInvoice.line_items || []).map((item, idx) => (
                      <tr key={idx}>
                        <td className="p-2.5 font-medium text-[#18181B]">{item.product_name}</td>
                        <td className="p-2.5 font-mono text-zinc-600">{item.hsn_code || '—'}</td>
                        <td className="p-2.5 text-right">{item.quantity}</td>
                        <td className="p-2.5 text-right">₹{item.taxable_value.toFixed(2)}</td>
                        <td className="p-2.5 text-right">{item.gst_rate}%</td>
                        {viewingInvoice.supply_type === 'intra_state' ? (
                          <>
                            <td className="p-2.5 text-right">₹{item.cgst_amount.toFixed(2)}</td>
                            <td className="p-2.5 text-right">₹{item.sgst_amount.toFixed(2)}</td>
                          </>
                        ) : (
                          <td className="p-2.5 text-right">₹{item.igst_amount.toFixed(2)}</td>
                        )}
                        <td className="p-2.5 text-right font-bold">₹{item.line_total.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-[#FAFAF8] border border-zinc-200 tabular-nums">
                <div className="space-y-0.5 text-zinc-600">
                  <p>Taxable Subtotal: ₹{viewingInvoice.taxable_subtotal.toFixed(2)}</p>
                  {viewingInvoice.shipping_taxable > 0 && (
                    <p>Shipping Taxable: ₹{viewingInvoice.shipping_taxable.toFixed(2)}</p>
                  )}
                  <p>Total Tax: ₹{viewingInvoice.total_tax.toFixed(2)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-zinc-500">Grand Total</p>
                  <p className="font-display text-xl font-extrabold text-[#18181B]">
                    ₹{viewingInvoice.grand_total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </p>
                </div>
              </div>
            </div>

            <div className="p-4 border-t border-zinc-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleDownloadPdf(viewingInvoice.order_id, viewingInvoice.invoice_number)}
                className="min-h-[42px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download GST Invoice PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel / Issue Credit Note Modal */}
      {cancellingInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCancelOrCreditNote}
            className="w-full max-w-md bg-white rounded-2xl border border-zinc-200 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#18181B]">
                Credit Note / Cancel {cancellingInvoice.invoice_number}
              </h3>
              <button
                type="button"
                onClick={() => setCancellingInvoice(null)}
                className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-600">
              GST tax invoices are immutable for audit compliance and are never deleted. Record an official cancellation or GST Credit Note instead.
            </p>
            <label className="flex items-center gap-2 text-xs font-medium text-[#18181B]">
              <input
                type="checkbox"
                checked={issueCreditNote}
                onChange={(e) => setIssueCreditNote(e.target.checked)}
                className="w-4 h-4"
              />
              <span>Generate GST Credit Note Reference (CN-FY-SEQ)</span>
            </label>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Reason (RTO / Customer Cancellation / Refund) *
              </label>
              <input
                type="text"
                required
                minLength={4}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Order returned via RTO"
                className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancellingInvoice(null)}
                className="min-h-[40px] px-4 rounded-xl border border-zinc-300 text-xs font-semibold cursor-pointer"
              >
                Keep Invoice
              </button>
              <button
                type="submit"
                disabled={busyId === `cancel-${cancellingInvoice.order_id}`}
                className="min-h-[40px] px-4 rounded-xl bg-red-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Confirm Update
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
