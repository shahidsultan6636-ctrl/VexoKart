import React from 'react';
import {
  Shield,
  Lock,
  Truck,
  RotateCcw,
  Mail,
  Phone,
  MapPin,
  ArrowLeft,
  Store,
  CheckCircle2,
} from 'lucide-react';
import type { StoreSettingsPublic } from '../types/vexokart';

interface LegalPageViewProps {
  page: 'about' | 'privacy' | 'terms' | 'shipping' | 'returns' | 'contact';
  settings?: StoreSettingsPublic;
  onBack: () => void;
}

export const LegalPageView: React.FC<LegalPageViewProps> = ({ page, settings, onBack }) => {
  const supportEmail = settings?.support_email || 'support@vexokart.com';
  const supportPhone = settings?.support_phone || '+91 (800) 555-VEXO';
  const returnDays = settings?.return_window_days ?? 7;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-bold inline-flex items-center gap-2 cursor-pointer text-zinc-700"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back to Store</span>
      </button>

      <div className="bg-white rounded-2xl border border-zinc-200 p-6 sm:p-10 shadow-sm space-y-6">
        {page === 'about' && (
          <div className="space-y-5 text-xs sm:text-sm text-zinc-700 leading-relaxed">
            <div className="flex items-center gap-3 pb-4 border-b border-zinc-200">
              <div className="w-11 h-11 rounded-2xl bg-[#F5C518] text-[#18181B] flex items-center justify-center shrink-0">
                <Store className="w-6 h-6" />
              </div>
              <div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">About {settings?.store_name || 'VexoKart'}</h1>
                <p className="text-xs font-medium text-[#EA580C]">
                  {settings?.tagline || 'Shop Online, Shop Smart.'}
                </p>
              </div>
            </div>

            <p className="text-sm sm:text-base text-zinc-800 leading-relaxed">
              VexoKart is an Indian online homeware and kitchenware storefront focused on thoughtful everyday products — from stoneware crockery and dinner sets to airtight glass storage containers, serving trays, water bottles, and kitchen utilities.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="p-4 rounded-2xl bg-[#FAFAF8] border border-zinc-200/80 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-zinc-900">
                  <CheckCircle2 className="w-4 h-4 text-[#EA580C]" />
                  <span>Transparent INR &amp; GST Billing</span>
                </div>
                <p className="text-xs text-zinc-600">
                  Every product displays clear MRP, net selling price, and GST-inclusive invoicing with HSN classification.
                </p>
              </div>
              <div className="p-4 rounded-2xl bg-[#FAFAF8] border border-zinc-200/80 space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-zinc-900">
                  <Truck className="w-4 h-4 text-[#EA580C]" />
                  <span>Tracked Pan-India Delivery</span>
                </div>
                <p className="text-xs text-zinc-600">
                  Dispatched with AWB courier tracking, fragile-care packaging tags, and {returnDays}-day return eligibility on delivered orders.
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-zinc-100 text-xs text-zinc-500">
              Need assistance with an order or product inquiry? Reach our team at{' '}
              <span className="font-mono text-zinc-800">{supportEmail}</span>
              {settings?.support_phone ? ` or ${supportPhone}` : ''}.
            </div>
          </div>
        )}

        {page === 'privacy' && (
          <div className="space-y-4 text-xs sm:text-sm text-zinc-700 leading-relaxed">
            <div className="flex items-center gap-3 pb-4 border-b border-zinc-200">
              <Shield className="w-7 h-7 text-[#EA580C]" />
              <div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">Privacy Policy</h1>
                <p className="text-xs text-zinc-500">Effective Date: December 2026</p>
              </div>
            </div>

            <h2 className="font-bold text-zinc-900 text-base pt-2">1. Information We Collect</h2>
            <p>
              VexoKart collects personal information when you register an account, place an order, or subscribe to offers. This includes your full name, delivery address, phone number, and email address. Payment transactions are processed securely via encrypted Razorpay or verified Cash on Delivery records.
            </p>

            <h2 className="font-bold text-zinc-900 text-base pt-2">2. How We Use Your Data</h2>
            <p>
              We use your contact and delivery details exclusively to process orders, generate GST tax invoices, dispatch shipments via Shiprocket carrier partners, and provide customer support. We never sell or share your personal data with third-party advertisers.
            </p>

            <h2 className="font-bold text-zinc-900 text-base pt-2">3. Data Security &amp; Supabase RLS</h2>
            <p>
              All user records are secured using enterprise-grade Row Level Security (RLS) policies in Supabase, ensuring that customers can only view and modify their own orders, addresses, and wishlist items.
            </p>
          </div>
        )}

        {page === 'terms' && (
          <div className="space-y-4 text-xs sm:text-sm text-zinc-700 leading-relaxed">
            <div className="flex items-center gap-3 pb-4 border-b border-zinc-200">
              <Lock className="w-7 h-7 text-[#EA580C]" />
              <div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">Terms &amp; Conditions</h1>
                <p className="text-xs text-zinc-500">Effective Date: December 2026</p>
              </div>
            </div>

            <h2 className="font-bold text-zinc-900 text-base pt-2">1. Acceptance of Terms</h2>
            <p>
              By accessing and purchasing from VexoKart, you agree to be bound by these Terms and Conditions, all applicable Indian laws and regulations, and agree that you are responsible for compliance with any applicable local laws.
            </p>

            <h2 className="font-bold text-zinc-900 text-base pt-2">2. Pricing &amp; GST Invoicing</h2>
            <p>
              All product prices listed on VexoKart are inclusive of applicable Goods and Services Tax (GST) in India. A valid GST tax invoice is generated automatically for every confirmed order and is available for download in your customer account.
            </p>

            <h2 className="font-bold text-zinc-900 text-base pt-2">3. Limitation of Liability</h2>
            <p>
              VexoKart shall not be liable for any indirect, incidental, or consequential damages arising from the use or inability to use our products or delivery services.
            </p>
          </div>
        )}

        {page === 'shipping' && (
          <div className="space-y-4 text-xs sm:text-sm text-zinc-700 leading-relaxed">
            <div className="flex items-center gap-3 pb-4 border-b border-zinc-200">
              <Truck className="w-7 h-7 text-[#EA580C]" />
              <div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">Shipping &amp; Delivery Policy</h1>
                <p className="text-xs text-zinc-500">Effective Date: December 2026</p>
              </div>
            </div>

            <h2 className="font-bold text-zinc-900 text-base pt-2">1. Dispatch &amp; Logistics Partners</h2>
            <p>
              VexoKart partners with premier Indian logistics providers via Shiprocket (including Delhivery, Blue Dart, Xpressbees, and Shadowfax) to ensure prompt and secure delivery across serviceable pin codes in India.
            </p>

            <h2 className="font-bold text-zinc-900 text-base pt-2">2. Shipping Charges &amp; Delivery Timelines</h2>
            <p>
              Orders at or above ₹{settings?.free_delivery_threshold ?? 499} qualify for free standard shipping. Standard orders below that threshold carry a ₹{settings?.delivery_fee ?? 49} delivery fee. Live tracking is available under &ldquo;Orders&rdquo; as soon as your AWB code is assigned.
            </p>
          </div>
        )}

        {page === 'returns' && (
          <div className="space-y-4 text-xs sm:text-sm text-zinc-700 leading-relaxed">
            <div className="flex items-center gap-3 pb-4 border-b border-zinc-200">
              <RotateCcw className="w-7 h-7 text-[#EA580C]" />
              <div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">Returns, Cancellations &amp; Refunds Policy</h1>
                <p className="text-xs text-zinc-500">Effective Date: December 2026</p>
              </div>
            </div>

            <h2 className="font-bold text-zinc-900 text-base pt-2">1. Order Cancellations</h2>
            <p>
              You may request cancellation for eligible orders before dispatch directly from your &ldquo;Orders&rdquo; dashboard. Once an order is shipped, cancellation is no longer possible, but you may initiate a return upon delivery.
            </p>

            <h2 className="font-bold text-zinc-900 text-base pt-2">2. {returnDays}-Day Return &amp; Replacement Window</h2>
            <p>
              Delivered items are eligible for return or replacement within {returnDays} days of delivery if they arrive defective, damaged, or incorrect. Refunds are issued either via original Razorpay online payment or verified bank transfer / UPI for COD orders.
            </p>
          </div>
        )}

        {page === 'contact' && (
          <div className="space-y-6 text-xs sm:text-sm text-zinc-700 leading-relaxed">
            <div className="flex items-center gap-3 pb-4 border-b border-zinc-200">
              <Mail className="w-7 h-7 text-[#EA580C]" />
              <div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">Contact Us</h1>
                <p className="text-xs text-zinc-500">Get in touch with the VexoKart support team</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              <div className="p-4 bg-zinc-50 rounded-2xl border border-zinc-200 space-y-1.5">
                <Mail className="w-5 h-5 text-[#EA580C]" />
                <p className="font-bold text-zinc-900">Support Email</p>
                <p className="text-zinc-600 font-mono text-xs break-all">{supportEmail}</p>
              </div>

              <div className="p-4 bg-zinc-50 rounded-2xl border border-zinc-200 space-y-1.5">
                <Phone className="w-5 h-5 text-[#EA580C]" />
                <p className="font-bold text-zinc-900">Customer Helpline</p>
                <p className="text-zinc-600 font-mono text-xs">{supportPhone}</p>
              </div>

              <div className="p-4 bg-zinc-50 rounded-2xl border border-zinc-200 space-y-1.5">
                <MapPin className="w-5 h-5 text-[#EA580C]" />
                <p className="font-bold text-zinc-900">Registered Office</p>
                <p className="text-zinc-600 text-xs">VexoKart Technologies, Bengaluru, Karnataka, India</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
