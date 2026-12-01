import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Home,
  LayoutGrid,
  Heart,
  Package,
  User,
  Search,
  MapPin,
  ShoppingBag,
  ArrowLeft,
  Shield,
} from 'lucide-react';
import { VexoLogo } from './components/VexoLogo';
import { StorefrontHome } from './components/StorefrontHome';
import { CategoryVisual } from './components/CategoryVisual';
import { ProductCard } from './components/ProductCard';
import { ProductDetailModal } from './components/ProductDetailModal';
import { PincodeModal } from './components/PincodeModal';
import { SetupGuideModal } from './components/SetupGuideModal';
import { AccountView } from './components/AccountView';
import { AdminDashboard } from './components/AdminDashboard';
import { CartDrawer } from './components/CartDrawer';
import { CheckoutModal } from './components/CheckoutModal';
import { OrdersView } from './components/OrdersView';
import type {
  AppTab,
  CartSummary,
  CategoryItem,
  CustomerAddress,
  IntegrationStatus,
  OrderRecord,
  StoreSettingsPublic,
  StorefrontBootstrap,
  StorefrontProduct,
  UserProfile,
  WishlistEntry,
} from './types/vexokart';

const FALLBACK_SETTINGS: StoreSettingsPublic = {
  store_name: 'VexoKart',
  tagline: 'Shop Online, Shop Smart.',
  delivery_fee: 49,
  free_delivery_threshold: 499,
  cod_enabled: true,
  online_payment_enabled: false,
  support_phone: null,
  support_email: null,
};

