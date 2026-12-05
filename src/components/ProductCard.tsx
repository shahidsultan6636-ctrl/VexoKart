import React, { useState } from 'react';
import { Check, Heart, Package, ShoppingBag } from 'lucide-react';
import type { StorefrontProduct } from '../types/vexokart';

interface ProductCardProps {
  product: StorefrontProduct;
  isWishlisted: boolean;
  onOpenProduct: (product: StorefrontProduct) => void;
  onToggleWishlist: (productId: string) => void;
  onAddToCart: (product: StorefrontProduct) => void;
  badgeText?: string;
}

export const ProductCard: React.FC<ProductCardProps> = ({
  product,
  isWishlisted,
  onOpenProduct,
  onToggleWishlist,
  onAddToCart,
  badgeText,
}) => {
  const [imgError, setImgError] = useState(false);
  const [secondaryError, setSecondaryError] = useState(false);
  const [justAdded, setJustAdded] = useState(false);

  const isOutOfStock = product.status === 'out_of_stock' || product.stock_quantity <= 0;
  const lowStockThreshold = product.low_stock_threshold ?? 5;
  const isLowStock = !isOutOfStock && product.stock_quantity <= lowStockThreshold;
  const discountPct =
    product.mrp > product.selling_price
      ? Math.max(1, Math.round(product.discount_percent || ((product.mrp - product.selling_price) / product.mrp) * 100))
      : 0;
  const savings = product.mrp > product.selling_price ? Math.round(product.mrp - product.selling_price) : 0;

  const secondaryImage = product.images?.find(
    (img) => img.image_url && img.image_url !== product.primary_image_url
  )?.image_url;

  const topLeftBadge = isOutOfStock
    ? { label: 'Out of Stock', cls: 'bg-[#18181B] text-white' }
    : badgeText
    ? { label: badgeText, cls: 'bg-[#F5C518] text-[#18181B]' }
    : discountPct >= 5
    ? { label: `${discountPct}% OFF`, cls: 'bg-[#EA580C] text-white' }
    : null;

  const handleBagClick = () => {
    if (isOutOfStock) return;
    onAddToCart(product);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1400);
  };

  return (
    <article className="group bg-white rounded-2xl border border-zinc-200/80 overflow-hidden hover:border-zinc-400 hover:shadow-[0_12px_30px_-12px_rgba(24,24,27,0.12)] transition-all duration-200 hover:-translate-y-0.5 flex flex-col">
      <div className="relative aspect-[4/3] bg-[#F4F3EE] overflow-hidden">
        <button
          type="button"
          onClick={() => onOpenProduct(product)}
          className="w-full h-full block text-left cursor-pointer relative"
          aria-label={`View ${product.name}`}
        >
          {product.primary_image_url && !imgError ? (
            <>
              <img
                src={product.primary_image_url}
                alt={product.name}
                referrerPolicy="no-referrer"
                onError={() => setImgError(true)}
                className={`w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03] ${
                  isOutOfStock ? 'opacity-70 grayscale-[25%]' : ''
                }`}
                loading="lazy"
              />
              {secondaryImage && !secondaryError && (
                <img
                  src={secondaryImage}
                  alt={`${product.name} alternate view`}
                  referrerPolicy="no-referrer"
                  onError={() => setSecondaryError(true)}
                  className="absolute inset-0 w-full h-full object-cover opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                  loading="lazy"
                />
              )}
            </>
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-zinc-400 p-4">
              <Package className="w-7 h-7" strokeWidth={1.5} />
              <span className="font-mono text-[11px]">{product.sku}</span>
            </div>
          )}
        </button>

        {topLeftBadge && (
          <span
            className={`absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg text-[10px] font-bold tracking-wide uppercase pointer-events-none tabular-nums ${topLeftBadge.cls}`}
          >
            {topLeftBadge.label}
          </span>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleWishlist(product.id);
          }}
          className="absolute top-2.5 right-2.5 min-h-[40px] min-w-[40px] rounded-full bg-white/95 backdrop-blur-sm border border-zinc-200 flex items-center justify-center text-[#18181B] hover:border-zinc-400 transition-colors cursor-pointer shadow-xs"
          aria-label={isWishlisted ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
        >
          <Heart
            className={`w-4 h-4 ${isWishlisted ? 'fill-[#EA580C] text-[#EA580C]' : 'text-zinc-600'}`}
          />
        </button>
      </div>

      <div className="p-3.5 sm:p-4 flex-1 flex flex-col justify-between gap-3">
        <button
          type="button"
          onClick={() => onOpenProduct(product)}
          className="text-left space-y-1 cursor-pointer"
        >
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 uppercase tracking-wide">
            <span className="truncate font-medium">{product.brand}</span>
            {product.category_name && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{product.category_name}</span>
              </>
            )}
          </div>
          <h3 className="font-display text-sm sm:text-[15px] font-semibold text-[#18181B] line-clamp-2 leading-snug group-hover:text-[#EA580C] transition-colors">
            {product.name}
          </h3>
        </button>

        <div className="space-y-2.5">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-baseline gap-2 tabular-nums">
              <span className="text-base sm:text-lg font-bold text-[#18181B]">
                ₹{Number(product.selling_price).toLocaleString('en-IN')}
              </span>
              {savings > 0 && (
                <span className="text-xs text-zinc-400 line-through">
                  ₹{Number(product.mrp).toLocaleString('en-IN')}
                </span>
              )}
              {discountPct > 0 && (
                <span className="text-xs font-semibold text-[#EA580C]">
                  Save ₹{savings.toLocaleString('en-IN')}
                </span>
              )}
            </div>
            <p
              className={`text-[11px] font-medium tabular-nums ${
                isOutOfStock
                  ? 'text-red-600'
                  : isLowStock
                  ? 'text-[#EA580C]'
                  : 'text-emerald-700'
              }`}
            >
              {isOutOfStock
                ? 'Currently unavailable'
                : isLowStock
                ? `Only ${product.stock_quantity} left in stock`
                : 'In stock · Ready to dispatch'}
            </p>
          </div>

          <button
            type="button"
            disabled={isOutOfStock}
            onClick={handleBagClick}
            className={`w-full min-h-[42px] px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:bg-zinc-200 disabled:text-zinc-500 disabled:cursor-not-allowed ${
              justAdded
                ? 'bg-[#18181B] text-[#F5C518]'
                : 'bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B]'
            }`}
          >
            {justAdded ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Added to Bag</span>
              </>
            ) : (
              <>
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>{isOutOfStock ? 'Out of Stock' : 'Add to Bag'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
};
