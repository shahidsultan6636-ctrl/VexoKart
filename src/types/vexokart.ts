export type UserRole = 'customer' | 'admin' | 'super_admin';

export type OrderStatus =
  | 'new'
  | 'confirmed'
  | 'ready_to_ship'
  | 'pickup_scheduled'
  | 'shipped'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'rto'
  | 'returned';

export type PaymentMethod = 'cod' | 'razorpay';
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded' | 'partially_refunded';

export type ProductStatus = 'draft' | 'published' | 'out_of_stock' | 'disabled';

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  avatar_url: string | null;
  default_pincode: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CustomerAddress {
  id: string;
  user_id: string;
  label: 'Home' | 'Work' | 'Other';
  full_name: string;
  phone: string;
  address_line1: string;
  address_line2?: string | null;
  landmark?: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
  is_default: boolean;
  created_at: string;
}

export interface CategoryItem {
  id: string;
  name: string;
  slug: string;
  parent_id: string | null;
  description: string | null;
  image_url: string | null;
  sort_order: number;
  is_active: boolean;
}

export interface ProductImageItem {
  id?: string;
  product_id?: string;
  image_url: string;
  alt_text: string | null;
  sort_order: number;
  is_primary: boolean;
}

export interface ProductVariantItem {
  id?: string;
  product_id?: string;
  variant_name: string;
  sku: string;
  mrp: number | null;
  selling_price: number | null;
  attributes: Record<string, string>;
  is_active: boolean;
}

export interface StorefrontProduct {
  id: string;
  category_id: string;
  category_name?: string;
  category_slug?: string;
  name: string;
  slug: string;
  sku: string;
  brand: string;
  description: string;
  keywords: string[];
  hsn_code: string | null;
  mrp: number;
  selling_price: number;
  discount_percent: number;
  gst_rate: number;
  weight_grams: number;
  length_cm: number;
  breadth_cm: number;
  height_cm: number;
  status: ProductStatus;
  is_featured: boolean;
  stock_quantity: number;
  low_stock_threshold?: number;
  primary_image_url: string | null;
  images: ProductImageItem[];
  variants: ProductVariantItem[];
  created_at?: string;
}

export interface CartItemHydrated {
  id: string;
  product_id: string;
  variant_id: string | null;
  variant_name: string | null;
  quantity: number;
  product_name: string;
  sku: string;
  brand: string;
  mrp: number;
  unit_price: number;
  gst_rate: number;
  line_total: number;
  stock_quantity: number;
  status: ProductStatus;
  primary_image_url: string | null;
}

export interface AppliedCouponInfo {
  code: string;
  discount_type: 'percentage' | 'fixed';
  discount_value: number;
  discount_amount: number;
}

export interface CartSummary {
  cart_id: string | null;
  items: CartItemHydrated[];
  item_count: number;
  subtotal: number;
  mrp_total: number;
  product_savings: number;
  coupon: AppliedCouponInfo | null;
  discount_amount: number;
  delivery_fee: number;
  free_delivery_threshold: number;
  amount_for_free_delivery: number;
  tax_amount: number;
  total_amount: number;
  cod_enabled: boolean;
  online_payment_enabled: boolean;
  razorpay_configured: boolean;
}

export interface CouponRecord {
  id: string;
  code: string;
  discount_type: 'percentage' | 'fixed';
  discount_value: number;
  min_order_amount: number;
  max_discount_amount: number | null;
  usage_limit: number | null;
  used_count: number;
  starts_at: string;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
}

export interface OrderItemRecord {
  id: string;
  order_id: string;
  product_id: string;
  variant_id: string | null;
  sku: string;
  product_name: string;
  quantity: number;
  unit_mrp: number;
  unit_price: number;
  gst_rate: number;
  tax_amount: number;
  line_total: number;
}

export interface PaymentRecord {
  id: string;
  order_id: string;
  provider: PaymentMethod;
  provider_order_id: string | null;
  provider_payment_id: string | null;
  amount: number;
  currency: string;
  status: string;
  method_detail: string | null;
  verified_at: string | null;
  created_at: string;
}

export interface ShipmentEventRecord {
  id: string;
  shipment_id: string;
  order_id: string;
  event_status: string;
  location: string | null;
  description: string | null;
  event_time: string;
  created_at: string;
}

