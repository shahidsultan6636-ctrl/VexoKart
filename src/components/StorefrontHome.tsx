import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  MapPin,
  ShieldCheck,
  Truck,
  RotateCcw,
  IndianRupee,
  SlidersHorizontal,
  Mail,
  Sparkles,
} from 'lucide-react';
import type {
  BannerRecord,
  CategoryItem,
  IntegrationStatus,
  StoreSettingsPublic,
  StorefrontProduct,
} from '../types/vexokart';
import { CategoryVisual } from './CategoryVisual';
import { ProductCard } from './ProductCard';

type CollectionFilter = 'all' | 'featured' | 'new' | 'deals' | 'bestsellers' | 'recommended';
type SortOption = 'featured' | 'newest' | 'price_asc' | 'price_desc' | 'discount';

interface StorefrontHomeProps {
  settings: StoreSettingsPublic;
  categories: CategoryItem[];
  products: StorefrontProduct[];
  banners?: BannerRecord[];
  bestSellerIds?: string[];
  wishlistedIds: Set<string>;
  integrationStatus: IntegrationStatus;
  pincode: string;
  pincodeZone: string;
  searchQuery: string;
  onClearSearch: () => void;
  onOpenPincode: () => void;
  onSelectCategory: (slug: string) => void;
  onExploreCategories: () => void;
  onOpenProduct: (product: StorefrontProduct) => void;
  onToggleWishlist: (productId: string) => void;
  onAddToCart: (product: StorefrontProduct) => void;
  onOpenSetup: () => void;
  onOpenAccount: () => void;
}

interface HeroSlide {
  id: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  targetCategorySlug?: string | null;
}

const DEFAULT_HERO_SLIDES: HeroSlide[] = [
  {
    id: 'slide-dining',
    eyebrow: 'VexoKart Home & Dining',
    title: 'Everyday tableware crafted for modern Indian homes.',
    subtitle:
      'Shop stoneware crockery, serving platters, and dining essentials with transparent INR pricing and GST billing.',
    imageUrl: '/src/assets/images/hero_dining_minimal_1796379548056.jpg',
    imageAlt: 'Minimalist stoneware dinner plates, bowls, and ceramic serveware arranged on a warm table',
    ctaLabel: 'Shop Dining & Crockery',
    targetCategorySlug: 'crockery',
  },
  {
    id: 'slide-storage',
    eyebrow: 'Kitchen Organization',
    title: 'Airtight storage and ceramic mugs for daily rituals.',
    subtitle:
      'Keep pantry staples fresh in borosilicate jars and enjoy morning chai or coffee in durable stoneware.',
    imageUrl: '/src/assets/images/hero_tea_storage_1796379546404.jpg',
    imageAlt: 'Ceramic tea mugs paired with glass storage jars and wooden lids on a clean counter',
    ctaLabel: 'Explore Storage & Mugs',
    targetCategorySlug: 'storage-containers',
  },
  {
    id: 'slide-kitchen',
    eyebrow: 'Shop Online, Shop Smart.',
    title: 'Thoughtful kitchenware built to last.',
    subtitle:
      'Discover curated kitchen tools, serving trays, water bottles, and homeware dispatched across India.',
    imageUrl: '/src/assets/images/hero_kitchen_showcase_1796051979399.jpg',
    imageAlt: 'Bright kitchen counter with ceramic dinnerware, brass serving tray, and glass canisters',
    ctaLabel: 'Browse All Categories',
    targetCategorySlug: null,
  },
];

