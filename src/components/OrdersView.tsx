import React, { useState } from 'react';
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
} from 'lucide-react';
import type { OrderRecord, ShipmentEventRecord, ShipmentRecord } from '../types/vexokart';

interface OrdersViewProps {
  isSignedIn: boolean;
  orders: OrderRecord[];
  loading: boolean;
  onRefresh: () => void;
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
  if (norm.includes('rto')) return 'RTO';
  if (norm.includes('fail') || norm.includes('undelivered')) return 'Delivery Failed';
  if (norm === 'delivered') return 'Delivered';
  if (norm === 'out_for_delivery' || norm.includes('out for delivery')) return 'Out for Delivery';
  if (norm === 'in_transit' || norm.includes('transit')) return 'In Transit';
  if (norm === 'picked_up' || norm === 'shipped' || norm.includes('picked')) return 'Picked Up';
  if (norm === 'pickup_scheduled' || norm.includes('pickup')) return 'Pickup Scheduled';
  return rawStatus.replace(/_/g, ' ');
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

export const OrdersView: React.FC<OrdersViewProps> = ({
  isSignedIn,
  orders,
  loading,
  onRefresh,
  onCancelOrder,
  onSignIn,
  onShopNow,
}) => {
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!isSignedIn) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-10">
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 sm:p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#F5C518]/25 flex items-center justify-center mx-auto">
            <Package className="w-6 h-6 text-[#EA580C]" />
          </div>
          <h1 className="font-display text-2xl font-bold text-[#18181B]">Orders &amp; Live Tracking</h1>
          <p className="text-sm text-zinc-600 max-w-md mx-auto">
            Sign in to view your order history, COD or Razorpay payment receipts, and live courier tracking updates.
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
    <section className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#EA580C]">Customer Order History</p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B]">
            Your Orders ({orders.length})
          </h1>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="min-h-[44px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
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
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const activeShipment =
              order.shipments?.find((s) => s.status !== 'cancelled') ?? order.shipments?.[0];
            const events: ShipmentEventRecord[] = order.shipment_events ?? [];
            const trackingUrl = getSafeHttpsUrl(activeShipment?.tracking_url);
            const activeStepIdx = getCompletedStepIndex(order.status, activeShipment);
            const isException =
              order.status === 'rto' ||
              order.status === 'returned' ||
              activeShipment?.status === 'rto' ||
              activeShipment?.status === 'delivery_failed';

