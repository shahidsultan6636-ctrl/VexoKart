import React, { useEffect, useState } from 'react';
import { X, Download, Printer, AlertCircle, FileText, RefreshCw } from 'lucide-react';
import type {
  OrderRecord,
  SellerAddressConfig,
  ShippingLabelLayout,
  ShippingLabelSource,
} from '../types/vexokart';

interface SellerInfo {
  storeName: string;
  gstin: string;
  supportPhone: string;
  supportEmail: string;
  pickupAddress: SellerAddressConfig;
  returnAddress: Omit<SellerAddressConfig, 'pickup_location_name' | 'email'>;
}

interface ShippingLabelModalProps {
  isOpen: boolean;
  accessToken: string;
  order: OrderRecord | null;
  seller: SellerInfo | null;
  shiprocketMode?: 'test' | 'production';
  initialLayout?: ShippingLabelLayout;
  initialSource?: ShippingLabelSource;
  onOrderUpdated?: (order: OrderRecord) => void;
  onClose: () => void;
}

async function fetchPdfBlobWithHtmlGuard(
  url: string,
  accessToken: string
): Promise<{ blob: Blob; labelSourceHeader: string }> {
  const lastHtmlError =
    'Server returned an HTML startup page instead of the PDF document. Please retry in a few seconds.';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      let errMsg = '';
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        errMsg = parsed?.error || '';
      } catch {
        errMsg = '';
      }
      if (contentType.includes('text/html') || /<!doctype|<html|<title>\s*Starting Server/i.test(raw)) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        throw new Error(lastHtmlError);
      }
      throw new Error(errMsg || `Unable to load shipping label PDF (HTTP ${res.status}).`);
    }

    const blob = await res.blob();
    const headText = await blob.slice(0, 180).text().catch(() => '');
    if (contentType.includes('text/html') || /<!doctype|<html|<title>\s*Starting Server/i.test(headText)) {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      throw new Error(lastHtmlError);
    }

    const headerSig = await blob.slice(0, 5).text().catch(() => '');
    if (headerSig !== '%PDF-' && !contentType.includes('application/pdf')) {
      throw new Error('Server did not return a valid PDF document (%PDF- signature missing).');
    }

    return {
      blob,
      labelSourceHeader: (res.headers.get('x-vexokart-label-source') || '').toLowerCase(),
    };
  }
  throw new Error(lastHtmlError);
}