export const StorefrontHome: React.FC<StorefrontHomeProps> = ({
  settings,
  categories,
  products,
  banners = [],
  bestSellerIds = [],
  wishlistedIds,
  integrationStatus,
  pincode,
  pincodeZone,
  searchQuery,
  onClearSearch,
  onOpenPincode,
  onSelectCategory,
  onExploreCategories,
  onOpenProduct,
  onToggleWishlist,
  onAddToCart,
  onOpenSetup,
  onOpenAccount,
}) => {
  const [activeSlide, setActiveSlide] = useState(0);
  const [collectionTab, setCollectionTab] = useState<CollectionFilter>('all');
  const [selectedFilterCatSlug, setSelectedFilterCatSlug] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortOption>('featured');
  const [visibleCount, setVisibleCount] = useState(8);

  // Newsletter state
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterLoading, setNewsletterLoading] = useState(false);
  const [newsletterStatus, setNewsletterStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const catalogSectionRef = useRef<HTMLElement | null>(null);

  const heroSlides = useMemo<HeroSlide[]>(() => {
    const dbHeroBanners = banners.filter((b) => b.placement === 'hero' && b.is_active && b.image_url);
    if (dbHeroBanners.length > 0) {
      return dbHeroBanners.map((b) => ({
        id: b.id,
        eyebrow: settings.store_name || 'VexoKart',
        title: b.title,
        subtitle: b.subtitle || settings.tagline,
        imageUrl: b.image_url,
        imageAlt: b.title,
        ctaLabel: 'Shop Now',
        targetCategorySlug: b.target_url || null,
      }));
    }
    return DEFAULT_HERO_SLIDES;
  }, [banners, settings.store_name, settings.tagline]);

  const midBanner = useMemo(() => {
    return banners.find((b) => b.placement === 'mid' && b.is_active && b.image_url) || null;
  }, [banners]);

  useEffect(() => {
    if (activeSlide >= heroSlides.length) {
      setActiveSlide(0);
    }
  }, [heroSlides.length, activeSlide]);

  useEffect(() => {
    if (heroSlides.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % heroSlides.length);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [heroSlides.length]);

  const topCategories = useMemo(
    () => categories.filter((c) => !c.parent_id).slice(0, 12),
    [categories]
  );

  // Real derived product subsets (zero fake products)
  const discountedProducts = useMemo(
    () =>
      products
        .filter((p) => p.mrp > p.selling_price)
        .sort((a, b) => (b.discount_percent || 0) - (a.discount_percent || 0)),
    [products]
  );

  const featuredProducts = useMemo(() => products.filter((p) => p.is_featured), [products]);

  const bestSellerSet = useMemo(() => new Set(bestSellerIds), [bestSellerIds]);
  const bestSellerProducts = useMemo(
    () =>
      bestSellerIds
        .map((id) => products.find((p) => p.id === id))
        .filter((p): p is StorefrontProduct => Boolean(p)),
    [bestSellerIds, products]
  );

  const collectionTabs = useMemo(() => {
    const tabs: Array<{ id: CollectionFilter; label: string; count: number }> = [
      { id: 'all', label: 'All Products', count: products.length },
    ];
    if (featuredProducts.length > 0) {
      tabs.push({ id: 'featured', label: 'Featured', count: featuredProducts.length });
    }
    if (bestSellerProducts.length > 0) {
      tabs.push({ id: 'bestsellers', label: 'Best Sellers', count: bestSellerProducts.length });
    }
    tabs.push({ id: 'new', label: 'New Arrivals', count: products.length });
    if (discountedProducts.length > 0) {
      tabs.push({ id: 'deals', label: 'Special Offers', count: discountedProducts.length });
    }
    tabs.push({ id: 'recommended', label: 'Recommended', count: products.length });
    return tabs;
  }, [products.length, featuredProducts.length, bestSellerProducts.length, discountedProducts.length]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    let list = products.filter((p) => {
      if (q) {
        const hit =
          p.name.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.category_name && p.category_name.toLowerCase().includes(q)) ||
          p.keywords.some((k) => k.toLowerCase().includes(q));
        if (!hit) return false;
      }

      if (selectedFilterCatSlug !== 'all') {
        const cat = categories.find((c) => c.slug === selectedFilterCatSlug);
        if (cat) {
          const matchesCat =
            p.category_id === cat.id ||
            categories.some((sub) => sub.parent_id === cat.id && sub.id === p.category_id);
          if (!matchesCat) return false;
        }
      }

      if (collectionTab === 'featured') return p.is_featured;
      if (collectionTab === 'deals') return p.mrp > p.selling_price;
      if (collectionTab === 'bestsellers') return bestSellerSet.has(p.id);
      return true;
    });

    const effectiveSort: SortOption =
      collectionTab === 'new'
        ? 'newest'
        : collectionTab === 'deals' && sortBy === 'featured'
        ? 'discount'
        : sortBy;

    list = [...list].sort((a, b) => {
      if (effectiveSort === 'price_asc') return a.selling_price - b.selling_price;
      if (effectiveSort === 'price_desc') return b.selling_price - a.selling_price;
      if (effectiveSort === 'discount') return (b.discount_percent || 0) - (a.discount_percent || 0);
      if (effectiveSort === 'newest') {
        return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
      }
      if (collectionTab === 'bestsellers') {
        return bestSellerIds.indexOf(a.id) - bestSellerIds.indexOf(b.id);
      }
      if (collectionTab === 'recommended') {
        const aScore = (a.is_featured ? 2 : 0) + (a.stock_quantity > 0 ? 1 : 0);
        const bScore = (b.is_featured ? 2 : 0) + (b.stock_quantity > 0 ? 1 : 0);
        return bScore - aScore;
      }
      return Number(b.is_featured) - Number(a.is_featured);
    });

    return list;
  }, [
    products,
    searchQuery,
    selectedFilterCatSlug,
    categories,
    collectionTab,
    sortBy,
    bestSellerSet,
    bestSellerIds,
  ]);

  const displayedProducts = filteredProducts.slice(0, visibleCount);
  const hasMoreProducts = visibleCount < filteredProducts.length;

  const scrollToCatalog = (nextCollection?: CollectionFilter, nextCatSlug?: string) => {
    if (nextCollection) setCollectionTab(nextCollection);
    if (nextCatSlug !== undefined) setSelectedFilterCatSlug(nextCatSlug);
    setVisibleCount(8);
    catalogSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleHeroCta = (slide: HeroSlide) => {
    if (slide.targetCategorySlug) {
      const cleanSlug = slide.targetCategorySlug.replace(/^\/+|#.*$/g, '');
      if (categories.some((c) => c.slug === cleanSlug)) {
        onSelectCategory(cleanSlug);
        return;
      }
    }
    if (products.length > 0) {
      scrollToCatalog('all', 'all');
    } else {
      onExploreCategories();
    }
  };

  const handleNewsletterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewsletterStatus(null);
    const trimmed = newsletterEmail.trim();
    if (!trimmed) {
      setNewsletterStatus({ type: 'err', text: 'Please enter your email address.' });
      return;
    }

    setNewsletterLoading(true);
    try {
      const res = await fetch('/api/newsletter/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNewsletterStatus({
          type: 'err',
          text: data.error || 'Could not save subscription right now.',
        });
      } else {
        setNewsletterEmail('');
        setNewsletterStatus({
          type: 'ok',
          text: data.message || 'Subscribed to VexoKart updates.',
        });
      }
    } catch {
      setNewsletterStatus({
        type: 'err',
        text: 'Network error while subscribing. Please try again.',
      });
    } finally {
      setNewsletterLoading(false);
    }
  };

  const currentSlide = heroSlides[activeSlide] || heroSlides[0];

  return (
    <div className="space-y-12 sm:space-y-14 pb-10">
      {/* 1. Framed Hero Banner Carousel */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 sm:pt-6">
        <div className="relative rounded-3xl overflow-hidden border border-zinc-200/90 bg-[#18181B] shadow-[0_20px_50px_-24px_rgba(24,24,27,0.35)]">
          <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[380px] sm:min-h-[430px]">
            {/* Editorial Copy Side */}
            <div className="lg:col-span-6 p-6 sm:p-10 lg:p-12 flex flex-col justify-between gap-7 bg-[#18181B] text-white relative z-10">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                  <span className="font-bold text-[#F5C518] tracking-wide uppercase">
                    {currentSlide.eyebrow}
                  </span>
                  <span aria-hidden="true" className="text-zinc-600">
                    ·
                  </span>
                  <span>{settings.tagline}</span>
                </div>

                <h1 className="font-display text-3xl sm:text-4xl lg:text-[44px] font-extrabold tracking-tight text-white leading-[1.08] text-balance">
                  {currentSlide.title}
                </h1>

                <p className="text-sm sm:text-base text-zinc-300 leading-relaxed max-w-lg">
                  {currentSlide.subtitle}
                </p>
              </div>

              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => handleHeroCta(currentSlide)}
                    className="min-h-[46px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>{currentSlide.ctaLabel}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={onOpenPincode}
                    className="min-h-[46px] px-4 rounded-xl border border-zinc-700 bg-zinc-900/80 hover:bg-zinc-800 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <MapPin className="w-4 h-4 text-[#F5C518]" />
                    <span>
                      {pincode ? (
                        <>
                          Deliver to <span className="font-mono font-semibold">{pincode}</span>
                        </>
                      ) : (
                        'Check Pincode'
                      )}
                    </span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                  {pincodeZone ? (
                    <p className="text-xs text-zinc-400">Region: {pincodeZone}</p>
                  ) : (
                    <p className="text-xs text-zinc-400 tabular-nums">
                      Free delivery above ₹{settings.free_delivery_threshold.toLocaleString('en-IN')}
                      {settings.cod_enabled ? ' · COD available' : ''}
                    </p>
                  )}

                  {heroSlides.length > 1 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setActiveSlide((prev) => (prev - 1 + heroSlides.length) % heroSlides.length)
                        }
                        aria-label="Previous hero banner"
                        className="w-8 h-8 rounded-full border border-zinc-700 bg-zinc-900/90 hover:bg-zinc-800 text-white flex items-center justify-center cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <div className="flex items-center gap-1.5" role="tablist" aria-label="Hero slides">
                        {heroSlides.map((s, idx) => (
                          <button
                            key={s.id}
                            type="button"
                            role="tab"
                            aria-selected={idx === activeSlide}
                            aria-label={`Slide ${idx + 1}: ${s.title}`}
                            onClick={() => setActiveSlide(idx)}
                            className={`h-2 rounded-full transition-all cursor-pointer ${
                              idx === activeSlide
                                ? 'w-6 bg-[#F5C518]'
                                : 'w-2 bg-zinc-600 hover:bg-zinc-400'
                            }`}
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveSlide((prev) => (prev + 1) % heroSlides.length)}
                        aria-label="Next hero banner"
                        className="w-8 h-8 rounded-full border border-zinc-700 bg-zinc-900/90 hover:bg-zinc-800 text-white flex items-center justify-center cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Hero Visual Side */}
            <div className="lg:col-span-6 relative min-h-[240px] sm:min-h-[320px] lg:min-h-full bg-[#F2F1ED] overflow-hidden">
              <img
                src={currentSlide.imageUrl}
                alt={currentSlide.imageAlt}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover transition-opacity duration-500"
              />
              <div
                aria-hidden="true"
                className="hidden lg:block absolute inset-y-0 left-0 w-20 bg-gradient-to-r from-[#18181B] to-transparent pointer-events-none"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 2. Shop by Category (Quick Swipe Mobile + Structured Grid Desktop) */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-5">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#EA580C]">
              Departments
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-0.5">
              Shop by Category
            </h2>
          </div>
          <button
            type="button"
            onClick={onExploreCategories}
            className="text-sm font-semibold text-[#18181B] hover:text-[#EA580C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            View All Categories →
          </button>
        </div>

        {/* Mobile quick horizontal rail */}
        <div className="flex md:hidden gap-3 overflow-x-auto pb-2 snap-x">
          {topCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.slug)}
              className="snap-start shrink-0 w-36 bg-white rounded-2xl border border-zinc-200/90 overflow-hidden hover:border-zinc-400 text-left cursor-pointer flex flex-col"
            >
              <div className="aspect-[4/3] w-full overflow-hidden">
                <CategoryVisual slug={cat.slug} name={cat.name} imageUrl={cat.image_url} compact />
              </div>
              <div className="p-3">
                <h3 className="font-display text-xs font-semibold text-[#18181B] line-clamp-2 leading-snug">
                  {cat.name}
                </h3>
              </div>
            </button>
          ))}
        </div>

        {/* Tablet & Desktop clean grid */}
        <div className="hidden md:grid md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-4">
          {topCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.slug)}
              className="group text-left bg-white rounded-2xl border border-zinc-200/80 overflow-hidden hover:border-zinc-400 hover:shadow-sm transition-all duration-200 hover:-translate-y-0.5 cursor-pointer flex flex-col"
            >
              <div className="aspect-[4/3] w-full overflow-hidden">
                <CategoryVisual slug={cat.slug} name={cat.name} imageUrl={cat.image_url} compact />
              </div>
              <div className="p-3.5 flex-1 flex flex-col justify-between gap-1">
                <h3 className="font-display text-sm font-semibold text-[#18181B] group-hover:text-[#EA580C] transition-colors leading-snug">
                  {cat.name}
                </h3>
                {cat.description && (
                  <p className="text-[11px] text-zinc-500 line-clamp-2">{cat.description}</p>
                )}
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* 3. Real Price Drops / Special Offers (Rendered ONLY when discounted DB products exist) */}
      {discountedProducts.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="rounded-3xl bg-[#F5C518]/18 border border-[#F5C518]/50 p-5 sm:p-7 space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#EA580C]">
                  Value Savings on Real Stock
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-0.5">
                  Special Offers &amp; Price Drops
                </h2>
              </div>
              <button
                type="button"
                onClick={() => scrollToCatalog('deals', 'all')}
                className="min-h-[40px] px-4 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <span>View All Deals</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-5">
              {discountedProducts.slice(0, 4).map((product) => (
                <ProductCard
                  key={`deal-${product.id}`}
                  product={product}
                  isWishlisted={wishlistedIds.has(product.id)}
                  onOpenProduct={onOpenProduct}
                  onToggleWishlist={onToggleWishlist}
                  onAddToCart={onAddToCart}
                />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* 4. Curated Catalog Workbench (Featured, Best Sellers, New Arrivals, Price Drops, Filters & Sort) */}
      <section ref={catalogSectionRef} className="max-w-7xl mx-auto px-4 sm:px-6 space-y-6 scroll-mt-24">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#EA580C]">
              Live Catalog
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-0.5">
              {searchQuery.trim()
                ? `Search results for "${searchQuery.trim()}"`
                : 'Explore VexoKart Products'}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {searchQuery.trim() && (
              <button
                type="button"
                onClick={onClearSearch}
                className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold text-[#18181B] cursor-pointer"
              >
                Clear Search
              </button>
            )}

            <div className="inline-flex items-center gap-2 bg-white border border-zinc-200 rounded-xl px-3 min-h-[40px]">
              <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500" />
              <label htmlFor="storefront-sort" className="sr-only">
                Sort products
              </label>
              <select
                id="storefront-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="text-xs font-semibold text-[#18181B] bg-transparent focus:outline-none cursor-pointer py-1"
              >
                <option value="featured">Sort: Featured</option>
                <option value="newest">Sort: Newest First</option>
                <option value="price_asc">Price: Low to High</option>
                <option value="price_desc">Price: High to Low</option>
                <option value="discount">Highest Discount</option>
              </select>
            </div>
          </div>
        </div>

        {/* Collection Tabs */}
        {products.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {collectionTabs.map((tab) => {
                const active = collectionTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setCollectionTab(tab.id);
                      setVisibleCount(8);
                    }}
                    className={`min-h-[38px] px-4 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                      active
                        ? 'bg-[#18181B] text-[#F5C518] border-[#18181B]'
                        : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Category Quick Filter Strip */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setSelectedFilterCatSlug('all');
                  setVisibleCount(8);
                }}
                className={`px-3 py-1.5 rounded-lg font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  selectedFilterCatSlug === 'all'
                    ? 'bg-[#F5C518] text-[#18181B] font-bold'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                }`}
              >
                All Categories
              </button>
              {topCategories.map((cat) => (
                <button
                  key={`filter-${cat.id}`}
                  type="button"
                  onClick={() => {
                    setSelectedFilterCatSlug(cat.slug);
                    setVisibleCount(8);
                  }}
                  className={`px-3 py-1.5 rounded-lg font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    selectedFilterCatSlug === cat.slug
                      ? 'bg-[#F5C518] text-[#18181B] font-bold'
                      : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Product Grid or Helpful States */}
        {products.length === 0 ? (
          <div className="bg-white rounded-2xl border border-zinc-200 p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <h3 className="font-display text-lg font-bold text-[#18181B]">
                {integrationStatus.supabaseSchemaReady
                  ? 'No published products yet'
                  : 'Waiting for Supabase Secrets & Migration 004'}
              </h3>
              <p className="text-sm text-zinc-600 leading-relaxed">
                {integrationStatus.supabaseSchemaReady
                  ? 'Sign in with your Store Administrator account to upload product photos to Supabase Storage and publish items to the storefront.'
                  : 'Add SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, and ADMIN_EMAIL in AI Studio Secrets, then sign in as Admin to publish live products.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-3 shrink-0">
              <button
                type="button"
                onClick={onOpenSetup}
                className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-sm font-semibold cursor-pointer whitespace-nowrap"
              >
                Setup &amp; Storage SQL
              </button>
              <button
                type="button"
                onClick={onOpenAccount}
                className="min-h-[44px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-[#18181B] text-sm font-semibold cursor-pointer whitespace-nowrap"
              >
                Sign In / Admin
              </button>
            </div>
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center space-y-3">
            <p className="font-display text-base font-bold text-[#18181B]">
              No matching products found
            </p>
            <p className="text-sm text-zinc-600">
              Try clearing your search or resetting the category filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setCollectionTab('all');
                setSelectedFilterCatSlug('all');
                onClearSearch();
              }}
              className="min-h-[42px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-5">
              {displayedProducts.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  isWishlisted={wishlistedIds.has(product.id)}
                  badgeText={
                    collectionTab === 'bestsellers' && bestSellerSet.has(product.id)
                      ? 'Top Ordered'
                      : undefined
                  }
                  onOpenProduct={onOpenProduct}
                  onToggleWishlist={onToggleWishlist}
                  onAddToCart={onAddToCart}
                />
              ))}
            </div>

            {hasMoreProducts && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleCount((prev) => prev + 8)}
                  className="min-h-[44px] px-6 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-sm font-bold text-[#18181B] cursor-pointer"
                >
                  Load More Products ({filteredProducts.length - displayedProducts.length} remaining)
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 5. Mid-Page Editorial Showcase Banner */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 bg-white rounded-3xl border border-zinc-200/80 overflow-hidden items-stretch">
          <div className="lg:col-span-7 min-h-[240px] sm:min-h-[320px] bg-[#F2F1ED]">
            <img
              src={
                midBanner?.image_url || '/src/assets/images/banner_crockery_collection_1796051980058.jpg'
              }
              alt={
                midBanner?.title ||
                'Matte stoneware dinner plates, bowls, and saffron yellow accent bowl on travertine surface'
              }
              referrerPolicy="no-referrer"
              loading="lazy"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="lg:col-span-5 p-6 sm:p-10 flex flex-col justify-center gap-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#EA580C]">
              {midBanner ? 'Featured Collection' : 'Crockery & Dinner Sets'}
            </p>
            <h2 className="font-display text-2xl font-bold text-[#18181B] text-balance">
              {midBanner?.title || 'Stoneware and tableware curated for everyday durability.'}
            </h2>
            <p className="text-sm text-zinc-600 leading-relaxed">
              {midBanner?.subtitle ||
                'Every VexoKart item includes GST-ready billing, accurate parcel weight and dimensions for courier dispatch, and fragile-care handling where marked.'}
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => onSelectCategory(midBanner?.target_url || 'crockery')}
                className="min-h-[44px] px-5 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <span>Explore Crockery</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 6. Authentic Trust, Payment & Shipping Guarantees */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 sm:p-5 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-[#F5C518]/20 flex items-center justify-center shrink-0">
              <IndianRupee className="w-5 h-5 text-[#18181B]" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#18181B]">Clear INR Pricing</h3>
              <p className="text-xs text-zinc-600 mt-1 tabular-nums leading-relaxed">
                Free delivery above ₹{settings.free_delivery_threshold.toLocaleString('en-IN')}, or ₹
                {settings.delivery_fee.toLocaleString('en-IN')} standard shipping.
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-5 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-[#F5C518]/20 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-[#18181B]" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#18181B]">Verified Checkout</h3>
              <p className="text-xs text-zinc-600 mt-1 leading-relaxed">
                {settings.online_payment_enabled && settings.cod_enabled
                  ? 'Pay via Razorpay UPI/Cards or choose Cash on Delivery.'
                  : settings.cod_enabled
                  ? 'Cash on Delivery (COD) available with order verification.'
                  : 'Encrypted online payment checkout via Razorpay.'}
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-5 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-[#F5C518]/20 flex items-center justify-center shrink-0">
              <Truck className="w-5 h-5 text-[#18181B]" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#18181B]">Tracked Dispatch</h3>
              <p className="text-xs text-zinc-600 mt-1 leading-relaxed">
                Live order timeline and AWB tracking updates directly inside your Orders tab.
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-5 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-[#F5C518]/20 flex items-center justify-center shrink-0">
              <RotateCcw className="w-5 h-5 text-[#18181B]" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#18181B]">
                {settings.return_window_days ?? 7}-Day Returns
              </h3>
              <p className="text-xs text-zinc-600 mt-1 leading-relaxed">
                Easy return or replacement requests on eligible delivered orders.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 7. Newsletter & New Arrivals Updates */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="rounded-3xl bg-[#18181B] text-white p-6 sm:p-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#F5C518] uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Stay Updated</span>
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
              Get notified on new VexoKart arrivals &amp; catalog drops.
            </h2>
            <p className="text-xs sm:text-sm text-zinc-300">
              Subscribe with your email for store restocks and seasonal collection updates.
            </p>
          </div>

          <form onSubmit={handleNewsletterSubmit} className="w-full lg:w-auto lg:min-w-[380px] space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Mail className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="email"
                  required
                  value={newsletterEmail}
                  onChange={(e) => setNewsletterEmail(e.target.value)}
                  placeholder="Enter your email address"
                  aria-label="Email address for VexoKart updates"
                  className="w-full min-h-[46px] pl-10 pr-4 rounded-xl bg-zinc-900 border border-zinc-700 text-sm text-white placeholder:text-zinc-400 focus:outline-none focus:border-[#F5C518]"
                />
              </div>
              <button
                type="submit"
                disabled={newsletterLoading}
                className="min-h-[46px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-sm font-bold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {newsletterLoading ? 'Saving...' : 'Subscribe'}
              </button>
            </div>

            {newsletterStatus && (
              <div
                className={`flex items-center gap-2 text-xs ${
                  newsletterStatus.type === 'ok' ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {newsletterStatus.type === 'ok' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{newsletterStatus.text}</span>
              </div>
            )}
          </form>
        </div>
      </section>
    </div>
  );
};