const FALLBACK_STATUS: IntegrationStatus = {
  supabaseConfigured: false,
  supabaseSchemaReady: false,
  storageBucketReady: false,
  razorpayConfigured: false,
  shiprocketConfigured: false,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [selectedCategorySlug, setSelectedCategorySlug] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Storefront data
  const [settings, setSettings] = useState<StoreSettingsPublic>(FALLBACK_SETTINGS);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [products, setProducts] = useState<StorefrontProduct[]>([]);
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus>(FALLBACK_STATUS);
  const [loadingStorefront, setLoadingStorefront] = useState(true);

  // Location & Modals
  const [pincode, setPincode] = useState('');
  const [pincodeZone, setPincodeZone] = useState('');
  const [isPincodeOpen, setIsPincodeOpen] = useState(false);
  const [isSetupOpen, setIsSetupOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<StorefrontProduct | null>(null);

  // Auth state held strictly in React memory (never localStorage)
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [wishlistItems, setWishlistItems] = useState<WishlistEntry[]>([]);

  // Phase 3: Persistent Cart, Checkout & Orders
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [appliedCoupon, setAppliedCoupon] = useState('');
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [cartLoading, setCartLoading] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [pendingCartAdd, setPendingCartAdd] = useState<{
    productId: string;
    productName: string;
    quantity: number;
    variantId?: string | null;
  } | null>(null);

  const fetchStorefront = useCallback(async () => {
    try {
      const res = await fetch('/api/storefront');
      const data: StorefrontBootstrap = await res.json();
      if (data.settings) setSettings(data.settings);
      if (Array.isArray(data.categories)) setCategories(data.categories);
      if (Array.isArray(data.products)) setProducts(data.products);
      if (data.integrationStatus) setIntegrationStatus(data.integrationStatus);
    } catch {
      // Keep safe defaults
    } finally {
      setLoadingStorefront(false);
    }
  }, []);

  useEffect(() => {
    fetchStorefront();
  }, [fetchStorefront]);

  const fetchCart = useCallback(async (token: string, couponCode = '') => {
    try {
      const qs = couponCode ? `?coupon=${encodeURIComponent(couponCode)}` : '';
      const res = await fetch(`/api/cart${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.cart) setCart(data.cart);
        if (data.couponError) setCartError(data.couponError);
      }
    } catch {
      // Ignore transient cart errors
    }
  }, []);

  const fetchOrders = useCallback(async (token: string) => {
    setOrdersLoading(true);
    try {
      const res = await fetch('/api/orders', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setOrders(data.orders || []);
      }
    } catch {
      // Ignore transient errors
    } finally {
      setOrdersLoading(false);
    }
  }, []);

  const fetchWishlist = useCallback(async (token: string) => {
    try {
      const res = await fetch('/api/wishlist', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setWishlistItems(data.items || []);
      }
    } catch {
      // Ignore transient errors
    }
  }, []);

  const loadAccountExtras = useCallback(
    async (token: string) => {
      try {
        const [addrRes, wishRes, cartRes, ordRes] = await Promise.all([
          fetch('/api/addresses', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/wishlist', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/cart', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/orders', { headers: { Authorization: `Bearer ${token}` } }),
        ]);
        if (addrRes.ok) {
          const addrData = await addrRes.json();
          setAddresses(addrData.addresses || []);
        }
        if (wishRes.ok) {
          const wishData = await wishRes.json();
          setWishlistItems(wishData.items || []);
        }
        if (cartRes.ok) {
          const cartData = await cartRes.json();
          if (cartData.cart) setCart(cartData.cart);
        }
        if (ordRes.ok) {
          const ordData = await ordRes.json();
          setOrders(ordData.orders || []);
        }
      } catch {
        // Ignore transient errors
      }
    },
    []
  );

  const handleAuthSuccess = async (token: string, userProfile: UserProfile) => {
    setAccessToken(token);
    setProfile(userProfile);
    if (userProfile.default_pincode && !pincode) {
      setPincode(userProfile.default_pincode);
    }
    await loadAccountExtras(token);

    if (pendingCartAdd) {
      const toAdd = pendingCartAdd;
      setPendingCartAdd(null);
      setCartLoading(true);
      setCartError(null);
      try {
        const res = await fetch('/api/cart/items', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            productId: toAdd.productId,
            variantId: toAdd.variantId ?? null,
            quantity: toAdd.quantity,
            couponCode: appliedCoupon,
          }),
        });
        const data = await res.json();
        if (data.cart) setCart(data.cart);
        if (!res.ok) setCartError(data.error || 'Could not add item to bag.');
        setIsCartOpen(true);
      } catch {
        setCartError('Network error adding item to bag.');
      } finally {
        setCartLoading(false);
      }
    }
  };

  const handleLogout = async () => {
    if (accessToken) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
      }).catch(() => {});
    }
    setAccessToken(null);
    setProfile(null);
    setAddresses([]);
    setWishlistItems([]);
    setCart(null);
    setAppliedCoupon('');
    setCartError(null);
    setOrders([]);
    setIsCartOpen(false);
    setIsCheckoutOpen(false);
    setPendingCartAdd(null);
    if (activeTab === 'admin') setActiveTab('home');
  };

  const handleToggleWishlist = async (productId: string) => {
    if (!accessToken) {
      setActiveTab('account');
      return;
    }
    const res = await fetch('/api/wishlist/toggle', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ productId }),
    });
    if (res.ok) {
      await fetchWishlist(accessToken);
    }
  };

  const wishlistedIds = useMemo(
    () => new Set(wishlistItems.map((w) => w.product_id)),
    [wishlistItems]
  );

  const handleAddToCart = async (
    product: StorefrontProduct,
    quantity = 1,
    variantId: string | null = null
  ) => {
    if (!accessToken) {
      setPendingCartAdd({
        productId: product.id,
        productName: product.name,
        quantity,
        variantId,
      });
      setActiveTab('account');
      return;
    }

    setCartLoading(true);
    setCartError(null);
    try {
      const res = await fetch('/api/cart/items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          productId: product.id,
          variantId,
          quantity,
          couponCode: appliedCoupon,
        }),
      });
      const data = await res.json();
      if (data.cart) setCart(data.cart);
      if (!res.ok) {
        setCartError(data.error || 'Could not add item to bag.');
      }
      setIsCartOpen(true);
    } catch {
      setCartError('Network error adding item to bag.');
      setIsCartOpen(true);
    } finally {
      setCartLoading(false);
    }
  };

  const handleUpdateCartQty = async (itemId: string, quantity: number) => {
    if (!accessToken) return;
    setCartLoading(true);
    setCartError(null);
    try {
      const res = await fetch(`/api/cart/items/${itemId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ quantity, couponCode: appliedCoupon }),
      });
      const data = await res.json();
      if (data.cart) setCart(data.cart);
      if (!res.ok) {
        setCartError(data.error || 'Unable to update item quantity.');
      }
    } catch {
      setCartError('Network error updating quantity.');
    } finally {
      setCartLoading(false);
    }
  };

  const handleRemoveCartItem = async (itemId: string) => {
    if (!accessToken) return;
    setCartLoading(true);
    setCartError(null);
    try {
      const qs = appliedCoupon ? `?coupon=${encodeURIComponent(appliedCoupon)}` : '';
      const res = await fetch(`/api/cart/items/${itemId}${qs}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await res.json();
      if (data.cart) setCart(data.cart);
      if (!res.ok) setCartError(data.error || 'Unable to remove item.');
    } catch {
      setCartError('Network error removing item.');
    } finally {
      setCartLoading(false);
    }
  };

  const handleMoveCartToWishlist = async (itemId: string, productId: string) => {
    if (!accessToken) return;
    setCartLoading(true);
    setCartError(null);
    try {
      if (!wishlistedIds.has(productId)) {
        await fetch('/api/wishlist/toggle', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ productId }),
        });
      }
      const qs = appliedCoupon ? `?coupon=${encodeURIComponent(appliedCoupon)}` : '';
      const delRes = await fetch(`/api/cart/items/${itemId}${qs}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const delData = await delRes.json();
      if (delData.cart) setCart(delData.cart);
      await fetchWishlist(accessToken);
    } catch {
      setCartError('Unable to move item to wishlist.');
    } finally {
      setCartLoading(false);
    }
  };

  const handleMoveWishlistToCart = async (productId: string) => {
    if (!accessToken) {
      setActiveTab('account');
      return;
    }
    setCartLoading(true);
    setCartError(null);
    try {
      const res = await fetch('/api/cart/from-wishlist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ productId }),
      });
      const data = await res.json();
      if (data.cart) setCart(data.cart);
      if (!res.ok) {
        setCartError(data.error || 'Unable to move item to bag.');
      } else {
        await fetchWishlist(accessToken);
      }
      setIsCartOpen(true);
    } catch {
      setCartError('Network error moving wishlist item to bag.');
      setIsCartOpen(true);
    } finally {
      setCartLoading(false);
    }
  };

  const handleApplyCoupon = async (code: string) => {
    if (!accessToken) return;
    setCartLoading(true);
    setCartError(null);
    try {
      const res = await fetch('/api/cart/apply-coupon', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (data.cart) setCart(data.cart);
      if (!res.ok) {
        setCartError(data.error || 'Invalid coupon code.');
        setAppliedCoupon('');
      } else {
        setAppliedCoupon(data.cart?.coupon?.code || code);
      }
    } catch {
      setCartError('Network error validating coupon.');
    } finally {
      setCartLoading(false);
    }
  };

  const handleRemoveCoupon = async () => {
    setAppliedCoupon('');
    setCartError(null);
    if (accessToken) {
      setCartLoading(true);
      try {
        await fetchCart(accessToken, '');
      } finally {
        setCartLoading(false);
      }
    }
  };

  const handleOrderConfirmed = async (_order: OrderRecord) => {
    setAppliedCoupon('');
    setCartError(null);
    if (accessToken) {
      await Promise.all([
        fetchCart(accessToken, ''),
        fetchOrders(accessToken),
        fetchStorefront(),
      ]);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!accessToken) return;
    const res = await fetch(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to cancel order.');
    }
    await Promise.all([fetchOrders(accessToken), fetchStorefront()]);
  };

  const handleSelectCategory = (slug: string) => {
    setSelectedCategorySlug(slug);
    setActiveTab('categories');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.description && c.description.toLowerCase().includes(q))
    );
  }, [categories, searchQuery]);

  const activeCategory = useMemo(
    () => categories.find((c) => c.slug === selectedCategorySlug) || null,
    [categories, selectedCategorySlug]
  );

  const categoryProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const matchesCat = activeCategory
        ? p.category_id === activeCategory.id ||
          categories.some((sub) => sub.parent_id === activeCategory.id && sub.id === p.category_id)
        : true;
      const matchesSearch = q
        ? p.name.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.keywords.some((k) => k.toLowerCase().includes(q))
        : true;
      return matchesCat && matchesSearch;
    });
  }, [products, activeCategory, categories, searchQuery]);

  const isAdmin = Boolean(profile && (profile.role === 'admin' || profile.role === 'super_admin'));
  const cartItemCount = cart?.item_count ?? 0;

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAF8] text-[#18181B]">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-zinc-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-8">
          <VexoLogo
            size="sm"
            onClick={() => {
              setSelectedCategorySlug(null);
              setActiveTab('home');
            }}
          />

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-600">
            <button
              type="button"
              onClick={() => {
                setSelectedCategorySlug(null);
                setActiveTab('home');
              }}
              className={`hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'home' ? 'text-[#18181B] font-semibold' : ''
              }`}
            >
              Shop
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('categories')}
              className={`hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'categories' ? 'text-[#18181B] font-semibold' : ''
              }`}
            >
              Categories
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('wishlist')}
              className={`hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'wishlist' ? 'text-[#18181B] font-semibold' : ''
              }`}
            >
              Wishlist
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className={`hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'orders' ? 'text-[#18181B] font-semibold' : ''
              }`}
            >
              Orders
            </button>
            {isAdmin ? (
              <button
                type="button"
                onClick={() => setActiveTab('admin')}
                className={`hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1 ${
                  activeTab === 'admin' ? 'text-[#EA580C] font-bold' : 'text-[#EA580C] font-semibold'
                }`}
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Admin</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsSetupOpen(true)}
                className="hover:text-[#18181B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                DB Setup
              </button>
            )}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveTab('admin')}
                className="md:hidden min-h-[40px] px-2.5 rounded-lg bg-[#18181B] text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5 text-[#F5C518]" />
                <span>Admin</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsPincodeOpen(true)}
              className="min-h-[40px] px-2.5 sm:px-3 rounded-lg border border-zinc-200 hover:border-zinc-400 text-xs font-medium text-[#18181B] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              aria-label="Select delivery pincode"
            >
              <MapPin className="w-3.5 h-3.5 text-[#EA580C]" />
              <span className="font-mono">{pincode || 'Pincode'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsCartOpen(true)}
              className="relative min-h-[40px] px-3 rounded-lg border border-zinc-200 hover:border-zinc-400 bg-white text-xs font-semibold text-[#18181B] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              aria-label={`Open shopping bag (${cartItemCount} items)`}
            >
              <ShoppingBag className="w-4 h-4 text-[#EA580C]" />
              <span className="hidden sm:inline">Bag</span>
              {cartItemCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#18181B] text-[#F5C518] font-mono text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {cartItemCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className="hidden sm:inline-flex min-h-[40px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <User className="w-3.5 h-3.5" />
              <span>{profile ? profile.full_name.split(' ')[0] : 'Sign In'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Search Strip */}
      {(activeTab === 'home' || activeTab === 'categories') && (
        <div className="bg-white border-b border-zinc-200/70">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (activeTab === 'home' && e.target.value.trim().length > 0) {
                    setActiveTab('categories');
                  }
                }}
                placeholder="Search products, SKUs, crockery, mugs, storage containers..."
                aria-label="Search VexoKart products and categories"
                className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-zinc-200 bg-[#FAFAF8] text-sm text-[#18181B] placeholder:text-zinc-400 focus:outline-none focus:bg-white focus:border-[#18181B]"
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 pb-24 md:pb-12">
        {loadingStorefront ? (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12 text-sm text-zinc-500">
            Loading VexoKart storefront...
          </div>
        ) : (
          <>
            {activeTab === 'home' && (
              <StorefrontHome
                settings={settings}
                categories={categories}
                products={products}
                wishlistedIds={wishlistedIds}
                integrationStatus={integrationStatus}
                pincode={pincode}
                pincodeZone={pincodeZone}
                onOpenPincode={() => setIsPincodeOpen(true)}
                onSelectCategory={handleSelectCategory}
                onExploreCategories={() => {
                  setSelectedCategorySlug(null);
                  setActiveTab('categories');
                }}
                onOpenProduct={(p) => setSelectedProduct(p)}
                onToggleWishlist={handleToggleWishlist}
                onAddToCart={(p) => handleAddToCart(p, 1, null)}
                onOpenSetup={() => setIsSetupOpen(true)}
                onOpenAccount={() => setActiveTab('account')}
              />
            )}

            {activeTab === 'categories' && (
              <section className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    {activeCategory && (
                      <button
                        type="button"
                        onClick={() => setSelectedCategorySlug(null)}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 cursor-pointer"
                        aria-label="Back to all categories"
                      >
                        <ArrowLeft className="w-4 h-4" />
                      </button>
                    )}
                    <div>
                      <p className="text-xs font-semibold text-[#EA580C]">
                        {activeCategory ? 'Selected Category' : 'All Home & Kitchen Categories'}
                      </p>
                      <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B]">
                        {activeCategory ? activeCategory.name : 'Product Categories'}
                      </h1>
                    </div>
                  </div>
                </div>

                {activeCategory || searchQuery.trim().length > 0 ? (
                  <div className="space-y-6">
                    {activeCategory?.description && (
                      <p className="text-sm text-zinc-600">{activeCategory.description}</p>
                    )}
                    {categoryProducts.length > 0 ? (
                      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                        {categoryProducts.map((product) => (
                          <ProductCard
                            key={product.id}
                            product={product}
                            isWishlisted={wishlistedIds.has(product.id)}
                            onOpenProduct={(p) => setSelectedProduct(p)}
                            onToggleWishlist={handleToggleWishlist}
                            onAddToCart={(p) => handleAddToCart(p, 1, null)}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="bg-white rounded-2xl border border-zinc-200 p-6 space-y-3">
                        <h2 className="font-display text-base font-bold text-[#18181B]">
                          {activeCategory
                            ? `No published products in ${activeCategory.name} yet`
                            : `No products match "${searchQuery}"`}
                        </h2>
                        <p className="text-sm text-zinc-600">
                          {isAdmin
                            ? 'Open the Admin Dashboard to add and publish products into this category.'
                            : 'Check back soon as the store administrator adds new items.'}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {filteredCategories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setSelectedCategorySlug(cat.slug)}
                        className="group text-left bg-white rounded-2xl border border-zinc-200 overflow-hidden hover:border-zinc-400 transition-all cursor-pointer flex flex-col"
                      >
                        <div className="aspect-[4/3] w-full">
                          <CategoryVisual slug={cat.slug} name={cat.name} imageUrl={cat.image_url} />
                        </div>
                        <div className="p-4 space-y-1">
                          <h2 className="font-display text-sm sm:text-base font-semibold text-[#18181B]">
                            {cat.name}
                          </h2>
                          <p className="text-xs text-zinc-500 line-clamp-2">{cat.description}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'wishlist' && (
              <section className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
                <div>
                  <p className="text-xs font-semibold text-[#EA580C]">Saved Items</p>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B]">
                    Your VexoKart Wishlist
                  </h1>
                </div>

                {!profile ? (
                  <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-4">
                    <div className="w-12 h-12 rounded-2xl bg-[#F5C518]/25 flex items-center justify-center mx-auto">
                      <Heart className="w-6 h-6 text-[#EA580C]" />
                    </div>
                    <p className="text-sm text-zinc-600 max-w-md mx-auto">
                      Sign in to your VexoKart customer account to sync saved items across devices.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('account')}
                      className="min-h-[44px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-semibold text-sm cursor-pointer"
                    >
                      Sign In to Sync Wishlist
                    </button>
                  </div>
                ) : wishlistItems.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-3">
                    <Heart className="w-8 h-8 text-zinc-300 mx-auto" />
                    <p className="text-sm text-zinc-600">
                      Your wishlist is empty. Tap the heart icon on any product to save it here.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                    {wishlistItems
                      .filter((w) => w.product)
                      .map((w) => (
                        <ProductCard
                          key={w.id}
                          product={w.product!}
                          isWishlisted={true}
                          onOpenProduct={(p) => setSelectedProduct(p)}
                          onToggleWishlist={handleToggleWishlist}
                          onAddToCart={(p) => handleMoveWishlistToCart(p.id)}
                        />
                      ))}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'orders' && (
              <OrdersView
                isSignedIn={Boolean(accessToken && profile)}
                orders={orders}
                loading={ordersLoading}
                onRefresh={() => {
                  if (accessToken) fetchOrders(accessToken);
                }}
                onCancelOrder={handleCancelOrder}
                onSignIn={() => setActiveTab('account')}
                onShopNow={() => {
                  setSelectedCategorySlug(null);
                  setActiveTab('home');
                }}
              />
            )}

            {activeTab === 'account' && (
              <div className="space-y-4">
                {pendingCartAdd && !accessToken && (
                  <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-6">
                    <div className="rounded-2xl border border-[#F5C518] bg-[#F5C518]/15 p-4 flex items-center justify-between gap-3 text-xs sm:text-sm text-[#18181B]">
                      <span>
                        Sign in or create an account to add <strong>{pendingCartAdd.productName}</strong> to your shopping bag.
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingCartAdd(null)}
                        className="text-xs font-semibold text-zinc-600 hover:underline shrink-0 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}

                <AccountView
                  accessToken={accessToken}
                  profile={profile}
                  addresses={addresses}
                  integrationStatus={integrationStatus}
                  onAuthSuccess={handleAuthSuccess}
                  onProfileUpdated={(updated) => setProfile(updated)}
                  onAddressesChanged={setAddresses}
                  onLogout={handleLogout}
                  onOpenSetup={() => setIsSetupOpen(true)}
                  onOpenAdmin={() => setActiveTab('admin')}
                />
              </div>
            )}

            {activeTab === 'admin' && isAdmin && accessToken && (
              <AdminDashboard
                accessToken={accessToken}
                onCatalogChanged={fetchStorefront}
              />
            )}
          </>
        )}
      </main>

      {/* Clean Company Footer */}
      <footer className="hidden md:block bg-white border-t border-zinc-200 mt-auto">
        <div className="max-w-7xl mx-auto px-6 py-10 grid grid-cols-1 md:grid-cols-3 gap-8 text-sm">
          <div className="space-y-3">
            <VexoLogo size="sm" onClick={() => setActiveTab('home')} />
            <p className="text-xs text-zinc-600 leading-relaxed max-w-xs">
              VexoKart — Shop Online, Shop Smart. Modern Indian home, kitchen, crockery, and dining storefront.
            </p>
          </div>
          <div className="space-y-2">
            <h3 className="font-display font-semibold text-[#18181B]">Storefront</h3>
            <ul className="space-y-1.5 text-xs text-zinc-600">
              <li>
                <button type="button" onClick={() => setActiveTab('home')} className="hover:text-[#18181B] cursor-pointer">
                  Home
                </button>
              </li>
              <li>
                <button type="button" onClick={() => setActiveTab('categories')} className="hover:text-[#18181B] cursor-pointer">
                  All Categories
                </button>
              </li>
              <li>
                <button type="button" onClick={() => setActiveTab('orders')} className="hover:text-[#18181B] cursor-pointer">
                  Order Tracking
                </button>
              </li>
            </ul>
          </div>
          <div className="space-y-2">
            <h3 className="font-display font-semibold text-[#18181B]">Store Architecture</h3>
            <p className="text-xs text-zinc-600">
              Currency: INR (₹) · Supabase Auth &amp; Storage · RLS Verified
            </p>
            <button
              type="button"
              onClick={() => setIsSetupOpen(true)}
              className="text-xs font-semibold text-[#EA580C] hover:underline cursor-pointer"
            >
              Database Setup &amp; SQL Migrations →
            </button>
          </div>
        </div>
        <div className="border-t border-zinc-100 py-4 text-center text-xs text-zinc-500">
          © {new Date().getFullYear()} VexoKart India. All rights reserved.
        </div>
      </footer>

      {/* Fixed Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-zinc-200 pb-safe"
      >
        <div className="grid grid-cols-5 h-[60px]">
          {(
            [
              { id: 'home', label: 'Home', Icon: Home },
              { id: 'categories', label: 'Categories', Icon: LayoutGrid },
              { id: 'wishlist', label: 'Wishlist', Icon: Heart },
              { id: 'orders', label: 'Orders', Icon: Package },
              { id: 'account', label: 'Account', Icon: User },
            ] as const
          ).map(({ id, label, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  if (id === 'home') setSelectedCategorySlug(null);
                  setActiveTab(id);
                }}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                  isActive ? 'text-[#EA580C]' : 'text-zinc-500 hover:text-[#18181B]'
                }`}
                aria-current={isActive ? 'page' : undefined}
              >
                <Icon className="w-5 h-5" strokeWidth={isActive ? 2.25 : 1.75} />
                <span className={`text-[10px] tracking-tight ${isActive ? 'font-bold' : 'font-medium'}`}>
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Modals & Drawers */}
      <ProductDetailModal
        key={selectedProduct?.id ?? 'none'}
        product={selectedProduct}
        isWishlisted={selectedProduct ? wishlistedIds.has(selectedProduct.id) : false}
        onClose={() => setSelectedProduct(null)}
        onToggleWishlist={handleToggleWishlist}
        onAddToCart={handleAddToCart}
      />

      <CartDrawer
        key={`${isCartOpen ? 'open' : 'closed'}-${appliedCoupon}`}
        isOpen={isCartOpen}
        isSignedIn={Boolean(accessToken && profile)}
        cart={cart}
        appliedCouponInput={appliedCoupon}
        loadingAction={cartLoading}
        errorMsg={cartError}
        onClose={() => setIsCartOpen(false)}
        onUpdateQuantity={handleUpdateCartQty}
        onRemoveItem={handleRemoveCartItem}
        onMoveToWishlist={handleMoveCartToWishlist}
        onApplyCoupon={handleApplyCoupon}
        onRemoveCoupon={handleRemoveCoupon}
        onProceedToCheckout={() => {
          setIsCartOpen(false);
          setIsCheckoutOpen(true);
        }}
        onSignInRequest={() => setActiveTab('account')}
      />

      {accessToken && profile && cart && (
        <CheckoutModal
          isOpen={isCheckoutOpen}
          accessToken={accessToken}
          profile={profile}
          addresses={addresses}
          cart={cart}
          onClose={() => setIsCheckoutOpen(false)}
          onAddressesRefresh={setAddresses}
          onOrderConfirmed={handleOrderConfirmed}
          onViewOrders={() => {
            setIsCheckoutOpen(false);
            setActiveTab('orders');
          }}
        />
      )}

      <PincodeModal
        isOpen={isPincodeOpen}
        currentPincode={pincode}
        currentZone={pincodeZone}
        onClose={() => setIsPincodeOpen(false)}
        onSelectPincode={(pin, zone) => {
          setPincode(pin);
          setPincodeZone(zone);
        }}
      />

      <SetupGuideModal
        isOpen={isSetupOpen}
        integrationStatus={integrationStatus}
        onClose={() => setIsSetupOpen(false)}
      />
    </div>
  );
}
