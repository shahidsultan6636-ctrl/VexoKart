import React, { useState } from 'react';
import {
  X,
  ShoppingBag,
  Trash2,
  Plus,
  Minus,
  Tag,
  Heart,
  Truck,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import type { CartSummary } from '../types/vexokart';

interface CartDrawerProps {
  isOpen: boolean;
  isSignedIn: boolean;
  cart: CartSummary | null;
  appliedCouponInput: string;
  loadingAction: boolean;
  errorMsg: string | null;
  onClose: () => void;
  onUpdateQuantity: (itemId: string, quantity: number) => void;
  onRemoveItem: (itemId: string) => void;
  onMoveToWishlist: (itemId: string, productId: string) => void;
  onApplyCoupon: (code: string) => void;
  onRemoveCoupon: () => void;
  onProceedToCheckout: () => void;
  onSignInRequest: () => void;
}

export const CartDrawer: React.FC<CartDrawerProps> = ({
  isOpen,
  isSignedIn,
  cart,
  appliedCouponInput,
  loadingAction,
  errorMsg,
  onClose,
  onUpdateQuantity,
  onRemoveItem,
  onMoveToWishlist,
  onApplyCoupon,
  onRemoveCoupon,
  onProceedToCheckout,
  onSignInRequest,
}) => {
  const [couponText, setCouponText] = useState(appliedCouponInput);

  if (!isOpen) return null;

  const items = cart?.items ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cart-drawer-title"
    >
      <div className="w-full sm:max-w-md h-full bg-white flex flex-col shadow-2xl border-l border-zinc-200">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-200">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="w-5 h-5 text-[#EA580C]" />
            <div>
              <h2 id="cart-drawer-title" className="font-display text-lg font-bold text-[#18181B]">
                Shopping Bag
              </h2>
              <p className="text-xs text-zinc-500 tabular-nums">
                {cart ? `${cart.item_count} item(s)` : '0 items'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 cursor-pointer"
            aria-label="Close shopping bag"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {!isSignedIn ? (
            <div className="rounded-2xl border border-zinc-200 bg-[#FAFAF8] p-6 text-center space-y-4">
              <ShoppingBag className="w-9 h-9 text-[#EA580C] mx-auto" />
              <div className="space-y-1">
                <h3 className="font-display text-base font-bold text-[#18181B]">
                  Sign in to sync your VexoKart bag
                </h3>
                <p className="text-xs text-zinc-600 leading-relaxed">
                  Your shopping cart is saved directly to your customer account so prices and stock remain verified across devices.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSignInRequest();
                }}
                className="w-full min-h-[44px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
              >
                Sign In / Create Account
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <ShoppingBag className="w-10 h-10 text-zinc-300 mx-auto" />
              <h3 className="font-display text-base font-bold text-[#18181B]">Your bag is empty</h3>
              <p className="text-xs text-zinc-500">
                Browse VexoKart categories or move saved items from your Wishlist.
              </p>
            </div>
          ) : (
            <>
              {/* Free delivery threshold indicator */}
              {cart && (
                <div className="rounded-xl border border-zinc-200 bg-[#FAFAF8] p-3 flex items-center gap-2.5 text-xs">
                  <Truck className="w-4 h-4 text-[#EA580C] shrink-0" />
                  <span className="text-zinc-700 tabular-nums">
                    {cart.amount_for_free_delivery <= 0 ? (
                      <strong className="text-emerald-700">
                        Free delivery unlocked (order above ₹{cart.free_delivery_threshold.toLocaleString('en-IN')})
                      </strong>
                    ) : (
                      <>
                        Add <strong>₹{cart.amount_for_free_delivery.toLocaleString('en-IN')}</strong> more for free delivery (threshold ₹{cart.free_delivery_threshold.toLocaleString('en-IN')})
                      </>
                    )}
                  </span>
                </div>
              )}

              {errorMsg && (
                <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Cart Items */}
              <div className="divide-y divide-zinc-200">
                {items.map((item) => (
                  <div key={item.id} className="py-4 flex gap-3.5">
                    <div className="w-20 h-20 rounded-xl bg-[#F4F3EE] overflow-hidden shrink-0 border border-zinc-200 flex items-center justify-center">
                      {item.primary_image_url ? (
                        <img
                          src={item.primary_image_url}
                          alt={item.product_name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="font-mono text-[10px] text-zinc-400">{item.sku}</span>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="font-display text-sm font-semibold text-[#18181B] line-clamp-2 leading-snug">
                            {item.product_name}
                          </h3>
                          {item.variant_name && (
                            <p className="text-xs text-zinc-500">{item.variant_name}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={loadingAction}
                          onClick={() => onRemoveItem(item.id)}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-red-600 cursor-pointer shrink-0"
                          aria-label={`Remove ${item.product_name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="flex items-baseline gap-2 tabular-nums">
                        <span className="text-sm font-bold text-[#18181B]">
                          ₹{item.line_total.toLocaleString('en-IN')}
                        </span>
                        <span className="text-xs text-zinc-500">
                          (₹{item.unit_price.toLocaleString('en-IN')} each)
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <div className="inline-flex items-center rounded-xl border border-zinc-300 bg-white">
                          <button
                            type="button"
                            disabled={loadingAction}
                            onClick={() => onUpdateQuantity(item.id, item.quantity - 1)}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center text-[#18181B] hover:bg-zinc-100 rounded-l-xl cursor-pointer"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="px-3 font-mono text-xs font-bold tabular-nums">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            disabled={loadingAction || item.quantity >= item.stock_quantity}
                            onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center text-[#18181B] hover:bg-zinc-100 rounded-r-xl disabled:opacity-40 cursor-pointer"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={loadingAction}
                          onClick={() => onMoveToWishlist(item.id, item.product_id)}
                          className="min-h-[36px] px-2.5 text-xs font-medium text-zinc-600 hover:text-[#EA580C] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Heart className="w-3.5 h-3.5" />
                          <span>Save</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Coupon Form */}
              <div className="pt-3 border-t border-zinc-200 space-y-2">
                <label htmlFor="coupon-input" className="text-xs font-semibold text-[#18181B] flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>Apply Coupon Code</span>
                </label>

                {cart?.coupon ? (
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
                    <div className="flex items-center gap-2 text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        <strong className="font-mono">{cart.coupon.code}</strong> applied (−₹
                        {cart.discount_amount.toLocaleString('en-IN')})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCouponText('');
                        onRemoveCoupon();
                      }}
                      className="font-semibold text-red-700 hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (couponText.trim()) onApplyCoupon(couponText.trim().toUpperCase());
                    }}
                    className="flex gap-2"
                  >
                    <input
                      id="coupon-input"
                      type="text"
                      value={couponText}
                      onChange={(e) => setCouponText(e.target.value.toUpperCase())}
                      placeholder="Enter coupon code"
                      className="flex-1 min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-xs uppercase focus:outline-none focus:border-[#18181B]"
                    />
                    <button
                      type="submit"
                      disabled={loadingAction || !couponText.trim()}
                      className="min-h-[44px] px-4 rounded-xl bg-[#18181B] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      Apply
                    </button>
                  </form>
                )}
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer Totals */}
        {isSignedIn && cart && items.length > 0 && (
          <div className="border-t border-zinc-200 bg-[#FAFAF8] p-5 space-y-3 pb-safe">
            <div className="space-y-1.5 text-xs tabular-nums">
              <div className="flex justify-between text-zinc-600">
                <span>Subtotal ({cart.item_count} items)</span>
                <span>₹{cart.subtotal.toLocaleString('en-IN')}</span>
              </div>
              {cart.discount_amount > 0 && (
                <div className="flex justify-between text-emerald-700 font-medium">
                  <span>Coupon Discount</span>
                  <span>−₹{cart.discount_amount.toLocaleString('en-IN')}</span>
                </div>
              )}
              <div className="flex justify-between text-zinc-600">
                <span>Delivery Fee</span>
                <span>
                  {cart.delivery_fee === 0 ? (
                    <span className="text-emerald-700 font-semibold">FREE</span>
                  ) : (
                    `₹${cart.delivery_fee.toLocaleString('en-IN')}`
                  )}
                </span>
              </div>
              {cart.tax_amount > 0 && (
                <div className="flex justify-between text-zinc-500">
                  <span>Included GST</span>
                  <span>₹{cart.tax_amount.toLocaleString('en-IN')}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-extrabold text-[#18181B] pt-2 border-t border-zinc-200">
                <span>Total Payable</span>
                <span>₹{cart.total_amount.toLocaleString('en-IN')}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={onProceedToCheckout}
              className="w-full min-h-[48px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Proceed to Checkout</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