            return (
              <article
                key={order.id}
                className="bg-white rounded-2xl border border-zinc-200 overflow-hidden"
              >
                <div className="px-5 py-4 bg-[#FAFAF8] border-b border-zinc-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                      <span className="font-mono font-bold text-[#18181B]">{order.order_number}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {new Date(order.created_at).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-600">
                      Status:{' '}
                      <strong className="uppercase text-[#EA580C]">
                        {formatMilestoneLabel(order.status)}
                      </strong>
                      {' · '}
                      Payment:{' '}
                      <strong>
                        {order.payment_method === 'cod' ? 'COD' : 'Razorpay'} ({order.payment_status})
                      </strong>
                    </p>
                  </div>

                  <div className="text-right tabular-nums">
                    <p className="text-base font-extrabold text-[#18181B]">
                      ₹{Number(order.total_amount).toLocaleString('en-IN')}
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      {Number(order.delivery_fee) === 0
                        ? 'Free Delivery'
                        : `Incl. ₹${Number(order.delivery_fee)} delivery`}
                    </p>
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  <div className="divide-y divide-zinc-100 text-sm">
                    {(order.order_items ?? []).map((item) => (
                      <div key={item.id} className="py-2 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium text-[#18181B] truncate">{item.product_name}</p>
                          <p className="text-xs text-zinc-500 font-mono">
                            {item.sku} · Qty {item.quantity} × ₹{Number(item.unit_price).toLocaleString('en-IN')}
                          </p>
                        </div>
                        <span className="font-semibold tabular-nums shrink-0">
                          ₹{Number(item.line_total).toLocaleString('en-IN')}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Live Shipment & Courier Tracking */}
                  {(activeShipment || events.length > 0 || activeStepIdx >= 0 || isException) && (
                    <div className="rounded-xl border border-zinc-200 bg-[#FAFAF8] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#18181B]">
                          <Truck className="w-4 h-4 text-[#EA580C]" />
                          <span>Shipment Tracking</span>
                        </div>
                        {trackingUrl && (
                          <a
                            href={trackingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs font-semibold text-[#EA580C] hover:underline inline-flex items-center gap-1"
                          >
                            <span>Courier Tracking</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>

                      {activeShipment && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-zinc-700">
                          <div>
                            <span className="text-zinc-500">Courier:</span>{' '}
                            <strong className="text-[#18181B]">
                              {activeShipment.courier_name || 'Assigned upon dispatch'}
                            </strong>
                          </div>
                          <div>
                            <span className="text-zinc-500">AWB:</span>{' '}
                            <strong className="font-mono text-[#18181B]">
                              {activeShipment.awb_code || 'Pending AWB'}
                            </strong>
                          </div>
                          <div>
                            <span className="text-zinc-500">Status:</span>{' '}
                            <strong className="text-[#EA580C]">
                              {formatMilestoneLabel(activeShipment.status)}
                            </strong>
                          </div>
                        </div>
                      )}

                      {activeShipment?.estimated_delivery_date && (
                        <p className="text-xs text-zinc-600 flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-zinc-500" />
                          <span>
                            Estimated Delivery:{' '}
                            <strong className="text-[#18181B]">
                              {new Date(activeShipment.estimated_delivery_date).toLocaleDateString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </strong>
                          </span>
                        </p>
                      )}

                      {!isException && (
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                          {TRACKING_STEPS.map((step, idx) => {
                            const reached = activeStepIdx >= idx;
                            return (
                              <div
                                key={step.key}
                                className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 ${
                                  reached
                                    ? 'bg-white border-emerald-300 text-emerald-800'
                                    : 'bg-zinc-100/70 border-zinc-200 text-zinc-400'
                                }`}
                              >
                                <CheckCircle2
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    reached ? 'text-emerald-600' : 'text-zinc-300'
                                  }`}
                                />
                                <span className="truncate">{step.label}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {events.length > 0 && (
                        <div className="pt-2 border-t border-zinc-200 space-y-2">
                          {events.slice(0, 6).map((ev) => (
                            <div
                              key={ev.id}
                              className="flex items-start justify-between gap-3 text-xs text-zinc-600"
                            >
                              <div className="min-w-0">
                                <span className="font-semibold text-[#18181B]">
                                  {formatMilestoneLabel(ev.event_status)}
                                </span>
                                {ev.location ? ` · ${ev.location}` : ''}
                                {ev.description ? ` — ${ev.description}` : ''}
                              </div>
                              <span className="text-[11px] text-zinc-400 shrink-0 tabular-nums">
                                {new Date(ev.event_time).toLocaleString('en-IN', {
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

                  <div className="pt-3 border-t border-zinc-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-zinc-600">
                    <div className="flex items-start gap-2">
                      <MapPin className="w-4 h-4 text-[#EA580C] shrink-0 mt-0.5" />
                      <span>
                        {order.address_snapshot.full_name}, {order.address_snapshot.address_line1},{' '}
                        {order.address_snapshot.city} —{' '}
                        <span className="font-mono font-semibold">{order.address_snapshot.pincode}</span>
                      </span>
                    </div>

                    {order.status === 'new' && (
                      <div className="shrink-0">
                        {confirmCancelId === order.id ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={cancellingId === order.id}
                              onClick={async () => {
                                setError(null);
                                setCancellingId(order.id);
                                try {
                                  await onCancelOrder(order.id);
                                  setConfirmCancelId(null);
                                } catch (err: any) {
                                  setError(err?.message || 'Unable to cancel order.');
                                } finally {
                                  setCancellingId(null);
                                }
                              }}
                              className="min-h-[36px] px-3 rounded-lg bg-red-600 text-white font-semibold cursor-pointer"
                            >
                              {cancellingId === order.id ? 'Cancelling...' : 'Confirm Cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelId(null)}
                              className="min-h-[36px] px-3 rounded-lg border border-zinc-300 text-zinc-700 cursor-pointer"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(order.id)}
                            className="min-h-[36px] px-3 rounded-lg border border-red-200 text-red-700 font-semibold hover:bg-red-50 cursor-pointer"
                          >
                            Cancel Order
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

