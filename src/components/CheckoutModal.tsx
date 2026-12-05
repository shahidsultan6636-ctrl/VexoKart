import React, { useEffect, useState } from 'react';
import {
  X,
  MapPin,
  Plus,
  CreditCard,
  Banknote,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Package,
  RefreshCw,
} from 'lucide-react';
import type {
  CartSummary,
  CustomerAddress,
  OrderRecord,
  UserProfile,
} from '../types/vexokart';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: any) => void) => void;
    };
  }
}

interface CheckoutModalProps {
  isOpen: boolean;
  accessToken: string;
  profile: UserProfile;
  addresses: CustomerAddress[];
  cart: CartSummary;
  onClose: () => void;
  onAddressesRefresh: (addresses: CustomerAddress[]) => void;
  onOrderConfirmed: (order: OrderRecord) => void;
  onPaymentFailed?: () => void;
  onViewOrders: () => void;
}

export function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(true), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  isOpen,
  accessToken,
  profile,
  addresses,
  cart,
  onClose,
  onAddressesRefresh,
  onOrderConfirmed,
  onPaymentFailed,
  onViewOrders,
}) => {
  const defaultAddr = addresses.find((a) => a.is_default) || addresses[0] || null;
  const [selectedAddressId, setSelectedAddressId] = useState<string>(defaultAddr?.id || '');
  const [paymentMethod, setPaymentMethod] = useState<'cod' | 'razorpay'>(
    cart.cod_enabled ? 'cod' : 'razorpay'
  );
  const [notes, setNotes] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  // Inline new address creation
  const [showNewAddr, setShowNewAddr] = useState(addresses.length === 0);
  const [addrLabel, setAddrLabel] = useState<'Home' | 'Work' | 'Other'>('Home');
  const [addrName, setAddrName] = useState(profile.full_name || '');
  const [addrPhone, setAddrPhone] = useState(profile.phone || '');
  const [addrLine1, setAddrLine1] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('');
  const [addrPincode, setAddrPincode] = useState('');
  const [savingAddr, setSavingAddr] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<OrderRecord | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<{
    orderId: string;
    orderNumber: string;
  } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setConfirmedOrder(null);
      setFailedAttempt(null);
      setError(null);
      setIdempotencyKey(crypto.randomUUID());
      const def = addresses.find((a) => a.is_default) || addresses[0];
      if (def) setSelectedAddressId(def.id);
      setShowNewAddr(addresses.length === 0);
    }
  }, [isOpen, addresses]);

  if (!isOpen) return null;

  const handleSaveInlineAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAddr(true);
    setError(null);
    try {
      const res = await fetch('/api/addresses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          label: addrLabel,
          fullName: addrName,
          phone: addrPhone,
          addressLine1: addrLine1,
          city: addrCity,
          state: addrState,
          pincode: addrPincode,
          isDefault: addresses.length === 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to save delivery address.');
        return;
      }

      const listRes = await fetch('/api/addresses', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const listData = await listRes.json();
      const updatedList = listData.addresses || [];
      onAddressesRefresh(updatedList);
      if (data.address?.id) setSelectedAddressId(data.address.id);
      setShowNewAddr(false);
    } catch {
      setError('Network error saving address.');
    } finally {
      setSavingAddr(false);
    }
  };

  const launchRazorpayCheckout = async (checkoutInit: {
    orderId: string;
    orderNumber: string;
    razorpayOrderId: string;
    amountPaise: number;
    currency: string;
    keyId: string;
  }) => {
    const loaded = await loadRazorpayScript();
    if (!loaded || !window.Razorpay) {
      setError('Unable to load Razorpay Checkout script. Check your internet connection.');
      setSubmitting(false);
      return;
    }

    let handled = false;

    const markFailureOnServer = async (params: {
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
            orderId: checkoutInit.orderId,
            razorpayOrderId: checkoutInit.razorpayOrderId,
            razorpayPaymentId: params.razorpayPaymentId,
            cancelled: params.cancelled,
            reason: params.reason,
          }),
        });
        if (onPaymentFailed) onPaymentFailed();
      } catch {
        // Non-fatal
      }
    };

    const rzp = new window.Razorpay({
      key: checkoutInit.keyId,
      amount: checkoutInit.amountPaise,
      currency: checkoutInit.currency,
      name: 'VexoKart',
      description: `Order ${checkoutInit.orderNumber}`,
      order_id: checkoutInit.razorpayOrderId,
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
          await markFailureOnServer({
            cancelled: true,
            reason: 'Payment checkout window closed before completing payment.',
          });
          setFailedAttempt({
            orderId: checkoutInit.orderId,
            orderNumber: checkoutInit.orderNumber,
          });
          setError(
            `Payment was cancelled for Order ${checkoutInit.orderNumber}. You can retry payment now or complete it later from Order History.`
          );
          setSubmitting(false);
        },
      },
      handler: async (response: any) => {
        handled = true;
        setSubmitting(true);
        setError(null);
        try {
          const verifyRes = await fetch('/api/checkout/razorpay/verify', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            }),
          });
          const verifyData = await verifyRes.json();
          if (!verifyRes.ok) {
            setFailedAttempt({
              orderId: checkoutInit.orderId,
              orderNumber: checkoutInit.orderNumber,
            });
            setError(verifyData.error || 'Payment verification failed on server.');
          } else {
            setFailedAttempt(null);
            setConfirmedOrder(verifyData.order);
            onOrderConfirmed(verifyData.order);
          }
        } catch {
          setFailedAttempt({
            orderId: checkoutInit.orderId,
            orderNumber: checkoutInit.orderNumber,
          });
          setError('Network error verifying Razorpay payment.');
        } finally {
          setSubmitting(false);
        }
      },
    });

    rzp.on('payment.failed', async (resp: any) => {
      handled = true;
      const desc =
        resp?.error?.description ||
        resp?.error?.reason ||
        'Payment failed at Razorpay gateway.';
      await markFailureOnServer({
        cancelled: false,
        razorpayPaymentId: resp?.error?.metadata?.payment_id,
        reason: desc,
      });
      setFailedAttempt({
        orderId: checkoutInit.orderId,
        orderNumber: checkoutInit.orderNumber,
      });
      setError(`${desc} You can retry payment right away.`);
      setSubmitting(false);
    });

    rzp.open();
    setSubmitting(false);
  };

  const handlePlaceOrder = async () => {
    setError(null);
    if (!selectedAddressId && !failedAttempt) {
      setError('Please select or add a delivery address.');
      return;
    }

    setSubmitting(true);

    try {
      if (paymentMethod === 'cod') {
        const res = await fetch('/api/checkout/cod', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            addressId: selectedAddressId,
            couponCode: cart.coupon?.code || '',
            notes,
            idempotencyKey,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Could not place COD order.');
          setSubmitting(false);
          return;
        }
        setConfirmedOrder(data.order);
        onOrderConfirmed(data.order);
        setSubmitting(false);
        return;
      }

      // If retrying an unpaid Razorpay order created in this modal session, reuse same order safely
      if (failedAttempt) {
        const retryRes = await fetch(`/api/orders/${failedAttempt.orderId}/retry-payment`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const retryData = await retryRes.json();
        if (!retryRes.ok) {
          setError(retryData.error || 'Unable to restart Razorpay payment.');
          setSubmitting(false);
          return;
        }
        await launchRazorpayCheckout(retryData);
        return;
      }

      // Fresh Razorpay Checkout: Server-side Order Creation + Strict Signature & API Verification
      const createRes = await fetch('/api/checkout/razorpay/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          addressId: selectedAddressId,
          couponCode: cart.coupon?.code || '',
          notes,
          idempotencyKey,
        }),
      });
      const createData = await createRes.json();
      if (!createRes.ok) {
        setError(createData.error || 'Unable to initiate Razorpay payment.');
        setSubmitting(false);
        return;
      }

      await launchRazorpayCheckout(createData);
    } catch {
      setError('Network error during checkout. Please try again.');
      setSubmitting(false);
    }
  };

  const confirmedPayment = confirmedOrder?.payments?.[0] || null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkout-title"
    >
      <div className="w-full sm:max-w-3xl max-h-[94vh] bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-zinc-200">
          <div>
            <p className="text-xs font-semibold text-[#EA580C]">
              {confirmedOrder ? 'Order Confirmed' : 'Secure Checkout'}
            </p>
            <h2 id="checkout-title" className="font-display text-lg font-bold text-[#18181B]">
              {confirmedOrder ? `Order ${confirmedOrder.order_number}` : 'Complete Your VexoKart Order'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            aria-label="Close checkout"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
          {confirmedOrder ? (
            /* ORDER CONFIRMATION PAGE */
            <div className="space-y-6">
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 flex items-start gap-3.5">
                <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="font-display text-lg font-bold text-[#18181B]">
                    {confirmedOrder.payment_method === 'razorpay'
                      ? 'Payment Verified & Order Confirmed!'
                      : 'Thank you! Your COD order is placed.'}
                  </h3>
                  <p className="text-xs sm:text-sm text-zinc-700">
                    Order <strong className="font-mono">{confirmedOrder.order_number}</strong> ·{' '}
                    {confirmedOrder.payment_method === 'cod'
                      ? `Cash on Delivery (₹${Number(confirmedOrder.total_amount).toLocaleString('en-IN')} payable upon delivery)`
                      : `Paid via ${confirmedPayment?.method_detail || 'Razorpay'} (Verified)`}
                  </p>
                  {confirmedPayment?.provider_payment_id && (
                    <p className="text-xs font-mono text-emerald-900">
                      Transaction ID: {confirmedPayment.provider_payment_id}
                    </p>
                  )}
                  {confirmedOrder.gst_invoice && confirmedOrder.gst_invoice.customer_downloadable && (
                    <p className="text-xs font-mono text-emerald-900">
                      GST Tax Invoice: {confirmedOrder.gst_invoice.invoice_number} (Downloadable in My Orders)
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-zinc-200 p-4 space-y-1.5">
                  <p className="text-xs font-semibold text-zinc-500">Delivering To</p>
                  <p className="text-sm font-bold text-[#18181B]">
                    {confirmedOrder.address_snapshot.full_name}
                  </p>
                  <p className="text-xs text-zinc-600 leading-relaxed">
                    {confirmedOrder.address_snapshot.address_line1}
                    {confirmedOrder.address_snapshot.address_line2
                      ? `, ${confirmedOrder.address_snapshot.address_line2}`
                      : ''}
                    <br />
                    {confirmedOrder.address_snapshot.city}, {confirmedOrder.address_snapshot.state} —{' '}
                    <span className="font-mono font-semibold">
                      {confirmedOrder.address_snapshot.pincode}
                    </span>
                    <br />
                    Phone: <span className="font-mono">+91 {confirmedOrder.address_snapshot.phone}</span>
                  </p>
                </div>

                <div className="rounded-2xl border border-zinc-200 p-4 space-y-1.5 tabular-nums text-xs">
                  <p className="font-semibold text-zinc-500">Payment Summary</p>
                  <div className="flex justify-between text-zinc-700">
                    <span>Payment Method</span>
                    <strong className="uppercase">{confirmedOrder.payment_method}</strong>
                  </div>
                  <div className="flex justify-between text-zinc-700">
                    <span>Payment Status</span>
                    <strong className="uppercase text-emerald-700">
                      {confirmedOrder.payment_method === 'cod' && confirmedOrder.payment_status === 'pending'
                        ? 'COD Pending'
                        : confirmedOrder.payment_status}
                    </strong>
                  </div>
                  <div className="flex justify-between text-zinc-700">
                    <span>Subtotal</span>
                    <span>₹{Number(confirmedOrder.subtotal).toLocaleString('en-IN')}</span>
                  </div>
                  {Number(confirmedOrder.discount_amount) > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount ({confirmedOrder.coupon_code})</span>
                      <span>−₹{Number(confirmedOrder.discount_amount).toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-zinc-700">
                    <span>Delivery Fee</span>
                    <span>
                      {Number(confirmedOrder.delivery_fee) === 0
                        ? 'FREE'
                        : `₹${Number(confirmedOrder.delivery_fee).toLocaleString('en-IN')}`}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-bold text-[#18181B] pt-1.5 border-t border-zinc-200">
                    <span>Total Amount</span>
                    <span>₹{Number(confirmedOrder.total_amount).toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-200 divide-y divide-zinc-100">
                {(confirmedOrder.order_items ?? []).map((item) => (
                  <div key={item.id} className="p-4 flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#18181B] truncate">{item.product_name}</p>
                      <p className="text-xs text-zinc-500 font-mono">
                        {item.sku} · Qty {item.quantity}
                      </p>
                    </div>
                    <span className="font-bold tabular-nums shrink-0">
                      ₹{Number(item.line_total).toLocaleString('en-IN')}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onViewOrders();
                  }}
                  className="flex-1 min-h-[48px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
                >
                  View Order History
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[48px] px-5 rounded-xl border border-zinc-300 bg-white text-[#18181B] font-semibold text-sm cursor-pointer"
                >
                  Continue Shopping
                </button>
              </div>
            </div>
          ) : (
            /* CHECKOUT STEPS */
            <div className="space-y-6">
              {/* Step 1: Customer Details */}
              <div className="rounded-2xl border border-zinc-200 p-4 bg-[#FAFAF8]">
                <p className="text-xs font-semibold text-zinc-500">1. Customer Details</p>
                <p className="text-sm font-bold text-[#18181B] mt-1">{profile.full_name}</p>
                <p className="text-xs text-zinc-600">
                  {profile.email}
                  {profile.phone ? ` · +91 ${profile.phone}` : ''}
                </p>
              </div>

              {/* Step 2: Delivery Address Selection */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-[#EA580C]" />
                    <h3 className="font-display text-sm font-bold text-[#18181B]">
                      2. Select Delivery Address
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowNewAddr((v) => !v)}
                    className="min-h-[36px] px-3 rounded-lg border border-zinc-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showNewAddr ? 'Cancel' : 'Add New'}</span>
                  </button>
                </div>

                {showNewAddr && (
                  <form
                    onSubmit={handleSaveInlineAddress}
                    className="p-4 rounded-2xl bg-[#FAFAF8] border border-zinc-200 space-y-3"
                  >
                    <div className="flex gap-2">
                      {(['Home', 'Work', 'Other'] as const).map((lbl) => (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() => setAddrLabel(lbl)}
                          className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                            addrLabel === lbl
                              ? 'bg-[#18181B] text-white border-[#18181B]'
                              : 'bg-white text-zinc-700 border-zinc-300'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        required
                        value={addrName}
                        onChange={(e) => setAddrName(e.target.value)}
                        placeholder="Recipient Name"
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                      />
                      <input
                        type="tel"
                        required
                        maxLength={10}
                        inputMode="numeric"
                        value={addrPhone}
                        onChange={(e) => setAddrPhone(e.target.value.replace(/\D/g, ''))}
                        placeholder="10-digit Mobile"
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white font-mono text-sm"
                      />
                    </div>
                    <input
                      type="text"
                      required
                      value={addrLine1}
                      onChange={(e) => setAddrLine1(e.target.value)}
                      placeholder="House / Flat / Street Address"
                      className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        required
                        value={addrCity}
                        onChange={(e) => setAddrCity(e.target.value)}
                        placeholder="City"
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                      />
                      <input
                        type="text"
                        required
                        value={addrState}
                        onChange={(e) => setAddrState(e.target.value)}
                        placeholder="State"
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                      />
                      <input
                        type="text"
                        required
                        maxLength={6}
                        inputMode="numeric"
                        value={addrPincode}
                        onChange={(e) => setAddrPincode(e.target.value.replace(/\D/g, ''))}
                        placeholder="Pincode"
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white font-mono text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingAddr}
                      className="min-h-[44px] px-5 rounded-xl bg-[#18181B] text-white text-xs font-semibold cursor-pointer"
                    >
                      {savingAddr ? 'Saving...' : 'Save & Use This Address'}
                    </button>
                  </form>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {addresses.map((addr) => {
                    const selected = selectedAddressId === addr.id;
                    return (
                      <button
                        key={addr.id}
                        type="button"
                        onClick={() => setSelectedAddressId(addr.id)}
                        className={`text-left p-4 rounded-2xl border transition-colors cursor-pointer ${
                          selected
                            ? 'border-[#18181B] bg-[#F5C518]/10'
                            : 'border-zinc-200 bg-white hover:border-zinc-400'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-bold text-[#18181B]">{addr.label}</span>
                          {selected && <span className="font-semibold text-[#EA580C]">Selected</span>}
                        </div>
                        <p className="text-sm font-semibold text-[#18181B]">{addr.full_name}</p>
                        <p className="text-xs text-zinc-600 mt-0.5 leading-relaxed">
                          {addr.address_line1}, {addr.city}, {addr.state} —{' '}
                          <span className="font-mono font-semibold">{addr.pincode}</span>
                        </p>
                        <p className="text-xs font-mono text-zinc-500 mt-1">+91 {addr.phone}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 3: Product Summary & Charges */}
              <div className="rounded-2xl border border-zinc-200 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Package className="w-4 h-4 text-[#EA580C]" />
                  <h3 className="font-display text-sm font-bold text-[#18181B]">
                    3. Order Summary ({cart.item_count} items)
                  </h3>
                </div>
                <div className="divide-y divide-zinc-100 text-xs">
                  {cart.items.map((item) => (
                    <div key={item.id} className="py-2 flex justify-between gap-3">
                      <span className="text-zinc-700 truncate">
                        {item.product_name} × {item.quantity}
                      </span>
                      <span className="font-semibold tabular-nums shrink-0">
                        ₹{item.line_total.toLocaleString('en-IN')}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="pt-2 border-t border-zinc-200 space-y-1 text-xs tabular-nums">
                  <div className="flex justify-between text-zinc-600">
                    <span>Subtotal</span>
                    <span>₹{cart.subtotal.toLocaleString('en-IN')}</span>
                  </div>
                  {cart.discount_amount > 0 && (
                    <div className="flex justify-between text-emerald-700 font-medium">
                      <span>Coupon ({cart.coupon?.code})</span>
                      <span>−₹{cart.discount_amount.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-zinc-600">
                    <span>Delivery Fee</span>
                    <span>
                      {cart.delivery_fee === 0
                        ? 'FREE'
                        : `₹${cart.delivery_fee.toLocaleString('en-IN')}`}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-extrabold text-[#18181B] pt-1">
                    <span>Payable Total</span>
                    <span>₹{cart.total_amount.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </div>

              {/* Step 4: Payment Method */}
              <div className="space-y-3">
                <h3 className="font-display text-sm font-bold text-[#18181B]">
                  4. Payment Method
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={!cart.cod_enabled || Boolean(failedAttempt)}
                    onClick={() => setPaymentMethod('cod')}
                    className={`p-4 rounded-2xl border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                      paymentMethod === 'cod'
                        ? 'border-[#18181B] bg-[#F5C518]/15'
                        : 'border-zinc-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-display text-sm font-bold text-[#18181B]">
                      <Banknote className="w-4 h-4 text-[#EA580C]" />
                      <span>Cash on Delivery (COD)</span>
                    </div>
                    <p className="text-xs text-zinc-600 mt-1">
                      {cart.cod_enabled
                        ? `Pay ₹${cart.total_amount.toLocaleString('en-IN')} cash or UPI at doorstep.`
                        : 'Currently disabled by store settings.'}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPaymentMethod('razorpay')}
                    className={`p-4 rounded-2xl border text-left transition-colors cursor-pointer ${
                      paymentMethod === 'razorpay'
                        ? 'border-[#18181B] bg-[#F5C518]/15'
                        : 'border-zinc-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-display text-sm font-bold text-[#18181B]">
                        <CreditCard className="w-4 h-4 text-[#EA580C]" />
                        <span>Razorpay Online</span>
                      </div>
                      {cart.razorpay_configured && cart.razorpay_mode === 'test' && (
                        <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px] font-bold">
                          TEST MODE
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-600 mt-1">
                      {cart.razorpay_configured && cart.online_payment_enabled
                        ? 'UPI, Cards & NetBanking with server verification.'
                        : !cart.razorpay_configured
                        ? 'Add RAZORPAY_KEY_ID & SECRET in Secrets.'
                        : 'Enable Online Payments in Admin Store Settings.'}
                    </p>
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="order-notes" className="block text-xs font-medium text-zinc-700 mb-1">
                  Delivery Instructions (Optional)
                </label>
                <input
                  id="order-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Call before arriving, leave at security gate"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-300 text-sm"
                />
              </div>

              {error && (
                <div className="rounded-xl p-3.5 bg-red-50 border border-red-200 space-y-2">
                  <div className="flex items-start gap-2 text-xs text-red-700">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                  {failedAttempt && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={handlePlaceOrder}
                        className="min-h-[36px] px-3.5 rounded-lg bg-[#18181B] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Retry Razorpay Payment</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onViewOrders();
                        }}
                        className="min-h-[36px] px-3 rounded-lg border border-red-200 bg-white text-red-800 text-xs font-semibold cursor-pointer"
                      >
                        View Order {failedAttempt.orderNumber}
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  Prices, coupon discounts, inventory, and payment signatures are strictly verified on the server.
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Place Order CTA */}
        {!confirmedOrder && (
          <div className="border-t border-zinc-200 bg-[#FAFAF8] p-5 pb-safe">
            <button
              type="button"
              disabled={submitting || (!selectedAddressId && !failedAttempt)}
              onClick={handlePlaceOrder}
              className="w-full min-h-[48px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm transition-colors disabled:opacity-50 cursor-pointer tabular-nums"
            >
              {submitting
                ? 'Verifying with Server...'
                : failedAttempt
                ? `Retry Razorpay Payment (${failedAttempt.orderNumber}) · ₹${cart.total_amount.toLocaleString('en-IN')}`
                : paymentMethod === 'cod'
                ? `Place COD Order · ₹${cart.total_amount.toLocaleString('en-IN')}`
                : `Pay Securely with Razorpay · ₹${cart.total_amount.toLocaleString('en-IN')}`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
