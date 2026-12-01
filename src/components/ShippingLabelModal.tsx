import React, { useState } from 'react';
import { X, Download, Printer, AlertCircle, Package } from 'lucide-react';
import type { OrderRecord, SellerAddressConfig } from '../types/vexokart';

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
  onClose: () => void;
}

// Standard Code-39 encoding table for scannable SVG barcodes of real AWB strings
const CODE39_MAP: Record<string, string> = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn',
  '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw',
  '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', 'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw',
  'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn', 'F': 'nnwnwwnnn',
  'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn',
  'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn', 'N': 'nnnnwnnww',
  'O': 'wnnnwnnwn', 'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn',
  'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn', 'U': 'wwnnnnnnw', 'V': 'nwwnnnnnw',
  'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn', 'Z': 'nwwnwnnnn',
  '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn',
};

function renderCode39Bars(value: string) {
  const clean = `*${value.toUpperCase().replace(/[^0-9A-Z\-. ]/g, '')}*`;
  const bars: Array<{ x: number; w: number }> = [];
  let cursor = 0;
  for (let i = 0; i < clean.length; i++) {
    const pattern = CODE39_MAP[clean[i]] || CODE39_MAP['-'];
    for (let j = 0; j < pattern.length; j++) {
      const width = pattern[j] === 'w' ? 3 : 1;
      if (j % 2 === 0) {
        bars.push({ x: cursor, w: width });
      }
      cursor += width;
    }
    cursor += 1; // inter-character gap
  }
  return { bars, totalWidth: Math.max(100, cursor) };
}

