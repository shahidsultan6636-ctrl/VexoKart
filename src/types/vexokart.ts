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
export type RazorpayMode = 'unconfigured' | 'test' | 'live';
export type ShiprocketMode = 'test' | 'production';
export type ShippingLabelLayout = 'a4' | 'thermal';
export type ShippingLabelSource = 'auto' | 'custom' | 'official';
export type RefundTrackingStatus =
  | 'none'
  | 'refund_requested'
  | 'refund_processing'
  | 'refunded'
  | 'partially_refunded';

export type GstInvoiceStatus = 'issued' | 'pending_gst_config' | 'cancelled' | 'credit_note_issued';
export type GstSupplyType = 'intra_state' | 'inter_state';

export interface GstRegisteredAddress {
  address_line1: string;
  address_line2?: string | null;
  city: string;
  state: string;
  state_code: string;
  pincode: string;
}

export interface GstSellerConfig {
  store_name: string;
  legal_business_name: string;
  gstin: string;
  registered_address: GstRegisteredAddress;
  seller_state: string;
  seller_state_code: string;
  invoice_prefix: string;
  invoice_fy_separator: string;
  logo_url: string | null;
  support_phone: string | null;
  support_email: string | null;
  is_gst_valid: boolean;
  validation_errors: string[];
}

export interface GstInvoiceLineItem {
  order_item_id?: string;
  product_id: string;
  sku: string;
  product_name: string;
  description: string | null;
  hsn_code: string | null;
  quantity: number;
  unit_price: number;
  gross_amount: number;
  discount_share: number;
  net_amount: number;
  taxable_value: number;
  gst_rate: number;
  cgst_rate: number;
  cgst_amount: number;
  sgst_rate: number;
  sgst_amount: number;
  igst_rate: number;
  igst_amount: number;
  total_tax: number;
  line_total: number;
}

export interface GstInvoiceRecord {
  id: string;
  order_id: string;
  user_id: string;
  invoice_number: string;
  financial_year: string;
  sequence_number: number;
  invoice_date: string;
  invoice_type: 'tax_invoice' | 'credit_note';
  invoice_status: GstInvoiceStatus;
  supply_type: GstSupplyType;
  place_of_supply: string;
  place_of_supply_code: string;
  seller_snapshot: {
    store_name: string;
    legal_business_name: string;
    gstin: string;
    registered_address: GstRegisteredAddress;
    seller_state: string;
    seller_state_code: string;
    logo_url: string | null;
    support_phone: string | null;
    support_email: string | null;
  };
  buyer_snapshot: {
    full_name: string;
    phone: string;
    billing_address: string;
    delivery_address: string;
    city: string;
    state: string;
    state_code: string;
    pincode: string;
  };
  line_items: GstInvoiceLineItem[];
  taxable_subtotal: number;
  discount_amount: number;
  shipping_taxable: number;
  shipping_gst_rate: number;
  shipping_cgst: number;
  shipping_sgst: number;
  shipping_igst: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  total_tax: number;
  round_off: number;
  grand_total: number;
  payment_method: PaymentMethod;
  payment_status_at_issue: string;
  transaction_id: string | null;
  trigger_event: string;
  credit_note_number: string | null;
  credit_note_date: string | null;
  cancellation_reason: string | null;
  warnings: string[];
  created_at: string;
  updated_at: string;
  order_number?: string;
  order_status?: OrderStatus;
  current_payment_status?: PaymentStatus;
  customer_downloadable?: boolean;
}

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
  cost_price?: number | null;
  discount_percent: number;
  gst_rate: number;
  weight_grams: number;
  length_cm: number;
  breadth_cm: number;
  height_cm: number;
  status: ProductStatus;
  is_featured: boolean;
  is_fragile?: boolean;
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
  razorpay_mode?: RazorpayMode;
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
  variant_title?: string | null;
  product_image_url?: string | null;
  sku: string;
  product_name: string;
  quantity: number;
  unit_mrp: number;
  unit_price: number;
  gst_rate: number;
  tax_amount: number;
  line_total: number;
  total_price?: number;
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
  updated_at?: string;
  failure_reason?: string | null;
  refund_status?: RefundTrackingStatus;
  refund_amount?: number | null;
  refund_reference?: string | null;
  refund_notes?: string | null;
  refund_updated_at?: string | null;
  razorpay_mode?: RazorpayMode;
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
  provider_status_code?: number | null;
  length_cm?: number | null;
  breadth_cm?: number | null;
  height_cm?: number | null;
  raw_response?: Record<string, unknown> | null;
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
  raw_response?: Record<string, unknown> | null;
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
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  cancelled_by?: string | null;
  stock_restored?: boolean;
  stock_restored_at?: string | null;
  created_at: string;
  updated_at: string;
  order_items: OrderItemRecord[];
  payments?: PaymentRecord[];
  shipments?: ShipmentRecord[];
  shipment_events?: ShipmentEventRecord[];
  pickup_requests?: PickupRequestRecord[];
  shipping_labels?: ShippingLabelRecord[];
  gst_invoice?: GstInvoiceRecord | null;
  return_requests?: ReturnRequestRecord[];
  refund_records?: RefundRecord[];
  cancellation_eligibility?: CancellationEligibility;
  cancellation_audit_logs?: CancellationAuditLogRecord[];
}