export interface ShipmentRecord {
  id: string;
  order_id: string;
  provider: 'shiprocket' | 'delhivery' | 'shadowfax' | 'xpressbees' | 'bluedart';
  provider_order_id: string | null;
  provider_shipment_id: string | null;
  courier_company_id: number | null;
  courier_name: string | null;
  awb_code: string | null;
  tracking_url: string | null;
  status: string;
  weight_grams: number | null;
  declared_value: number | null;
  cod_amount: number | null;
  estimated_delivery_date: string | null;
  pickup_location_name?: string | null;
  length_cm?: number | null;
  breadth_cm?: number | null;
  height_cm?: number | null;
  created_at: string;
  updated_at: string;
}

export interface PickupRequestRecord {
  id: string;
  shipment_id: string;
  order_id: string;
  provider_pickup_id: string | null;
  pickup_status: string;
  scheduled_date: string | null;
  pickup_token_number: string | null;
  failure_reason: string | null;
  retry_count: number;
  requested_at: string;
  updated_at: string;
}

export interface ShippingLabelRecord {
  id: string;
  shipment_id: string;
  order_id: string;
  label_url: string | null;
  manifest_url: string | null;
  invoice_url: string | null;
  barcode_value: string | null;
  qr_payload: string | null;
  format: string;
  generated_at: string;
  reprint_count: number;
}

export interface CourierOption {
  courier_company_id: number;
  courier_name: string;
  rate: number;
  freight_charge: number;
  cod_charges: number;
  etd: string;
  estimated_delivery_days: string;
  rating: number;
  is_surface: boolean;
  cod: number;
}

export interface SellerAddressConfig {
  pickup_location_name: string;
  contact_name: string;
  phone: string;
  address_line1: string;
  address_line2?: string;
  city: string;
  state: string;
  pincode: string;
  email?: string;
}

export interface ShippingApiLogRecord {
  id: string;
  order_id: string | null;
  shipment_id: string | null;
  endpoint: string;
  method: string;
  http_status: number | null;
  success: boolean;
  error_message: string | null;
  duration_ms: number | null;
  created_at: string;
  request_summary?: Record<string, unknown>;
  response_summary?: Record<string, unknown>;
}

export interface OrderRecord {
  id: string;
  order_number: string;
  user_id: string;
  address_snapshot: {
    label?: string;
    full_name: string;
    phone: string;
    address_line1: string;
    address_line2?: string | null;
    landmark?: string | null;
    city: string;
    state: string;
    pincode: string;
    country?: string;
  };
  status: OrderStatus;
  payment_method: PaymentMethod;
  payment_status: PaymentStatus;
  subtotal: number;
  discount_amount: number;
  coupon_code: string | null;
  delivery_fee: number;
  tax_amount: number;
  total_amount: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  order_items: OrderItemRecord[];
  payments?: PaymentRecord[];
  shipments?: ShipmentRecord[];
  shipment_events?: ShipmentEventRecord[];
  pickup_requests?: PickupRequestRecord[];
  shipping_labels?: ShippingLabelRecord[];
}

export interface InventoryRecord {
  id: string;
  product_id: string;
  variant_id: string | null;
  stock_quantity: number;
  reserved_quantity: number;
  low_stock_threshold: number;
  last_adjusted_by: string | null;
  last_adjustment_reason: string | null;
  updated_at: string;
  product_name: string;
  product_sku: string;
  product_status: ProductStatus;
  selling_price: number;
}

export interface StockAdjustmentLog {
  id: string;
  admin_id: string | null;
  action: string;
  entity_id: string | null;
  details: {
    product_name?: string;
    sku?: string;
    previous_stock?: number;
    new_stock?: number;
    delta?: number;
    reason?: string;
  };
  created_at: string;
}

export interface WishlistEntry {
  id: string;
  product_id: string;
  variant_id: string | null;
  created_at: string;
  product: StorefrontProduct | null;
}

export interface RlsVerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface StoreSettingsPublic {
  store_name: string;
  tagline: string;
  delivery_fee: number;
  free_delivery_threshold: number;
  cod_enabled: boolean;
  online_payment_enabled: boolean;
  support_phone: string | null;
  support_email: string | null;
}

export interface IntegrationStatus {
  supabaseConfigured: boolean;
  supabaseSchemaReady: boolean;
  storageBucketReady: boolean;
  razorpayConfigured: boolean;
  shiprocketConfigured: boolean;
}

export interface StorefrontBootstrap {
  settings: StoreSettingsPublic;
  categories: CategoryItem[];
  products: StorefrontProduct[];
  integrationStatus: IntegrationStatus;
}

export type AppTab = 'home' | 'categories' | 'wishlist' | 'orders' | 'account' | 'admin';
