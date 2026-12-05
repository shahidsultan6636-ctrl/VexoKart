import React, { useEffect, useState } from 'react';
import { Tag, Settings, ShoppingBag, Trash2, CheckCircle2, AlertCircle, CreditCard, Image as ImageIcon } from 'lucide-react';
import type { BannerRecord, CouponRecord, OrderRecord, RazorpayMode } from '../types/vexokart';

interface AdminCouponsAndSettingsProps {
  accessToken: string;
  mode: 'coupons' | 'settings' | 'orders';
  onSettingsChanged: () => void;
}

export const AdminCouponsAndSettings: React.FC<AdminCouponsAndSettingsProps> = ({
  accessToken,
  mode,
  onSettingsChanged,
}) => {
  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [banners, setBanners] = useState<BannerRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Coupon form
  const [code, setCode] = useState('');
  const [discountType, setDiscountType] = useState<'percentage' | 'fixed'>('percentage');
  const [discountValue, setDiscountValue] = useState('10');
  const [minOrder, setMinOrder] = useState('299');
  const [maxDiscount, setMaxDiscount] = useState('150');
  const [usageLimit, setUsageLimit] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  // Store settings form
  const [deliveryFee, setDeliveryFee] = useState('49');
  const [freeThreshold, setFreeThreshold] = useState('499');
  const [codEnabled, setCodEnabled] = useState(true);
  const [onlineEnabled, setOnlineEnabled] = useState(false);
  const [supportPhone, setSupportPhone] = useState('');
  const [supportEmail, setSupportEmail] = useState('');
  const [gatewayStatus, setGatewayStatus] = useState<{
    razorpayConfigured: boolean;
    razorpayMode: RazorpayMode;
    maskedKeyId: string | null;
    webhookConfigured: boolean;
  } | null>(null);

  // Banner form
  const [bannerTitle, setBannerTitle] = useState('');
  const [bannerSubtitle, setBannerSubtitle] = useState('');
  const [bannerImageUrl, setBannerImageUrl] = useState('');
  const [bannerTargetUrl, setBannerTargetUrl] = useState('');
  const [bannerPlacement, setBannerPlacement] = useState<'hero' | 'mid' | 'promo'>('hero');
  const [bannerMsg, setBannerMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const loadModeData = async () => {
    setLoading(true);
    setMsg(null);
    try {
      if (mode === 'coupons') {
        const res = await fetch('/api/admin/coupons', { headers });
        const data = await res.json();
        if (Array.isArray(data.coupons)) setCoupons(data.coupons);
      } else if (mode === 'settings') {
        const [settingsRes, gatewayRes, bannersRes] = await Promise.all([
          fetch('/api/admin/store-settings', { headers }),
          fetch('/api/admin/payments/status', { headers }),
          fetch('/api/admin/banners', { headers }),
        ]);
        const data = await settingsRes.json();
        if (data.settings) {
          setDeliveryFee(String(data.settings.delivery_fee ?? 49));
          setFreeThreshold(String(data.settings.free_delivery_threshold ?? 499));
          setCodEnabled(data.settings.cod_enabled !== false);
          setOnlineEnabled(Boolean(data.settings.online_payment_enabled));
          setSupportPhone(data.settings.support_phone || '');
          setSupportEmail(data.settings.support_email || '');
        }
        if (gatewayRes.ok) {
          const gData = await gatewayRes.json();
          setGatewayStatus(gData);
        }
        if (bannersRes.ok) {
          const bData = await bannersRes.json();
          if (Array.isArray(bData.banners)) setBanners(bData.banners);
        }
      } else if (mode === 'orders') {
        const res = await fetch('/api/admin/orders', { headers });
        const data = await res.json();
        if (Array.isArray(data.orders)) setOrders(data.orders);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadModeData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, accessToken]);

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const res = await fetch('/api/admin/coupons', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        code,
        discountType,
        discountValue: Number(discountValue),
        minOrderAmount: Number(minOrder || 0),
        maxDiscountAmount: maxDiscount ? Number(maxDiscount) : null,
        usageLimit: usageLimit ? Number(usageLimit) : null,
        expiresAt: expiresAt || null,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setMsg({ type: 'err', text: data.error || 'Could not create coupon.' });
    } else {
      setCode('');
      setMsg({ type: 'ok', text: `Coupon ${data.coupon.code} created.` });
      await loadModeData();
    }
  };

  const handleToggleCoupon = async (c: CouponRecord) => {
    await fetch(`/api/admin/coupons/${c.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isActive: !c.is_active }),
    });
    await loadModeData();
  };

  const handleDeleteCoupon = async (id: string) => {
    await fetch(`/api/admin/coupons/${id}`, { method: 'DELETE', headers });
    await loadModeData();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const res = await fetch('/api/admin/store-settings', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        deliveryFee: Number(deliveryFee),
        freeDeliveryThreshold: Number(freeThreshold),
        codEnabled,
        onlinePaymentEnabled: onlineEnabled,
        supportPhone,
        supportEmail,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setMsg({ type: 'err', text: data.error || 'Unable to save settings.' });
    } else {
      setMsg({ type: 'ok', text: 'Store delivery & payment settings saved.' });
      onSettingsChanged();
    }
  };

  const handleCreateBanner = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerMsg(null);
    const res = await fetch('/api/admin/banners', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: bannerTitle,
        subtitle: bannerSubtitle || null,
        imageUrl: bannerImageUrl,
        targetUrl: bannerTargetUrl || null,
        placement: bannerPlacement,
        sortOrder: banners.length,
        isActive: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBannerMsg({ type: 'err', text: data.error || 'Could not save banner.' });
    } else {
      setBannerTitle('');
      setBannerSubtitle('');
      setBannerImageUrl('');
      setBannerTargetUrl('');
      setBannerMsg({ type: 'ok', text: `Banner "${data.banner.title}" added to storefront.` });
      await loadModeData();
      onSettingsChanged();
    }
  };

  const handleToggleBanner = async (b: BannerRecord) => {
    await fetch(`/api/admin/banners/${b.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ isActive: !b.is_active }),
    });
    await loadModeData();
    onSettingsChanged();
  };

  const handleDeleteBanner = async (id: string) => {
    await fetch(`/api/admin/banners/${id}`, { method: 'DELETE', headers });
    await loadModeData();
    onSettingsChanged();
  };

  if (mode === 'coupons') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleCreateCoupon}
          className="lg:col-span-5 bg-white rounded-2xl border border-zinc-200 p-5 space-y-4 self-start"
        >
          <div className="flex items-center gap-2">
            <Tag className="w-5 h-5 text-[#EA580C]" />
            <h2 className="font-display text-lg font-bold text-[#18181B]">Create Coupon</h2>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">Coupon Code *</label>
            <input
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s+/g, ''))}
              placeholder="e.g. WELCOME10"
              className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm uppercase"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Discount Type</label>
              <select
                value={discountType}
                onChange={(e) => setDiscountType(e.target.value as 'percentage' | 'fixed')}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
              >
                <option value="percentage">Percentage (%)</option>
                <option value="fixed">Fixed Amount (₹)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                {discountType === 'percentage' ? 'Discount (%)' : 'Discount (₹)'}
              </label>
              <input
                type="number"
                required
                min="1"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Min Order (₹)</label>
              <input
                type="number"
                min="0"
                value={minOrder}
                onChange={(e) => setMinOrder(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Max Discount Cap (₹)</label>
              <input
                type="number"
                min="0"
                value={maxDiscount}
                onChange={(e) => setMaxDiscount(e.target.value)}
                placeholder="Optional"
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Usage Limit</label>
              <input
                type="number"
                min="1"
                value={usageLimit}
                onChange={(e) => setUsageLimit(e.target.value)}
                placeholder="Unlimited"
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Expiry Date</label>
              <input
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-xs"
              />
            </div>
          </div>

          {msg && (
            <p className={`text-xs ${msg.type === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
              {msg.text}
            </p>
          )}

          <button
            type="submit"
            className="w-full min-h-[44px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
          >
            Save Coupon
          </button>
        </form>

        <div className="lg:col-span-7 bg-white rounded-2xl border border-zinc-200 divide-y divide-zinc-100">
          {loading ? (
            <p className="p-6 text-sm text-zinc-500">Loading coupons...</p>
          ) : coupons.length === 0 ? (
            <p className="p-6 text-sm text-zinc-500">No coupons created yet.</p>
          ) : (
            coupons.map((c) => (
              <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="font-mono text-sm font-bold text-[#18181B]">{c.code}</p>
                  <p className="text-xs text-zinc-600 tabular-nums">
                    {c.discount_type === 'percentage'
                      ? `${c.discount_value}% off`
                      : `₹${c.discount_value} flat off`}
                    {' · '}Min ₹{Number(c.min_order_amount).toLocaleString('en-IN')}
                    {' · '}Used {c.used_count}
                    {c.usage_limit ? `/${c.usage_limit}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleToggleCoupon(c)}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                      c.is_active
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-600'
                    }`}
                  >
                    {c.is_active ? 'Active' : 'Paused'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteCoupon(c.id)}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-red-200 text-red-700 cursor-pointer"
                    aria-label={`Delete coupon ${c.code}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  if (mode === 'settings') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSaveSettings}
          className="lg:col-span-6 bg-white rounded-2xl border border-zinc-200 p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center gap-2.5">
            <Settings className="w-5 h-5 text-[#EA580C]" />
            <h2 className="font-display text-lg font-bold text-[#18181B]">
              Delivery Threshold &amp; Payment Settings
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Standard Delivery Fee (₹)
              </label>
              <input
                type="number"
                min="0"
                value={deliveryFee}
                onChange={(e) => setDeliveryFee(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Free Delivery Threshold (₹)
              </label>
              <input
                type="number"
                min="0"
                value={freeThreshold}
                onChange={(e) => setFreeThreshold(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Support Phone</label>
              <input
                type="text"
                value={supportPhone}
                onChange={(e) => setSupportPhone(e.target.value)}
                placeholder="+91 9876543210"
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Support Email</label>
              <input
                type="email"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                placeholder="support@vexokart.in"
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
              />
            </div>
          </div>

          {gatewayStatus && (
            <div className="rounded-xl border border-zinc-200 bg-[#FAFAF8] p-3.5 space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-[#18181B]">
                  <CreditCard className="w-4 h-4 text-[#EA580C]" />
                  <span>Razorpay Gateway Readiness</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md font-bold ${
                    gatewayStatus.razorpayConfigured
                      ? gatewayStatus.razorpayMode === 'test'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-800'
                  }`}
                >
                  {gatewayStatus.razorpayConfigured
                    ? gatewayStatus.razorpayMode === 'test'
                      ? 'Test Mode Ready'
                      : 'Live Mode Active'
                    : 'Keys Not Configured'}
                </span>
              </div>
              <p className="text-zinc-600">
                {gatewayStatus.razorpayConfigured ? (
                  <>
                    Key ID: <span className="font-mono">{gatewayStatus.maskedKeyId}</span> · Webhook Secret:{' '}
                    <strong>{gatewayStatus.webhookConfigured ? 'Configured' : 'Missing'}</strong>
                  </>
                ) : (
                  'Add RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET in AI Studio Secrets. Test Mode uses rzp_test_* keys.'
                )}
              </p>
            </div>
          )}

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 text-sm text-[#18181B]">
              <input
                type="checkbox"
                checked={codEnabled}
                onChange={(e) => setCodEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#18181B]"
              />
              <span>Enable Cash on Delivery (COD)</span>
            </label>
            <label className="flex items-center gap-2.5 text-sm text-[#18181B]">
              <input
                type="checkbox"
                checked={onlineEnabled}
                onChange={(e) => setOnlineEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#18181B]"
              />
              <span>Enable Razorpay Online Payment (Requires RAZORPAY_KEY_ID &amp; SECRET in Secrets)</span>
            </label>
          </div>

          {msg && (
            <div
              className={`flex items-center gap-2 text-xs p-3 rounded-xl border ${
                msg.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {msg.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              <span>{msg.text}</span>
            </div>
          )}

          <button
            type="submit"
            className="min-h-[44px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
          >
            Save Store Settings
          </button>
        </form>

        {/* Storefront Banners Manager */}
        <div className="lg:col-span-6 bg-white rounded-2xl border border-zinc-200 p-5 sm:p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <ImageIcon className="w-5 h-5 text-[#EA580C]" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#18181B]">Homepage Banners</h2>
              <p className="text-xs text-zinc-500">
                Active hero banners automatically display in the homepage carousel.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateBanner} className="space-y-3 border-b border-zinc-100 pb-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">Title *</label>
                <input
                  type="text"
                  required
                  value={bannerTitle}
                  onChange={(e) => setBannerTitle(e.target.value)}
                  placeholder="e.g. Dining & Serveware Edit"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">Placement</label>
                <select
                  value={bannerPlacement}
                  onChange={(e) => setBannerPlacement(e.target.value as 'hero' | 'mid' | 'promo')}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                >
                  <option value="hero">Hero Carousel</option>
                  <option value="mid">Mid-Page Editorial</option>
                  <option value="promo">Promo Strip</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Subtitle</label>
              <input
                type="text"
                value={bannerSubtitle}
                onChange={(e) => setBannerSubtitle(e.target.value)}
                placeholder="Optional short supporting headline"
                className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">Image URL *</label>
                <input
                  type="text"
                  required
                  value={bannerImageUrl}
                  onChange={(e) => setBannerImageUrl(e.target.value)}
                  placeholder="https://... or /src/assets/images/..."
                  className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">Category Slug / URL</label>
                <input
                  type="text"
                  value={bannerTargetUrl}
                  onChange={(e) => setBannerTargetUrl(e.target.value)}
                  placeholder="e.g. crockery"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-300 text-xs font-mono"
                />
              </div>
            </div>

            {bannerMsg && (
              <p className={`text-xs ${bannerMsg.type === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                {bannerMsg.text}
              </p>
            )}

            <button
              type="submit"
              className="min-h-[42px] px-5 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white font-semibold text-xs cursor-pointer"
            >
              Add Homepage Banner
            </button>
          </form>

          <div className="space-y-2.5">
            {banners.length === 0 ? (
              <p className="text-xs text-zinc-500">
                No custom banners configured yet. Curated VexoKart storefront visuals are shown by default.
              </p>
            ) : (
              banners.map((b) => (
                <div
                  key={b.id}
                  className="p-3 rounded-xl border border-zinc-200 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={b.image_url}
                      alt={b.title}
                      referrerPolicy="no-referrer"
                      className="w-14 h-10 rounded-lg object-cover bg-zinc-100 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#18181B] truncate">{b.title}</p>
                      <p className="text-[11px] text-zinc-500 uppercase">{b.placement}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleBanner(b)}
                      className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                        b.is_active
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-zinc-200 bg-zinc-50 text-zinc-600'
                      }`}
                    >
                      {b.is_active ? 'Active' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteBanner(b.id)}
                      className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-red-200 text-red-700 cursor-pointer"
                      aria-label={`Delete banner ${b.title}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  // Orders Overview
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <ShoppingBag className="w-5 h-5 text-[#EA580C]" />
        <h2 className="font-display text-lg font-bold text-[#18181B]">
          Customer Orders ({orders.length})
        </h2>
      </div>
      {loading ? (
        <p className="text-sm text-zinc-500">Loading orders...</p>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-zinc-200 p-6 text-sm text-zinc-500">
          No customer orders placed yet.
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((ord) => (
            <div key={ord.id} className="bg-white rounded-2xl border border-zinc-200 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-sm font-bold text-[#18181B]">
                    {ord.order_number}
                  </span>
                  <span className="mx-2 text-zinc-300">·</span>
                  <span className="text-xs font-semibold uppercase text-[#EA580C]">
                    {ord.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <span className="font-mono text-sm font-extrabold tabular-nums">
                  ₹{Number(ord.total_amount).toLocaleString('en-IN')}
                </span>
              </div>
              <p className="text-xs text-zinc-600">
                Customer: {ord.address_snapshot.full_name} ({ord.address_snapshot.pincode}) · Payment:{' '}
                {ord.payment_method.toUpperCase()} ({ord.payment_status})
                {ord.payments?.[0]?.provider_payment_id
                  ? ` · Txn: ${ord.payments[0].provider_payment_id}`
                  : ''}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