export type ReturnRequestType = 'return' | 'replacement' | 'cancellation';

export type ReturnRequestStatus =
  | 'requested'
  | 'approved'
  | 'rejected'
  | 'pending_verification'
  | 'failed'
  | 'pickup_scheduled'
  | 'picked_up'
  | 'received'
  | 'completed'
  | 'cancelled';

export type ReturnResolutionType = 'refund' | 'replacement' | 'store_credit' | 'cancellation';

export type RefundGateway = 'razorpay' | 'cod_manual' | 'store_credit';

export type RefundRecordStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface ReturnItemRecord {
  id: string;
  return_request_id: string;
  order_item_id: string;
  product_id: string;
  variant_id: string | null;
  variant_title?: string | null;
  product_name: string;
  sku: string;
  quantity: number;
  unit_price: number;
  refund_amount: number;
  total_price?: number;
  reason: string | null;
  condition: string | null;
  restocked: boolean;
  restocked_at: string | null;
  created_at: string;
}

export interface ReturnRequestRecord {
  id: string;
  request_number: string;
  order_id: string;
  user_id: string;
  type: ReturnRequestType;
  status: ReturnRequestStatus;
  reason: string;
  customer_notes: string | null;
  images: string[];
  admin_notes: string | null;
  rejection_reason: string | null;
  inspection_notes: string | null;
  pickup_details: {
    courier_name?: string;
    pickup_date?: string;
    tracking_number?: string;
    address?: string;
    contact_phone?: string;
    cancellation_state?: string;
    shiprocket_cancel_status?: string;
    shiprocket_error?: string | null;
    verified_shipment_status?: string | null;
    cancelled_at?: string | null;
    refund_status?: string | null;
    timeline?: CancellationTimelineEntry[];
  };
  pickup_courier_name?: string | null;
  pickup_date?: string | null;
  pickup_tracking_number?: string | null;
  replacement_order_id: string | null;
  resolution_type: ReturnResolutionType | null;
  requested_refund_amount: number;
  approved_refund_amount: number;
  cancellation_stage?: string | null;
  shiprocket_cancel_status?: string | null;
  shiprocket_error?: string | null;
  verified_shipment_status?: string | null;
  cancelled_at?: string | null;
  refund_status?: string | null;
  timeline?: CancellationTimelineEntry[];
  idempotency_key?: string | null;
  created_at: string;
  updated_at: string;
  return_items?: ReturnItemRecord[];
  order?: OrderRecord;
  orders?: OrderRecord;
  profiles?: {
    id?: string;
    full_name?: string;
    email?: string;
    phone?: string;
  };
  user_email?: string;
  user_name?: string;
  refund_record?: RefundRecord | null;
}

export interface RefundRecord {
  id: string;
  refund_number: string;
  order_id: string;
  payment_id: string | null;
  return_request_id: string | null;
  user_id: string;
  gateway: RefundGateway;
  provider_refund_id: string | null;
  gateway_refund_id?: string | null;
  manual_reference_number?: string | null;
  manual_payment_method?: string | null;
  amount: number;
  currency: string;
  status: RefundRecordStatus;
  failure_reason: string | null;
  notes: string | null;
  processed_by: string | null;
  processed_at: string | null;
  raw_payload?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  orders?: OrderRecord;
  order_number?: string;
  customer_name?: string;
}