export const ShippingLabelModal: React.FC<ShippingLabelModalProps> = ({
  isOpen,
  accessToken,
  order,
  seller,
  onClose,
}) => {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen || !order) return null;

  const shipment = (order.shipments ?? []).find((s) => s.status !== 'cancelled') || null;
  const label = (order.shipping_labels ?? [])[0] || null;
  const awbCode = shipment?.awb_code || label?.barcode_value || '';
  const hasRealAwb = Boolean(awbCode);
  const hasOfficialPdf = Boolean(label?.label_url);

  const handleDownloadPdf = async () => {
    setError(null);
    setDownloading(true);
    try {
      const res = await fetch(`/api/admin/shipping/orders/${order.id}/label/pdf?download=1`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData.error || 'Official Shiprocket label PDF is unavailable.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VexoKart-Label-${order.order_number}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setError('Network error downloading official PDF label.');
    } finally {
      setDownloading(false);
    }
  };

  const barcode = hasRealAwb ? renderCode39Bars(awbCode) : null;
  const addr = order.address_snapshot;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shipping-label-title"
    >
      <div className="w-full sm:max-w-2xl max-h-[94vh] bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-200">
          <div>
            <p className="text-xs font-semibold text-[#EA580C]">Courier Shipping Label</p>
            <h2 id="shipping-label-title" className="font-display text-lg font-bold text-[#18181B]">
              {order.order_number}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            aria-label="Close label view"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!hasRealAwb && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              No AWB number has been assigned by Shiprocket yet. Generate an AWB first before printing or downloading an official courier label.
            </div>
          )}

          {/* Printable Label Sheet (Strict real data only) */}
          <div
            id="printable-shipping-label"
            className="border-2 border-[#18181B] rounded-xl bg-white p-4 sm:p-5 space-y-4 text-xs text-[#18181B]"
          >
            {/* Seller & Payment Banner */}
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-zinc-300">
              <div>
                <p className="font-display text-base font-extrabold tracking-tight">
                  {seller?.storeName || 'VexoKart'}
                </p>
                {seller?.gstin && (
                  <p className="font-mono text-[11px] text-zinc-600">GSTIN: {seller.gstin}</p>
                )}
                <p className="text-[11px] text-zinc-600">
                  Order ID: <strong className="font-mono">{order.order_number}</strong>
                </p>
              </div>
              <div className="text-right tabular-nums">
                <p className="font-display text-sm font-extrabold uppercase">
                  {order.payment_method === 'cod'
                    ? `COD · Collect ₹${Number(order.total_amount).toLocaleString('en-IN')}`
                    : 'PREPAID'}
                </p>
                <p className="text-[11px] text-zinc-600">
                  Courier: <strong>{shipment?.courier_name || 'Pending Courier'}</strong>
                </p>
              </div>
            </div>

            {/* Real AWB & Barcode */}
            <div className="py-2 border-b border-zinc-300 space-y-2 text-center">
              <p className="text-[11px] text-zinc-500 uppercase tracking-wide">
                AWB Tracking Number
              </p>
              <p className="font-mono text-base font-bold tracking-wider">
                {hasRealAwb ? awbCode : 'AWB NOT GENERATED YET'}
              </p>
              {barcode && (
                <div className="flex justify-center pt-1">
                  <svg
                    viewBox={`0 0 ${barcode.totalWidth} 44`}
                    className="h-11 max-w-[280px] w-full"
                    role="img"
                    aria-label={`Barcode for AWB ${awbCode}`}
                  >
                    {barcode.bars.map((b, i) => (
                      <rect key={i} x={b.x} y={0} width={b.w} height={44} fill="#18181B" />
                    ))}
                  </svg>
                </div>
              )}
              {label?.qr_payload && (
                <p className="font-mono text-[10px] text-zinc-600 break-all">
                  Tracking / QR Payload: {label.qr_payload}
                </p>
              )}
            </div>

            {/* Deliver To & Pickup / Return Addresses */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-3 border-b border-zinc-300">
              <div className="space-y-1">
                <p className="text-[11px] font-bold uppercase text-zinc-500">Deliver To (Customer)</p>
                <p className="font-bold text-sm">{addr.full_name}</p>
                <p className="leading-relaxed">
                  {addr.address_line1}
                  {addr.address_line2 ? `, ${addr.address_line2}` : ''}
                  {addr.landmark ? ` (${addr.landmark})` : ''}
                  <br />
                  {addr.city}, {addr.state} — <strong className="font-mono">{addr.pincode}</strong>
                </p>
                <p className="font-mono font-semibold">Phone: +91 {addr.phone}</p>
              </div>

              <div className="space-y-2">
                <div>
                  <p className="text-[11px] font-bold uppercase text-zinc-500">Pickup Address</p>
                  {seller?.pickupAddress.address_line1 ? (
                    <p className="leading-relaxed">
                      {seller.pickupAddress.contact_name} ({seller.pickupAddress.pickup_location_name})
                      <br />
                      {seller.pickupAddress.address_line1}, {seller.pickupAddress.city},{' '}
                      {seller.pickupAddress.state} —{' '}
                      <span className="font-mono">{seller.pickupAddress.pincode}</span>
                      {seller.pickupAddress.phone ? ` · ${seller.pickupAddress.phone}` : ''}
                    </p>
                  ) : (
                    <p className="text-zinc-500">Configure pickup address in Shipping Setup</p>
                  )}
                </div>

                <div>
                  <p className="text-[11px] font-bold uppercase text-zinc-500">Return Address</p>
                  {seller?.returnAddress.address_line1 ? (
                    <p className="leading-relaxed">
                      {seller.returnAddress.contact_name}, {seller.returnAddress.address_line1},{' '}
                      {seller.returnAddress.city}, {seller.returnAddress.state} —{' '}
                      <span className="font-mono">{seller.returnAddress.pincode}</span>
                    </p>
                  ) : (
                    <p className="text-zinc-500">Same as seller pickup address</p>
                  )}
                </div>
              </div>
            </div>

            {/* Line Items Table */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between font-bold text-[11px] uppercase text-zinc-500">
                <span>Product &amp; SKU</span>
                <span>Qty</span>
              </div>
              <div className="divide-y divide-zinc-200">
                {(order.order_items ?? []).map((item) => (
                  <div key={item.id} className="py-1.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold truncate">{item.product_name}</p>
                      <p className="font-mono text-[11px] text-zinc-600">SKU: {item.sku}</p>
                    </div>
                    <span className="font-mono font-bold tabular-nums shrink-0">
                      {item.quantity}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {shipment?.weight_grams && (
              <div className="pt-2 border-t border-zinc-200 flex items-center justify-between text-[11px] text-zinc-600 font-mono">
                <span className="inline-flex items-center gap-1">
                  <Package className="w-3.5 h-3.5" />
                  Weight: {(shipment.weight_grams / 1000).toFixed(2)} kg
                </span>
                <span>Shiprocket ID: {shipment.provider_shipment_id || '—'}</span>
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="border-t border-zinc-200 bg-[#FAFAF8] p-4 flex flex-wrap items-center gap-3 pb-safe">
          <button
            type="button"
            disabled={!hasOfficialPdf || downloading}
            onClick={handleDownloadPdf}
            className="flex-1 min-h-[48px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>
              {downloading
                ? 'Downloading PDF...'
                : hasOfficialPdf
                ? 'Download Official PDF'
                : 'Generate PDF First'}
            </span>
          </button>

          <button
            type="button"
            disabled={!hasRealAwb}
            onClick={() => window.print()}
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
