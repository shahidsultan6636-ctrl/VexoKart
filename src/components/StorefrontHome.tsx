import React from 'react';
import { ArrowRight, MapPin, ShieldCheck, Truck, IndianRupee, Database } from 'lucide-react';
import type { CategoryItem, IntegrationStatus, StoreSettingsPublic, StorefrontProduct } from '../types/vexokart';
import { CategoryVisual } from './CategoryVisual';
import { ProductCard } from './ProductCard';

interface StorefrontHomeProps {
  settings: StoreSettingsPublic;
  categories: CategoryItem[];
  products: StorefrontProduct[];
  wishlistedIds: Set<string>;
  integrationStatus: IntegrationStatus;
  pincode: string;
  pincodeZone: string;
  onOpenPincode: () => void;
  onSelectCategory: (slug: string) => void;
  onExploreCategories: () => void;
  onOpenProduct: (product: StorefrontProduct) => void;
  onToggleWishlist: (productId: string) => void;
  onAddToCart: (product: StorefrontProduct) => void;
  onOpenSetup: () => void;
  onOpenAccount: () => void;
}

export const StorefrontHome: React.FC<StorefrontHomeProps> = ({
  settings,
  categories,
  products,
  wishlistedIds,
  integrationStatus,
  pincode,
  pincodeZone,
  onOpenPincode,
  onSelectCategory,
  onExploreCategories,
  onOpenProduct,
  onToggleWishlist,
  onAddToCart,
  onOpenSetup,
  onOpenAccount,
}) => {
  const topCategories = categories.filter((c) => !c.parent_id).slice(0, 12);

  return (
    <div className="space-y-14 pb-12">
      {/* 1. Storefront Hero */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-5 sm:pt-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch bg-white rounded-3xl border border-zinc-200/80 overflow-hidden">
          <div className="lg:col-span-6 p-6 sm:p-10 lg:p-12 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <span className="font-semibold text-[#EA580C]">VexoKart India</span>
                <span aria-hidden="true">·</span>
                <span>Home, Kitchen &amp; Dining</span>
                <span aria-hidden="true">·</span>
                <span>Prices in INR (₹)</span>
              </div>

              <h1 className="font-display text-3xl sm:text-5xl font-extrabold tracking-tight text-[#18181B] leading-[1.08] text-balance">
                Thoughtful homeware, built for daily Indian kitchens.
              </h1>

              <p className="text-base text-zinc-600 leading-relaxed max-w-xl">
                {settings.tagline} Curated crockery, stoneware dinner sets, airtight glass storage, and everyday kitchen essentials—delivered across India with Cash on Delivery and verified online checkout.
              </p>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onExploreCategories}
                  className="min-h-[48px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>Browse Categories</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={onOpenPincode}
                  className="min-h-[48px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-[#18181B] text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <MapPin className="w-4 h-4 text-[#EA580C]" />
                  <span>
                    {pincode ? (
                      <>
                        Deliver to <span className="font-mono font-semibold">{pincode}</span>
                      </>
                    ) : (
                      'Select Delivery Pincode'
                    )}
                  </span>
                </button>
              </div>

              {pincodeZone && (
                <p className="text-xs text-zinc-500">
                  Selected region: {pincodeZone}
                </p>
              )}
            </div>
          </div>

          <div className="lg:col-span-6 relative min-h-[260px] sm:min-h-[360px] lg:min-h-full bg-[#F2F1ED]">
            <img
              src="/src/assets/images/hero_kitchen_showcase_1796051979399.jpg"
              alt="Modern sunlit kitchen counter with ceramic dinnerware, tea mugs, brass serving tray, and glass storage jars"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover lg:h-full"
            />
          </div>
        </div>
      </section>

      {/* Value Props Strip */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3">
            <IndianRupee className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">Transparent INR Pricing</h2>
              <p className="text-xs text-zinc-600 mt-0.5 tabular-nums">
                Free delivery above ₹{settings.free_delivery_threshold}, or ₹{settings.delivery_fee} standard shipping.
              </p>
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3">
            <Truck className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">Pan-India Dispatch</h2>
              <p className="text-xs text-zinc-600 mt-0.5">
                Courier tracking architecture ready for Shiprocket &amp; national partners.
              </p>
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-white border border-zinc-200/80 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">Row Level Security</h2>
              <p className="text-xs text-zinc-600 mt-0.5">
                Protected customer profiles, delivery addresses, and server-verified admin roles.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenSetup}
            className="p-4 rounded-2xl bg-white border border-zinc-200/80 hover:border-zinc-400 flex items-start gap-3 text-left transition-colors cursor-pointer"
          >
            <Database className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">
                {integrationStatus.supabaseSchemaReady ? 'Supabase Active' : 'Connect Supabase'}
              </h2>
              <p className="text-xs text-zinc-600 mt-0.5">
                {integrationStatus.supabaseSchemaReady
                  ? 'Live PostgreSQL catalog, auth & storage.'
                  : 'Tap to inspect SQL migrations & Secrets setup.'}
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* 2. Shop by Category */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[#EA580C]">Catalog Taxonomy</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-1">
              Shop by Category
            </h2>
          </div>
          <button
            type="button"
            onClick={onExploreCategories}
            className="text-sm font-semibold text-[#18181B] hover:text-[#EA580C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            View All →
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          {topCategories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.slug)}
              className="group text-left bg-white rounded-2xl border border-zinc-200/80 overflow-hidden hover:border-zinc-400 transition-all duration-200 hover:-translate-y-0.5 cursor-pointer flex flex-col"
            >
              <div className="aspect-[4/3] w-full overflow-hidden">
                <CategoryVisual slug={cat.slug} name={cat.name} imageUrl={cat.image_url} />
              </div>
              <div className="p-4 flex-1 flex flex-col justify-between gap-1">
                <h3 className="font-display text-sm sm:text-base font-semibold text-[#18181B] leading-snug">
                  {cat.name}
                </h3>
                <p className="text-xs text-zinc-500 line-clamp-2">{cat.description}</p>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* 3. Published Catalog */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-6">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[#EA580C]">Storefront Inventory</p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-1">
              Featured Collection
            </h2>
          </div>
        </div>

        {products.length > 0 ? (
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
            {products.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                isWishlisted={wishlistedIds.has(product.id)}
                onOpenProduct={onOpenProduct}
                onToggleWishlist={onToggleWishlist}
                onAddToCart={onAddToCart}
              />
            ))}
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-zinc-200 p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <h3 className="font-display text-lg font-bold text-[#18181B]">
                {integrationStatus.supabaseSchemaReady
                  ? 'No published products yet'
                  : 'Waiting for Supabase Secrets & Migration 004'}
              </h3>
              <p className="text-sm text-zinc-600 leading-relaxed">
                {integrationStatus.supabaseSchemaReady
                  ? 'Sign in with your Store Administrator account (matching ADMIN_EMAIL) to upload product images to Supabase Storage and publish your first items.'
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
        )}
      </section>

      {/* 4. Secondary Editorial Showcase */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 bg-white rounded-3xl border border-zinc-200/80 overflow-hidden items-stretch">
          <div className="lg:col-span-7 min-h-[240px] sm:min-h-[320px] bg-[#F2F1ED]">
            <img
              src="/src/assets/images/banner_crockery_collection_1796051980058.jpg"
              alt="Matte stoneware dinner plates, bowls, and saffron yellow accent bowl on travertine surface"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="lg:col-span-5 p-6 sm:p-10 flex flex-col justify-center gap-4">
            <p className="text-xs font-semibold text-[#EA580C]">Crockery &amp; Dinner Sets</p>
            <h2 className="font-display text-2xl font-bold text-[#18181B] text-balance">
              Stoneware and tableware curated for everyday durability.
            </h2>
            <p className="text-sm text-zinc-600 leading-relaxed">
              Every VexoKart product record supports GST-ready HSN classification, exact dimensions and package weight for accurate courier shipping, and verified stock tracking.
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => onSelectCategory('crockery')}
                className="min-h-[44px] px-5 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                <span>Explore Crockery</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