export interface ReturnPolicyConfig {
  return_window_days: number;
  cancellation_window_hours: number;
  replacement_enabled: boolean;
  return_eligible_categories: string[];
  returnWindowDays?: number;
  cancellationWindowHours?: number;
  replacementEnabled?: boolean;
  returnEligibleCategories?: string[];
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

export interface BannerRecord {
  id: string;
  title: string;
  subtitle: string | null;
  image_url: string;
  target_url: string | null;
  placement: 'hero' | 'mid' | 'promo';
  sort_order: number;
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  created_at?: string;
  updated_at?: string;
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
  return_window_days?: number;
  social_links?: Record<string, string> | null;
}

export interface IntegrationStatus {
  supabaseConfigured: boolean;
  supabaseSchemaReady: boolean;
  storageBucketReady: boolean;
  razorpayConfigured: boolean;
  razorpayMode?: RazorpayMode;
  shiprocketConfigured: boolean;
}

export interface StorefrontBootstrap {
  settings: StoreSettingsPublic;
  categories: CategoryItem[];
  products: StorefrontProduct[];
  banners?: BannerRecord[];
  bestSellerIds?: string[];
  integrationStatus: IntegrationStatus;
}

export type OneClickStepState = 'pending' | 'completed' | 'skipped' | 'failed';

export interface OneClickWorkflowResponse {
  order: OrderRecord;
  shipment: ShipmentRecord | null;
  labelUrl: string | null;
  pickupRequest: PickupRequestRecord | null;
  partialSuccess: boolean;
  failedStep: 'create_order' | 'serviceability' | 'assign_awb' | 'generate_label' | 'request_pickup' | null;
  error: string | null;
  diagnostic: Record<string, unknown> | null;
  canRetryLabel: boolean;
  canRetryPickup: boolean;
  labelReady: boolean;
  isTestMode?: boolean;
  simulated?: boolean;
  shiprocketMode?: ShiprocketMode;
  steps: {
    shiprocketOrderCreated: {
      status: OneClickStepState;
      detail: string;
      orderId?: string | null;
      shipmentId?: string | null;
      reused?: boolean;
    };
    courierAssigned: {
      status: OneClickStepState;
      detail: string;
      courierId?: number | null;
      courierName?: string | null;
    };
    awbGenerated: {
      status: OneClickStepState;
      detail: string;
      awbCode?: string | null;
      reused?: boolean;
    };
    shippingLabelGenerated: {
      status: OneClickStepState;
      detail: string;
      labelUrl?: string | null;
      reused?: boolean;
    };
    pickupRequested: {
      status: OneClickStepState;
      detail: string;
    };
    pickupConfirmed: {
      status: OneClickStepState;
      detail: string;
      pickupToken?: string | null;
      scheduledDate?: string | null;
    };
  };
}

export type AppTab =
  | 'home'
  | 'categories'
  | 'wishlist'
  | 'orders'
  | 'account'
  | 'admin'
  | 'about'
  | 'privacy'
  | 'terms'
  | 'shipping'
  | 'returns'
  | 'contact';

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 9: ADVANCED ANALYTICS & BUSINESS INTELLIGENCE TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type AnalyticsDatePreset =
  | 'today'
  | '7d'
  | '30d'
  | 'this_month'
  | '90d'
  | 'ytd'
  | 'all'
  | 'custom';

export type TimeSeriesInterval = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface SalesComparisonMetric {
  current: number;
  previous: number;
  delta: number;
  percentChange: number | null;
}

export interface SalesOverviewMetrics {
  totalOrders: number;
  grossSales: number;
  netSales: number;
  totalDiscounts: number;
  deliveryCharges: number;
  refundAmount: number;
  cancelledOrdersCount: number;
  cancelledOrdersAmount: number;
  averageOrderValue: number;
  prepaidOrdersCount: number;
  prepaidSalesAmount: number;
  prepaidSharePercent: number;
  codOrdersCount: number;
  codSalesAmount: number;
  codSharePercent: number;
  completedOrdersCount: number;
  comparison?: {
    grossSales: SalesComparisonMetric;
    netSales: SalesComparisonMetric;
    totalOrders: SalesComparisonMetric;
    averageOrderValue: SalesComparisonMetric;
  };
}

export interface SalesTimeSeriesBucket {
  periodLabel: string;
  timestamp: string;
  grossSales: number;
  netSales: number;
  orderCount: number;
  unitsSold: number;
}

export interface ProductPerformanceItem {
  id: string;
  name: string;
  sku: string;
  categoryName?: string;
  mrp: number;
  sellingPrice: number;
  costPrice?: number | null;
  unitsSold: number;
  revenue: number;
  currentStock: number;
  status: ProductStatus;
}

export interface CategorySalesItem {
  categoryId: string;
  categoryName: string;
  unitsSold: number;
  revenue: number;
  sharePercent: number;
  productCount: number;
}

export interface ProductAnalyticsData {
  bestSelling: ProductPerformanceItem[];
  lowestSelling: ProductPerformanceItem[];
  allProductPerformances: ProductPerformanceItem[];
  lowStockProducts: Array<{
    id: string;
    name: string;
    sku: string;
    stock: number;
    threshold: number;
    status: ProductStatus;
  }>;
  outOfStockProducts: Array<{
    id: string;
    name: string;
    sku: string;
    status: ProductStatus;
  }>;
  categoryBreakdown: CategorySalesItem[];
}

export interface OrderAnalyticsData {
  byStatus: Record<
    string,
    {
      label: string;
      count: number;
      amount: number;
      percent: number;
    }
  >;
  avgProcessingTimeHours: number | null;
  avgDeliveryTimeDays: number | null;
  statusFunnel: Array<{
    status: string;
    label: string;
    count: number;
    amount: number;
  }>;
}

export interface TopCustomerItem {
  id: string;
  fullName: string;
  emailMasked: string;
  phoneMasked: string;
  totalSpent: number;
  totalOrders: number;
  lastOrderDate: string;
  isRepeat: boolean;
}

export interface CustomerAnalyticsData {
  totalCustomers: number;
  newCustomers: number;
  purchasingCustomers: number;
  repeatCustomers: number;
  repeatCustomerRate: number;
  topCustomers: TopCustomerItem[];
}

export interface ProfitCostReportData {
  hasCostData: boolean;
  costDataCoveragePercent: number;
  totalSellingRevenue: number;
  totalDiscounts: number;
  totalShippingCollected: number;
  totalRefunds: number;
  recordedCostOfGoods: number | null;
  estimatedGrossProfit: number | null;
  estimatedNetProfit: number | null;
  estimatedGrossMarginPercent: number | null;
  costMissingNote: string;
}

export interface PaymentReportData {
  razorpaySuccessCount: number;
  razorpaySuccessAmount: number;
  razorpayFailedCount: number;
  razorpayFailedAmount: number;
  razorpayPendingCount: number;
  razorpayPendingAmount: number;
  codPendingCount: number;
  codPendingAmount: number;
  codCollectedCount: number;
  codCollectedAmount: number;
  refundsCount: number;
  refundsAmount: number;
  reconciliationRate: number;
}

export interface CompleteAnalyticsPayload {
  dateRange: {
    preset: AnalyticsDatePreset;
    startDate: string;
    endDate: string;
    comparePreset?: AnalyticsDatePreset;
    compareStartDate?: string;
    compareEndDate?: string;
  };
  overview: SalesOverviewMetrics;
  timeSeries: {
    interval: TimeSeriesInterval;
    buckets: SalesTimeSeriesBucket[];
  };
  productAnalytics: ProductAnalyticsData;
  orderAnalytics: OrderAnalyticsData;
  customerAnalytics: CustomerAnalyticsData;
  profitAndCost: ProfitCostReportData;
  paymentReports: PaymentReportData;
  lastRefreshedAt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 11: SMART ORDER CANCELLATION SYSTEM TYPES
// ─────────────────────────────────────────────────────────────────────────────

export interface CancellationTimelineEntry {
  step: string;
  label: string;
  status: 'done' | 'pending' | 'failed' | 'blocked';
  timestamp: string;
  detail?: string;
}

export interface CancellationEligibility {
  eligible: boolean;
  isDispatched: boolean;
  hasActiveRequest: boolean;
  mode: 'direct' | 'shiprocket_cancel' | 'blocked_dispatched' | 'blocked_terminal' | 'blocked_active_request';
  code:
    | 'ELIGIBLE_DIRECT'
    | 'ELIGIBLE_SHIPROCKET_PRE_DISPATCH'
    | 'ALREADY_DISPATCHED'
    | 'ALREADY_CANCELLED'
    | 'DUPLICATE_REQUEST';
  stageLabel: string;
  blockReason: string | null;
  adminBlockReason: string | null;
  shipmentStatus: string | null;
  hasAwb: boolean;
  awbCode: string | null;
  hasPickupScheduled: boolean;
  refundPreview: {
    refundEligible: boolean;
    gateway: 'razorpay' | 'cod_manual' | 'none';
    amount: number;
    label: string;
  };
}

export interface CancellationAuditLogRecord {
  id: string;
  order_id: string;
  return_request_id: string | null;
  actor_id: string | null;
  actor_role: 'customer' | 'admin' | 'system';
  event_type: string;
  previous_order_status: string | null;
  next_order_status: string | null;
  shipment_status: string | null;
  shiprocket_response?: Record<string, unknown> | null;
  stock_restored_qty: number;
  refund_id: string | null;
  message: string;
  created_at: string;
}

export interface NotificationRecord {
  id: string;
  user_id: string;
  order_id: string | null;
  channel: string;
  title: string;
  message: string;
  status: string;
  is_read: boolean;
  sent_at: string | null;
  created_at: string;
}