export const ShippingLabelModal: React.FC<ShippingLabelModalProps> = ({
  isOpen,
  accessToken,
  order,
  seller,
  shiprocketMode,
  initialLayout = 'a4',
  initialSource = 'auto',
  onOrderUpdated,
  onClose,
}) => {
  const [downloading, setDownloading] = useState(false);
  const [refreshingLabel, setRefreshingLabel] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [resolvedHeaderSource, setResolvedHeaderSource] = useState<string>('');
  const [previewTick, setPreviewTick] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [labelLayout, setLabelLayout] = useState<ShippingLabelLayout>(initialLayout);
  const [labelSource, setLabelSource] = useState<'custom' | 'official'>(
    initialSource === 'official' ? 'official' : 'custom'
  );
  const [lotNumberInput, setLotNumberInput] = useState('');
  const [fragileOverride, setFragileOverride] = useState<'auto' | '1' | '0'>('auto');

  const activeShipments = (order?.shipments ?? []).filter((s) => s.status !== 'cancelled');
  const shipment = activeShipments.find((s) => Boolean(s.awb_code)) || activeShipments[0] || null;

  const sortedLabels = [...(order?.shipping_labels ?? [])].sort(
    (a, b) => new Date(b.generated_at || 0).getTime() - new Date(a.generated_at || 0).getTime()
  );
  const label =
    (shipment
      ? sortedLabels.find((l) => l.shipment_id === shipment.id && Boolean(l.label_url))
      : null) ||
    sortedLabels.find((l) => Boolean(l.label_url)) ||
    sortedLabels[0] ||
    null;

  const awbCode = shipment?.awb_code || '';
  const hasAssignedAwb = Boolean(awbCode);
  const hasLabelUrl = Boolean(label?.label_url);
  const isTestLabel =
    shiprocketMode === 'test' ||
    awbCode.startsWith('TEST-AWB-') ||
    Boolean((shipment?.raw_response as Record<string, any> | undefined)?.test_mode) ||
    Boolean((shipment?.raw_response as Record<string, any> | undefined)?.simulated) ||
    String(label?.label_url || '').startsWith('test://');

  const effectiveSource: 'custom' | 'official' = isTestLabel ? 'custom' : labelSource;

  useEffect(() => {
    if (isOpen) {
      setLabelLayout(initialLayout);
      setLabelSource(
        isTestLabel ? 'custom' : initialSource === 'official' ? 'official' : 'custom'
      );
      setLotNumberInput('');
      setFragileOverride('auto');
    }
  }, [isOpen, order?.id, initialLayout, initialSource, isTestLabel]);

  const buildPdfUrl = (download = false) => {
    if (!order) return '';
    const params = new URLSearchParams();
    if (download) params.set('download', '1');
    params.set('source', effectiveSource);
    params.set('layout', labelLayout);
    if (lotNumberInput.trim()) params.set('lotNumber', lotNumberInput.trim());
    if (fragileOverride !== 'auto') params.set('fragile', fragileOverride);
    return `/api/admin/shipping/orders/${order.id}/label/pdf?${params.toString()}`;
  };

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setError(null);
    setPdfPreviewUrl(null);
    setResolvedHeaderSource('');

    if (!isOpen || !order || !hasAssignedAwb) {
      return;
    }

    setLoadingPreview(true);
    fetchPdfBlobWithHtmlGuard(buildPdfUrl(false), accessToken)
      .then(({ blob, labelSourceHeader }) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setPdfPreviewUrl(objectUrl);
        setResolvedHeaderSource(labelSourceHeader);
      })
      .catch((err: any) => {
        if (!active) return;
        setError(err?.message || 'Unable to fetch shipping label PDF.');
      })
      .finally(() => {
        if (active) setLoadingPreview(false);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOpen,
    order?.id,
    hasAssignedAwb,
    hasLabelUrl,
    previewTick,
    accessToken,
    effectiveSource,
    labelLayout,
    lotNumberInput,
    fragileOverride,
  ]);

  if (!isOpen || !order) return null;

  const handleRefreshLabel = async () => {
    setError(null);
    setRefreshingLabel(true);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/generate-label`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        cache: 'no-store',
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const raw = await res.text().catch(() => '');
      const isHtmlFallback =
        contentType.includes('text/html') || /<!doctype|<html|<title>\s*Starting Server/i.test(raw);
      let data: any = null;
      if (!isHtmlFallback && raw.trim()) {
        try {
          data = JSON.parse(raw);
        } catch {
          data = null;
        }
      }

      if (!res.ok || isHtmlFallback || !data || typeof data !== 'object') {
        setError(
          isHtmlFallback
            ? 'Server returned an HTML startup page instead of JSON. Please wait a few seconds and retry.'
            : data?.error ||
                (raw ? `Server returned HTTP ${res.status}: ${raw.slice(0, 160)}` : null) ||
                `Unable to refresh shipping label (HTTP ${res.status}).`
        );
        return;
      }

      if (data.order && onOrderUpdated) {
        onOrderUpdated(data.order);
      }
      setPreviewTick((t) => t + 1);
    } catch (err: any) {
      setError(`Failed to reach label generation API: ${err?.message || 'Connection error'}`);
    } finally {
      setRefreshingLabel(false);
    }
  };

  const handleDownloadPdf = async () => {
    setError(null);
    setDownloading(true);
    try {
      const { blob } = await fetchPdfBlobWithHtmlGuard(buildPdfUrl(true), accessToken);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const layoutTag = labelLayout === 'thermal' ? '4x6' : 'A4';
      a.download = isTestLabel
        ? `TEST-ONLY-VexoKart-${layoutTag}-Label-${order.order_number}.pdf`
        : effectiveSource === 'official'
        ? `Shiprocket-Official-Label-${order.order_number}.pdf`
        : `VexoKart-Custom-${layoutTag}-Label-${order.order_number}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err: any) {
      setError(err?.message || 'Failed to download PDF label.');
    } finally {
      setDownloading(false);
    }
  };

  const handlePrintPdf = () => {
    const iframe = document.getElementById('shiprocket-official-pdf-frame') as HTMLIFrameElement | null;
    if (iframe?.contentWindow) {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        return;
      } catch {
        // Fallback below for browsers restricting embedded PDF frame print
      }
    }
    window.print();
  };

  const isOfficialActive = !isTestLabel && effectiveSource === 'official';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shipping-label-title"
    >
      <div className="w-full sm:max-w-4xl max-h-[94vh] bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-200">
          <div>
            <p
              className={`text-xs font-bold ${
                isTestLabel
                  ? 'text-amber-700'
                  : isOfficialActive
                  ? 'text-emerald-700'
                  : 'text-[#EA580C]'
              }`}
            >
              {isTestLabel
                ? `TEST ONLY — Simulated VexoKart B&W Label (${
                    labelLayout === 'thermal' ? '4×6" Thermal' : 'A4 Printable'
                  })`
                : isOfficialActive
                ? 'Official Shiprocket Courier Compliance Label'
                : `VexoKart Custom B&W Courier Label (${
                    labelLayout === 'thermal' ? '4×6" Thermal' : 'A4 Printable'
                  })`}
            </p>
            <h2 id="shipping-label-title" className="font-display text-lg font-bold text-[#18181B]">
              {order.order_number}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {hasAssignedAwb && (
              <button
                type="button"
                disabled={refreshingLabel}
                onClick={handleRefreshLabel}
                className="min-h-[40px] px-3 rounded-xl border border-zinc-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingLabel ? 'animate-spin' : ''}`} />
                <span>{refreshingLabel ? 'Refreshing...' : 'Refresh Label'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 cursor-pointer"
              aria-label="Close label view"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {isTestLabel && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 font-medium">
              Safe Test Mode Notice: This is a simulated <strong>TEST ONLY</strong> B&amp;W sample PDF label with a non-live barcode. No real Shiprocket shipment, courier booking, pickup, or shipping fee was created. Do not hand this label to a courier.
            </div>
          )}

          {!isTestLabel && (
            <div
              className={`p-3 rounded-xl border text-xs font-medium ${
                isOfficialActive
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-zinc-100 border-zinc-300 text-zinc-900'
              }`}
            >
              {isOfficialActive ? (
                <span>
                  <strong>Official Shiprocket Compliance Label:</strong> Streamed directly from Shiprocket without modifying mandatory courier details.
                </span>
              ) : (
                <span>
                  <strong>VexoKart Custom Courier Layout:</strong> Black-and-white A4 / 4×6&quot; layout using real database order details &amp; scannable Code-128 barcode for your actual Shiprocket AWB. Switch to <em>Official Shiprocket</em> where carrier-issued labels are required.
                </span>
              )}
            </div>
          )}

          {/* Label Source, Paper Size & Optional Overrides */}
          {hasAssignedAwb && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3.5 rounded-xl bg-[#FAFAF8] border border-zinc-200 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  Label Type
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setLabelSource('custom')}
                    className={`min-h-[36px] px-2 rounded-lg border font-semibold text-[11px] cursor-pointer ${
                      effectiveSource === 'custom'
                        ? 'bg-[#18181B] text-white border-[#18181B]'
                        : 'bg-white text-zinc-700 border-zinc-300'
                    }`}
                  >
                    {isTestLabel ? 'TEST B&W Label' : 'VexoKart Custom'}
                  </button>
                  <button
                    type="button"
                    disabled={isTestLabel}
                    title={
                      isTestLabel
                        ? 'Official Shiprocket label is unavailable in Safe Test Mode'
                        : 'Use unmodified official Shiprocket compliance PDF'
                    }
                    onClick={() => setLabelSource('official')}
                    className={`min-h-[36px] px-2 rounded-lg border font-semibold text-[11px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      effectiveSource === 'official'
                        ? 'bg-[#18181B] text-white border-[#18181B]'
                        : 'bg-white text-zinc-700 border-zinc-300'
                    }`}
                  >
                    Shiprocket Official
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  Print Format
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={isOfficialActive}
                    onClick={() => setLabelLayout('a4')}
                    className={`min-h-[36px] px-2 rounded-lg border font-semibold text-[11px] cursor-pointer disabled:opacity-45 ${
                      labelLayout === 'a4'
                        ? 'bg-[#18181B] text-white border-[#18181B]'
                        : 'bg-white text-zinc-700 border-zinc-300'
                    }`}
                  >
                    A4 PDF
                  </button>
                  <button
                    type="button"
                    disabled={isOfficialActive}
                    onClick={() => setLabelLayout('thermal')}
                    className={`min-h-[36px] px-2 rounded-lg border font-semibold text-[11px] cursor-pointer disabled:opacity-45 ${
                      labelLayout === 'thermal'
                        ? 'bg-[#18181B] text-white border-[#18181B]'
                        : 'bg-white text-zinc-700 border-zinc-300'
                    }`}
                  >
                    4×6&quot; Thermal
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  Lot Number (Optional)
                </label>
                <input
                  type="text"
                  disabled={isOfficialActive}
                  value={lotNumberInput}
                  onChange={(e) => setLotNumberInput(e.target.value)}
                  placeholder="e.g. LOT-2026-01"
                  className="w-full min-h-[36px] px-2.5 rounded-lg border border-zinc-300 bg-white font-mono text-xs disabled:opacity-45"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                  Fragile Marking
                </label>
                <select
                  disabled={isOfficialActive}
                  value={fragileOverride}
                  onChange={(e) => setFragileOverride(e.target.value as 'auto' | '1' | '0')}
                  className="w-full min-h-[36px] px-2.5 rounded-lg border border-zinc-300 bg-white text-xs font-medium disabled:opacity-45"
                >
                  <option value="auto">Auto (From Product)</option>
                  <option value="1">Print FRAGILE Badge</option>
                  <option value="0">Standard (Non-Fragile)</option>
                </select>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!hasAssignedAwb ? (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              {shiprocketMode === 'test'
                ? 'No simulated TEST AWB has been generated yet. Generate a TEST AWB first to preview or download the TEST ONLY sample PDF.'
                : 'No real AWB number has been assigned by Shiprocket yet. Assign an AWB first before fetching the courier shipping label PDF.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-[#FAFAF8] border border-zinc-200 text-xs">
              <div>
                <p className="text-zinc-500">Courier Partner</p>
                <p className="font-bold text-[#18181B]">{shipment?.courier_name || 'Assigned'}</p>
              </div>
              <div>
                <p className="text-zinc-500">
                  {isTestLabel ? 'Simulated TEST AWB / Shipment' : 'Real Shiprocket AWB / Shipment'}
                </p>
                <p className="font-mono font-bold text-[#18181B]">
                  {awbCode} · #{shipment?.provider_shipment_id || '—'}
                </p>
              </div>
              <div>
                <p className="text-zinc-500">Payment / Label Source</p>
                <p className="font-semibold text-[#18181B]">
                  {order.payment_method === 'cod'
                    ? `COD ₹${Number(order.total_amount).toLocaleString('en-IN')}`
                    : 'Prepaid'}{' '}
                  · {resolvedHeaderSource || (isTestLabel ? 'test-simulated' : effectiveSource)}
                </p>
              </div>
            </div>
          )}

          {hasAssignedAwb && (
            <div className="rounded-xl border border-zinc-200 overflow-hidden bg-zinc-100 min-h-[400px] flex items-center justify-center">
              {loadingPreview ? (
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-600 p-8">
                  <RefreshCw className="w-4 h-4 animate-spin text-[#EA580C]" />
                  <span>
                    {isTestLabel
                      ? `Generating TEST ONLY ${labelLayout === 'thermal' ? '4×6"' : 'A4'} B&W label PDF...`
                      : isOfficialActive
                      ? 'Fetching official PDF label from Shiprocket...'
                      : `Rendering VexoKart B&W ${labelLayout === 'thermal' ? '4×6"' : 'A4'} label with scannable barcode...`}
                  </span>
                </div>
              ) : pdfPreviewUrl ? (
                <iframe
                  id="shiprocket-official-pdf-frame"
                  src={pdfPreviewUrl}
                  title={
                    isTestLabel
                      ? `TEST ONLY Sample Label for ${order.order_number}`
                      : isOfficialActive
                      ? `Official Shiprocket Label for ${order.order_number}`
                      : `VexoKart Custom Label for ${order.order_number}`
                  }
                  className="w-full h-[460px] bg-white"
                />
              ) : (
                <div className="p-6 text-center text-xs text-zinc-600 space-y-2">
                  <FileText className="w-7 h-7 text-zinc-400 mx-auto" />
                  <p>
                    Inline PDF preview is unavailable on this browser. Tap{' '}
                    <strong>
                      {isTestLabel
                        ? 'Download TEST Label (PDF)'
                        : isOfficialActive
                        ? 'Download Official Shiprocket PDF'
                        : `Download VexoKart ${labelLayout === 'thermal' ? '4×6"' : 'A4'} PDF`}
                    </strong>{' '}
                    below to open the generated PDF document.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="border-t border-zinc-200 bg-[#FAFAF8] p-4 flex flex-wrap items-center gap-3 pb-safe">
          <button
            type="button"
            disabled={!hasAssignedAwb || downloading}
            onClick={handleDownloadPdf}
            className="flex-1 min-h-[48px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>
              {downloading
                ? 'Downloading PDF...'
                : isTestLabel
                ? `Download TEST ${labelLayout === 'thermal' ? '4×6"' : 'A4'} Label (PDF)`
                : isOfficialActive
                ? 'Download Official Shiprocket PDF'
                : `Download VexoKart ${labelLayout === 'thermal' ? '4×6"' : 'A4'} PDF`}
            </span>
          </button>

          <button
            type="button"
            disabled={!pdfPreviewUrl}
            onClick={handlePrintPdf}
            className="min-h-[48px] px-5 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Print Label</span>
          </button>
        </div>
      </div>
    </div>
  );
};
