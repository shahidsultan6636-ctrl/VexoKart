import React, { useState } from 'react';
import { Heart, Package, ShoppingBag } from 'lucide-react';
import type { StorefrontProduct } from '../types/vexokart';

interface ProductCardProps {
  product: StorefrontProduct;
  isWishlisted: boolean;
  onOpenProduct: (product: StorefrontProduct) => void;
  onToggleWishlist: (productId: string) => void;
  onAddToCart: (product: StorefrontProduct) => void;
}

export const ProductCard: React.FC<ProductCardProps> = ({
  product,
  isWishlisted,
  onOpenProduct,
  onToggleWishlist,
  onAddToCart,
}) => {
  const [imgError, setImgError] = useState(false);
  const isOutOfStock = product.status === 'out_of_stock' || product.stock_quantity <= 0;

  return (
    <article className="group bg-white rounded-2xl border border-zinc-200/80 overflow-hidden hover:border-zinc-400 transition-all duration-200 hover:-translate-y-0.5 flex flex-col">
      <div className="relative aspect-[4/3] bg-[#F4F3EE] overflow-hidden">
        <button
          type="button"
          onClick={() => onOpenProduct(product)}
          className="w-full h-full block text-left cursor-pointer"
          aria-label={`View ${product.name}`}
        >
          {product.primary_image_url && !imgError ? (
            <img
              src={product.primary_image_url}
              alt={product.name}
              referrerPolicy="no-referrer"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              loading="lazy"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-zinc-400 p-4">
              <Package className="w-7 h-7" strokeWidth={1.5} />
              <span className="font-mono text-[11px]">{product.sku}</span>
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleWishlist(product.id);
          }}
          className="absolute top-2.5 right-2.5 min-h-[40px] min-w-[40px] rounded-full bg-white/90 backdrop-blur-sm border border-zinc-200 flex items-center justify-center text-[#18181B] hover:border-zinc-400 transition-colors cursor-pointer"
          aria-label={isWishlisted ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
        >
          <Heart
            className={`w-4 h-4 ${isWishlisted ? 'fill-[#EA580C] text-[#EA580C]' : 'text-zinc-600'}`}
          />
        </button>
      </div>

      <div className="p-4 flex-1 flex flex-col justify-between gap-3">
        <button
          type="button"
          onClick={() => onOpenProduct(product)}
          className="text-left space-y-1 cursor-pointer"
        >
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 uppercase tracking-wide">
            <span className="truncate">{product.brand}</span>
            {product.category_name && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{product.category_name}</span>
              </>
            )}
          </div>
          <h3 className="font-display text-sm sm:text-base font-semibold text-[#18181B] line-clamp-2 leading-snug">
            {product.name}
          </h3>
        </button>

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-baseline gap-2 tabular-nums">
            <span className="text-base font-bold text-[#18181B]">
              ₹{Number(product.selling_price).toLocaleString('en-IN')}
            </span>
            {product.mrp > product.selling_price && (
              <>
                <span className="text-xs text-zinc-400 line-through">
                  ₹{Number(product.mrp).toLocaleString('en-IN')}
                </span>
                <span className="text-xs font-semibold text-[#EA580C]">
                  {Math.round(product.discount_percent)}% off
                </span>
              </>
            )}
          </div>

          <button
            type="button"
            disabled={isOutOfStock}
            onClick={() => onAddToCart(product)}
            className="w-full min-h-[42px] px-3 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors disabled:bg-zinc-200 disabled:text-zinc-500 cursor-pointer disabled:cursor-not-allowed"
          >
            <ShoppingBag className="w-3.5 h-3.5" />
            <span>{isOutOfStock ? 'Out of Stock' : 'Add to Bag'}</span>
          </button>
        </div>
      </div>
    </article>
  );
};
