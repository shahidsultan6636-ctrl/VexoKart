import React, { useRef, useState } from 'react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Heart,
  Package,
  Truck,
  ShieldCheck,
  ShoppingBag,
  Plus,
  Minus,
} from 'lucide-react';
import type { ProductVariantItem, StorefrontProduct } from '../types/vexokart';

interface ProductDetailModalProps {
  product: StorefrontProduct | null;
  isWishlisted: boolean;
  onClose: () => void;
  onToggleWishlist: (productId: string) => void;
  onAddToCart: (product: StorefrontProduct, quantity: number, variantId?: string | null) => void;
}

export const ProductDetailModal: React.FC<ProductDetailModalProps> = ({
  product,
  isWishlisted,
  onClose,
  onToggleWishlist,
  onAddToCart,
}) => {
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [isZoomed, setIsZoomed] = useState(false);
  const [zoomOrigin, setZoomOrigin] = useState({ x: 50, y: 50 });
  const [selectedVariant, setSelectedVariant] = useState<ProductVariantItem | null>(null);
  const [quantity, setQuantity] = useState(1);
  const touchStartX = useRef<number | null>(null);

  if (!product) return null;

  const images =
    product.images && product.images.length > 0
      ? product.images
      : product.primary_image_url
      ? [{ image_url: product.primary_image_url, alt_text: product.name, sort_order: 0, is_primary: true }]
      : [];

  const safeIndex = Math.min(activeImageIndex, Math.max(0, images.length - 1));
  const currentImage = images[safeIndex];

  const activePrice = selectedVariant?.selling_price ?? product.selling_price;
  const activeMrp = selectedVariant?.mrp ?? product.mrp;
  const activeSku = selectedVariant?.sku ?? product.sku;
  const isOutOfStock = product.status === 'out_of_stock' || product.stock_quantity <= 0;

  const handleNext = () => {
    if (images.length <= 1) return;
    setIsZoomed(false);
    setActiveImageIndex((prev) => (prev + 1) % images.length);
  };

  const handlePrev = () => {
    if (images.length <= 1) return;
    setIsZoomed(false);
    setActiveImageIndex((prev) => (prev - 1 + images.length) % images.length);
  };

  const handlePointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isZoomed) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    setZoomOrigin({ x, y });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdp-title"
    >
      <div className="w-full sm:max-w-4xl max-h-[92vh] bg-white rounded-t-3xl sm:rounded-2xl border border-zinc-200 shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-zinc-200">
          <div className="text-xs text-zinc-500 truncate">
            <span>{product.brand}</span>
            {product.category_name && (
              <>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>{product.category_name}</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            aria-label="Close product details"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 sm:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">
            {/* Gallery */}
            <div className="lg:col-span-6 space-y-3">
              <div
                className="relative aspect-[4/3] rounded-2xl bg-[#F4F3EE] border border-zinc-200 overflow-hidden select-none"
                onMouseMove={handlePointerMove}
                onTouchStart={(e) => {
                  touchStartX.current = e.touches[0]?.clientX ?? null;
                }}
                onTouchEnd={(e) => {
                  if (touchStartX.current === null) return;
                  const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
                  const diff = endX - touchStartX.current;
                  touchStartX.current = null;
                  if (Math.abs(diff) > 40) {
                    if (diff < 0) handleNext();
                    else handlePrev();
                  }
                }}
              >
                {currentImage ? (
                  <img
                    src={currentImage.image_url}
                    alt={currentImage.alt_text || product.name}
                    referrerPolicy="no-referrer"
                    onClick={() => setIsZoomed((z) => !z)}
                    style={
                      isZoomed
                        ? {
                            transform: 'scale(2)',
                            transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%`,
                          }
                        : undefined
                    }
                    className={`w-full h-full object-cover transition-transform duration-200 ${
                      isZoomed ? 'cursor-zoom-out' : 'cursor-zoom-in'
                    }`}
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center text-zinc-400 gap-2">
                    <Package className="w-10 h-10" strokeWidth={1.5} />
                    <span className="font-mono text-xs">{activeSku}</span>
                  </div>
                )}

                {currentImage && (
                  <button
                    type="button"
                    onClick={() => setIsZoomed((z) => !z)}
                    className="absolute bottom-3 right-3 min-h-[40px] px-3 rounded-xl bg-white/90 backdrop-blur-sm border border-zinc-200 text-xs font-medium text-[#18181B] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isZoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
                    <span>{isZoomed ? 'Reset Zoom' : 'Tap to Zoom'}</span>
                  </button>
                )}

                {images.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={handlePrev}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] rounded-full bg-white/90 border border-zinc-200 flex items-center justify-center text-[#18181B] cursor-pointer"
                      aria-label="Previous product image"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleNext}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] rounded-full bg-white/90 border border-zinc-200 flex items-center justify-center text-[#18181B] cursor-pointer"
                      aria-label="Next product image"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </>
                )}
              </div>

              {images.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {images.map((img, idx) => (
                    <button
                      key={`${img.image_url}-${idx}`}
                      type="button"
                      onClick={() => {
                        setIsZoomed(false);
                        setActiveImageIndex(idx);
                      }}
                      className={`w-16 h-14 rounded-xl overflow-hidden border-2 shrink-0 cursor-pointer ${
                        idx === safeIndex ? 'border-[#EA580C]' : 'border-zinc-200'
                      }`}
                    >
                      <img
                        src={img.image_url}
                        alt={img.alt_text || product.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Purchase Module */}
            <div className="lg:col-span-6 space-y-5">
              <div className="space-y-2">
                <h1 id="pdp-title" className="font-display text-2xl font-bold text-[#18181B]">
                  {product.name}
                </h1>
                <div className="flex items-center gap-2 text-xs text-zinc-500 font-mono">
                  <span>SKU: {activeSku}</span>
                  {product.hsn_code && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>HSN: {product.hsn_code}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-[#FAFAF8] border border-zinc-200 space-y-2">
                <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
                  <span className="text-2xl font-extrabold text-[#18181B]">
                    ₹{Number(activePrice).toLocaleString('en-IN')}
                  </span>
                  {activeMrp > activePrice && (
                    <>
                      <span className="text-sm text-zinc-400 line-through">
                        ₹{Number(activeMrp).toLocaleString('en-IN')}
                      </span>
                      <span className="text-sm font-bold text-[#EA580C]">
                        {Math.round(((activeMrp - activePrice) / activeMrp) * 100)}% off
                      </span>
                    </>
                  )}
                </div>
                <p className="text-xs text-zinc-600">
                  {product.gst_rate > 0
                    ? `Inclusive of ${product.gst_rate}% GST`
                    : 'Taxes calculated per store invoice rules'}
                  {' · '}
                  <span className={isOutOfStock ? 'text-red-700 font-semibold' : 'text-emerald-700 font-semibold'}>
                    {isOutOfStock
                      ? 'Out of Stock'
                      : `In Stock (${product.stock_quantity} available)`}
                  </span>
                </p>
              </div>

              {product.variants && product.variants.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-[#18181B]">Available Variations</p>
                  <div className="flex flex-wrap gap-2">
                    {product.variants.map((v) => {
                      const active = selectedVariant?.sku === v.sku;
                      return (
                        <button
                          key={v.sku}
                          type="button"
                          onClick={() => setSelectedVariant(active ? null : v)}
                          className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                            active
                              ? 'border-[#18181B] bg-[#18181B] text-white'
                              : 'border-zinc-300 bg-white text-[#18181B] hover:border-zinc-500'
                          }`}
                        >
                          {v.variant_name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quantity + Add to Bag + Wishlist */}
              <div className="space-y-3">
                {!isOutOfStock && (
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-semibold text-zinc-700">Quantity:</span>
                    <div className="inline-flex items-center rounded-xl border border-zinc-300 bg-white">
                      <button
                        type="button"
                        onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
                        aria-label="Decrease quantity"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="px-3 font-mono text-sm font-bold tabular-nums">{quantity}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setQuantity((q) => Math.min(product.stock_quantity, Math.min(50, q + 1)))
                        }
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
                        aria-label="Increase quantity"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={isOutOfStock}
                    onClick={() => {
                      onAddToCart(product, quantity, selectedVariant?.id ?? null);
                      onClose();
                    }}
                    className="flex-1 min-h-[48px] px-5 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:bg-zinc-200 disabled:text-zinc-500"
                  >
                    <ShoppingBag className="w-4 h-4" />
                    <span>{isOutOfStock ? 'Out of Stock' : 'Add to Bag'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleWishlist(product.id)}
                    className="min-h-[48px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-[#18181B] font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
                    aria-label="Toggle wishlist"
                  >
                    <Heart className={`w-4 h-4 ${isWishlisted ? 'fill-[#EA580C] text-[#EA580C]' : ''}`} />
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 p-3.5 text-xs text-zinc-600 space-y-1.5">
                <div className="flex items-center gap-2 text-[#18181B] font-medium">
                  <Truck className="w-4 h-4 text-[#EA580C]" />
                  <span>Cash on Delivery &amp; Verified Online Checkout Supported</span>
                </div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-zinc-500" />
                  <span className="tabular-nums">
                    Package weight: {product.weight_grams}g · Dimensions: {product.length_cm} × {product.breadth_cm} × {product.height_cm} cm
                  </span>
                </div>
              </div>

              {product.description && (
                <div className="space-y-1.5 pt-2 border-t border-zinc-200">
                  <h2 className="font-display text-sm font-bold text-[#18181B]">Product Details</h2>
                  <p className="text-sm text-zinc-700 leading-relaxed whitespace-pre-line">
                    {product.description}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
