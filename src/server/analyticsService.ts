import { createServiceSupabaseClient } from './supabaseClient.js';
import { sanitizeText } from './security.js';
import type {
  AnalyticsDatePreset,
  CategorySalesItem,
  CompleteAnalyticsPayload,
  CustomerAnalyticsData,
  OrderAnalyticsData,
  PaymentReportData,
  ProductAnalyticsData,
  ProductPerformanceItem,
  ProfitCostReportData,
  SalesComparisonMetric,
  SalesOverviewMetrics,
  SalesTimeSeriesBucket,
  TimeSeriesInterval,
  TopCustomerItem,
} from '../types/vexokart.js';

// ─────────────────────────────────────────────────────────────────────────────
// DATE RANGE CALCULATION HELPERS
// ─────────────────────────────────────────────────────────────────────────────

export interface ResolvedDateRange {
  startDate: Date;
  endDate: Date;
  compareStartDate: Date;
  compareEndDate: Date;
}

export function resolveDateRanges(
  preset: AnalyticsDatePreset,
  customStart?: string,
  customEnd?: string
): ResolvedDateRange {
  const now = new Date();
  let start: Date;
  let end: Date = new Date(now);

  switch (preset) {
    case 'today': {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      break;
    }
    case '7d': {
      start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      break;
    }
    case '30d': {
      start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      break;
    }
    case 'this_month': {
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      break;
    }
    case '90d': {
      start = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      break;
    }
    case 'ytd': {
      start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      break;
    }
    case 'all': {
      start = new Date(2020, 0, 1);
      break;
    }
    case 'custom': {
      if (customStart && !isNaN(Date.parse(customStart))) {
        start = new Date(customStart);
      } else {
        start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      }
      if (customEnd && !isNaN(Date.parse(customEnd))) {
        end = new Date(customEnd);
      }
      break;
    }
    default: {
      start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      break;
    }
  }

  // Calculate equivalent previous period for comparison
  const durationMs = Math.max(1000, end.getTime() - start.getTime());
  const compareEnd = new Date(start.getTime());
  const compareStart = new Date(compareEnd.getTime() - durationMs);

  return {
    startDate: start,
    endDate: end,
    compareStartDate: compareStart,
    compareEndDate: compareEnd,
  };
}

function calculateMetricDelta(current: number, previous: number): SalesComparisonMetric {
  const delta = current - previous;
  let percentChange: number | null = null;
  if (previous > 0) {
    percentChange = Math.round(((current - previous) / previous) * 1000) / 10;
  } else if (current > 0 && previous === 0) {
    percentChange = 100;
  }
  return {
    current: Math.round(current * 100) / 100,
    previous: Math.round(previous * 100) / 100,
    delta: Math.round(delta * 100) / 100,
    percentChange,
  };
}

function maskEmail(email: string): string {
  if (!email || !email.includes('@')) return 'customer@***';
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0]}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

function maskPhone(phone?: string | null): string {
  if (!phone || phone.length < 10) return '••••••••••';
  const clean = phone.replace(/\D/g, '');
  if (clean.length >= 10) {
    return `${clean.slice(0, 2)}••••••${clean.slice(-2)}`;
  }
  return '••••••••••';
}

// ─────────────────────────────────────────────────────────────────────────────
// CORE AGGREGATION ENGINE
// ─────────────────────────────────────────────────────────────────────────────

export async function computeCompleteAnalytics(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  preset: AnalyticsDatePreset;
  startDate?: string;
  endDate?: string;
  interval?: TimeSeriesInterval;
}): Promise<CompleteAnalyticsPayload> {
  const { serviceClient, preset, startDate, endDate, interval = 'daily' } = params;
  const range = resolveDateRanges(preset, startDate, endDate);

  const startIso = range.startDate.toISOString();
  const endIso = range.endDate.toISOString();
  const compareStartIso = range.compareStartDate.toISOString();
  const compareEndIso = range.compareEndDate.toISOString();

  // 1. Fetch Current Period Orders
  const { data: currentOrdersRaw, error: ordErr } = await serviceClient
    .from('orders')
    .select(`
      id, order_number, user_id, status, payment_method, payment_status,
      subtotal, discount_amount, delivery_fee, tax_amount, total_amount,
      created_at, updated_at,
      order_items (
        id, product_id, variant_id, sku, product_name, quantity, unit_price, line_total
      ),
      payments (
        id, provider, status, amount, created_at, method_detail
      ),
      shipments (
        id, status, created_at, updated_at
      )
    `)
    .gte('created_at', startIso)
    .lte('created_at', endIso)
    .order('created_at', { ascending: true });

  if (ordErr) {
    throw new Error(`Failed to query orders for analytics: ${ordErr.message}`);
  }

  const currentOrders = currentOrdersRaw ?? [];

  // 2. Fetch Comparison Period Orders
  const { data: compareOrdersRaw } = await serviceClient
    .from('orders')
    .select('id, status, total_amount, subtotal, discount_amount, delivery_fee, created_at')
    .gte('created_at', compareStartIso)
    .lte('created_at', compareEndIso);

  const compareOrders = compareOrdersRaw ?? [];

  // 3. Fetch All-Time Catalog Data (Products, Categories, Inventory)
  const [
    { data: productsRaw },
    { data: categoriesRaw },
    { data: inventoryRaw },
    { data: profilesRaw },
    { data: refundsRaw },
  ] = await Promise.all([
    serviceClient
      .from('products')
      .select('id, name, sku, category_id, mrp, selling_price, cost_price, status, created_at'),
    serviceClient.from('categories').select('id, name, slug'),
    serviceClient
      .from('inventory')
      .select('id, product_id, stock_quantity, low_stock_threshold, variant_id'),
    serviceClient.from('profiles').select('id, full_name, email, phone, role, created_at'),
    serviceClient
      .from('refund_records')
      .select('id, order_id, amount, gateway, status, processed_at, created_at')
      .gte('created_at', startIso)
      .lte('created_at', endIso),
  ]);

  const products = productsRaw ?? [];
  const categories = categoriesRaw ?? [];
  const inventory = inventoryRaw ?? [];
  const profiles = profilesRaw ?? [];
  const refunds = refundsRaw ?? [];

  // Create lookups
  const categoryMap = new Map<string, string>();
  categories.forEach((c) => categoryMap.set(c.id, c.name));

  const stockMap = new Map<string, { stock: number; threshold: number }>();
  inventory.forEach((inv) => {
    if (!inv.variant_id) {
      stockMap.set(inv.product_id, {
        stock: Number(inv.stock_quantity || 0),
        threshold: Number(inv.low_stock_threshold || 5),
      });
    }
  });

  const profileMap = new Map<string, any>();
  profiles.forEach((p) => profileMap.set(p.id, p));

  // ─────────────────────────────────────────────────────────────────────────
  // A. SALES OVERVIEW COMPUTATION
  // ─────────────────────────────────────────────────────────────────────────

  let grossSales = 0;
  let totalDiscounts = 0;
  let deliveryCharges = 0;
  let cancelledOrdersCount = 0;
  let cancelledOrdersAmount = 0;
  let completedOrdersCount = 0;
  let prepaidOrdersCount = 0;
  let prepaidSalesAmount = 0;
  let codOrdersCount = 0;
  let codSalesAmount = 0;
  let totalOrderAmount = 0;

  for (const o of currentOrders) {
    const tot = Number(o.total_amount || 0);
    const disc = Number(o.discount_amount || 0);
    const deliv = Number(o.delivery_fee || 0);
    const isCancelled = o.status === 'cancelled';

    grossSales += tot + disc;
    totalDiscounts += disc;
    deliveryCharges += deliv;

    if (isCancelled) {
      cancelledOrdersCount += 1;
      cancelledOrdersAmount += tot;
    } else {
      completedOrdersCount += 1;
      totalOrderAmount += tot;

      if (o.payment_method === 'razorpay') {
        prepaidOrdersCount += 1;
        prepaidSalesAmount += tot;
      } else {
        codOrdersCount += 1;
        codSalesAmount += tot;
      }
    }
  }

  // Calculate completed refunds within date range
  const refundAmount = refunds
    .filter((r) => r.status === 'completed')
    .reduce((sum, r) => sum + Number(r.amount || 0), 0);

  // Net sales formula: Gross Sales - Total Discounts - Refunds - Cancelled Orders
  const netSales = Math.max(0, grossSales - totalDiscounts - refundAmount - cancelledOrdersAmount);
  const averageOrderValue =
    completedOrdersCount > 0 ? Math.round((totalOrderAmount / completedOrdersCount) * 100) / 100 : 0;

  const validSalesTotal = prepaidSalesAmount + codSalesAmount;
  const prepaidSharePercent =
    validSalesTotal > 0 ? Math.round((prepaidSalesAmount / validSalesTotal) * 1000) / 10 : 0;
  const codSharePercent =
    validSalesTotal > 0 ? Math.round((codSalesAmount / validSalesTotal) * 1000) / 10 : 0;

  // Comparison metrics with previous period
  let prevGross = 0;
  let prevNet = 0;
  let prevValidOrders = 0;

  for (const po of compareOrders) {
    const tot = Number(po.total_amount || 0);
    const disc = Number(po.discount_amount || 0);
    prevGross += tot + disc;
    if (po.status !== 'cancelled') {
      prevNet += tot;
      prevValidOrders += 1;
    }
  }
  const prevAOV = prevValidOrders > 0 ? prevNet / prevValidOrders : 0;

  const overview: SalesOverviewMetrics = {
    totalOrders: currentOrders.length,
    grossSales: Math.round(grossSales * 100) / 100,
    netSales: Math.round(netSales * 100) / 100,
    totalDiscounts: Math.round(totalDiscounts * 100) / 100,
    deliveryCharges: Math.round(deliveryCharges * 100) / 100,
    refundAmount: Math.round(refundAmount * 100) / 100,
    cancelledOrdersCount,
    cancelledOrdersAmount: Math.round(cancelledOrdersAmount * 100) / 100,
    averageOrderValue,
    prepaidOrdersCount,
    prepaidSalesAmount: Math.round(prepaidSalesAmount * 100) / 100,
    prepaidSharePercent,
    codOrdersCount,
    codSalesAmount: Math.round(codSalesAmount * 100) / 100,
    codSharePercent,
    completedOrdersCount,
    comparison: {
      grossSales: calculateMetricDelta(grossSales, prevGross),
      netSales: calculateMetricDelta(netSales, prevNet),
      totalOrders: calculateMetricDelta(currentOrders.length, compareOrders.length),
      averageOrderValue: calculateMetricDelta(averageOrderValue, prevAOV),
    },
  };

  // ─────────────────────────────────────────────────────────────────────────
  // B. TIME-SERIES CHARTS BUCKETING
  // ─────────────────────────────────────────────────────────────────────────

  const bucketMap = new Map<
    string,
    { label: string; gross: number; net: number; orders: number; units: number; timestamp: string }
  >();

  for (const o of currentOrders) {
    const createdDate = new Date(o.created_at);
    let key = '';
    let label = '';

    if (interval === 'daily') {
      key = createdDate.toISOString().slice(0, 10); // YYYY-MM-DD
      label = createdDate.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
    } else if (interval === 'weekly') {
      // Find start of week (Sunday)
      const d = new Date(createdDate);
      const day = d.getDay();
      d.setDate(d.getDate() - day);
      key = d.toISOString().slice(0, 10);
      label = `Wk of ${d.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}`;
    } else if (interval === 'monthly') {
      key = `${createdDate.getFullYear()}-${String(createdDate.getMonth() + 1).padStart(2, '0')}`;
      label = createdDate.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
    } else {
      // yearly
      key = String(createdDate.getFullYear());
      label = key;
    }

    if (!bucketMap.has(key)) {
      bucketMap.set(key, {
        label,
        gross: 0,
        net: 0,
        orders: 0,
        units: 0,
        timestamp: createdDate.toISOString(),
      });
    }

    const b = bucketMap.get(key)!;
    const tot = Number(o.total_amount || 0);
    const disc = Number(o.discount_amount || 0);
    b.gross += tot + disc;
    b.orders += 1;

    if (o.status !== 'cancelled') {
      b.net += tot;
    }

    for (const it of o.order_items ?? []) {
      b.units += Number(it.quantity || 0);
    }
  }

  // Sort buckets chronologically
  const sortedBucketKeys = Array.from(bucketMap.keys()).sort();
  const timeSeriesBuckets: SalesTimeSeriesBucket[] = sortedBucketKeys.map((k) => {
    const item = bucketMap.get(k)!;
    return {
      periodLabel: item.label,
      timestamp: item.timestamp,
      grossSales: Math.round(item.gross * 100) / 100,
      netSales: Math.round(item.net * 100) / 100,
      orderCount: item.orders,
      unitsSold: item.units,
    };
  });

  // ─────────────────────────────────────────────────────────────────────────
  // C. PRODUCT & CATEGORY ANALYTICS
  // ─────────────────────────────────────────────────────────────────────────

  const productAgg = new Map<
    string,
    { units: number; revenue: number; name: string; sku: string; productId: string }
  >();

  for (const o of currentOrders) {
    if (o.status === 'cancelled') continue;
    for (const it of o.order_items ?? []) {
      const pid = it.product_id;
      if (!productAgg.has(pid)) {
        productAgg.set(pid, {
          productId: pid,
          units: 0,
          revenue: 0,
          name: it.product_name,
          sku: it.sku,
        });
      }
      const p = productAgg.get(pid)!;
      p.units += Number(it.quantity || 0);
      p.revenue += Number(it.line_total || it.unit_price * it.quantity || 0);
    }
  }

  // Map all catalog products into performance items
  const allProductPerformances: ProductPerformanceItem[] = products.map((prod) => {
    const agg = productAgg.get(prod.id);
    const stockInfo = stockMap.get(prod.id) || { stock: 0, threshold: 5 };
    return {
      id: prod.id,
      name: prod.name,
      sku: prod.sku,
      categoryName: categoryMap.get(prod.category_id) || 'Uncategorized',
      mrp: Number(prod.mrp),
      sellingPrice: Number(prod.selling_price),
      costPrice: prod.cost_price ? Number(prod.cost_price) : null,
      unitsSold: agg ? agg.units : 0,
      revenue: agg ? Math.round(agg.revenue * 100) / 100 : 0,
      currentStock: stockInfo.stock,
      status: prod.status,
    };
  });

  // Best selling (highest units & revenue)
  const bestSelling = [...allProductPerformances]
    .filter((p) => p.unitsSold > 0)
    .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold)
    .slice(0, 10);

  // Lowest selling
  const lowestSelling = [...allProductPerformances]
    .sort((a, b) => a.unitsSold - b.unitsSold || a.revenue - b.revenue)
    .slice(0, 10);

  // Low stock products
  const lowStockProducts = products
    .filter((prod) => {
      const stockInfo = stockMap.get(prod.id);
      if (!stockInfo) return false;
      return stockInfo.stock > 0 && stockInfo.stock <= stockInfo.threshold;
    })
    .map((prod) => {
      const s = stockMap.get(prod.id)!;
      return {
        id: prod.id,
        name: prod.name,
        sku: prod.sku,
        stock: s.stock,
        threshold: s.threshold,
        status: prod.status,
      };
    });

  // Out of stock products
  const outOfStockProducts = products
    .filter((prod) => {
      const stockInfo = stockMap.get(prod.id);
      return prod.status === 'out_of_stock' || (stockInfo && stockInfo.stock <= 0);
    })
    .map((prod) => ({
      id: prod.id,
      name: prod.name,
      sku: prod.sku,
      status: prod.status,
    }));

  // Category sales breakdown
  const categoryAgg = new Map<string, { units: number; revenue: number; productCount: number }>();
  categories.forEach((c) => categoryAgg.set(c.id, { units: 0, revenue: 0, productCount: 0 }));

  products.forEach((prod) => {
    if (categoryAgg.has(prod.category_id)) {
      categoryAgg.get(prod.category_id)!.productCount += 1;
    }
  });

  allProductPerformances.forEach((item) => {
    const prod = products.find((p) => p.id === item.id);
    if (prod && categoryAgg.has(prod.category_id)) {
      const cat = categoryAgg.get(prod.category_id)!;
      cat.units += item.unitsSold;
      cat.revenue += item.revenue;
    }
  });

  const totalCatRevenue = Array.from(categoryAgg.values()).reduce((sum, c) => sum + c.revenue, 0);
  const categoryBreakdown: CategorySalesItem[] = categories.map((c) => {
    const stat = categoryAgg.get(c.id) || { units: 0, revenue: 0, productCount: 0 };
    return {
      categoryId: c.id,
      categoryName: c.name,
      unitsSold: stat.units,
      revenue: Math.round(stat.revenue * 100) / 100,
      sharePercent:
        totalCatRevenue > 0 ? Math.round((stat.revenue / totalCatRevenue) * 1000) / 10 : 0,
      productCount: stat.productCount,
    };
  }).sort((a, b) => b.revenue - a.revenue);

  const productAnalytics: ProductAnalyticsData = {
    bestSelling,
    lowestSelling,
    allProductPerformances,
    lowStockProducts,
    outOfStockProducts,
    categoryBreakdown,
  };

  // ─────────────────────────────────────────────────────────────────────────
  // D. ORDER STATUS & FULFILLMENT ANALYTICS
  // ─────────────────────────────────────────────────────────────────────────

  const statusMap: Record<string, { label: string; count: number; amount: number }> = {
    new: { label: 'New / Pending', count: 0, amount: 0 },
    confirmed: { label: 'Confirmed', count: 0, amount: 0 },
    ready_to_ship: { label: 'Ready to Ship', count: 0, amount: 0 },
    pickup_scheduled: { label: 'Packed / Pickup Scheduled', count: 0, amount: 0 },
    shipped: { label: 'Shipped', count: 0, amount: 0 },
    in_transit: { label: 'In Transit', count: 0, amount: 0 },
    out_for_delivery: { label: 'Out for Delivery', count: 0, amount: 0 },
    delivered: { label: 'Delivered', count: 0, amount: 0 },
    cancelled: { label: 'Cancelled', count: 0, amount: 0 },
    returned: { label: 'Returned', count: 0, amount: 0 },
    rto: { label: 'RTO (Returned to Origin)', count: 0, amount: 0 },
  };

  let totalDeliveryDurationMs = 0;
  let deliveredCountWithTimestamp = 0;

  for (const o of currentOrders) {
    const s = o.status || 'new';
    if (!statusMap[s]) {
      statusMap[s] = { label: s.replace(/_/g, ' '), count: 0, amount: 0 };
    }
    const entry = statusMap[s];
    entry.count += 1;
    entry.amount += Number(o.total_amount || 0);

    // Calculate delivery duration
    if (s === 'delivered') {
      const createdTime = new Date(o.created_at).getTime();
      const updatedTime = new Date(o.updated_at).getTime();
      if (updatedTime > createdTime) {
        totalDeliveryDurationMs += updatedTime - createdTime;
        deliveredCountWithTimestamp += 1;
      }
    }
  }

  const totalOrdersCount = Math.max(1, currentOrders.length);
  const byStatus: OrderAnalyticsData['byStatus'] = {};
  const statusFunnel: OrderAnalyticsData['statusFunnel'] = [];

  for (const [st, val] of Object.entries(statusMap)) {
    byStatus[st] = {
      label: val.label,
      count: val.count,
      amount: Math.round(val.amount * 100) / 100,
      percent: Math.round((val.count / totalOrdersCount) * 1000) / 10,
    };
    if (val.count > 0) {
      statusFunnel.push({
        status: st,
        label: val.label,
        count: val.count,
        amount: Math.round(val.amount * 100) / 100,
      });
    }
  }

  const avgDeliveryTimeDays =
    deliveredCountWithTimestamp > 0
      ? Math.round((totalDeliveryDurationMs / deliveredCountWithTimestamp / (1000 * 60 * 60 * 24)) * 10) / 10
      : null;

  const orderAnalytics: OrderAnalyticsData = {
    byStatus,
    avgProcessingTimeHours: null, // labeled as null if exact packing timestamp log is absent
    avgDeliveryTimeDays,
    statusFunnel,
  };

  // ─────────────────────────────────────────────────────────────────────────
  // E. CUSTOMER ANALYTICS & RETENTION
  // ─────────────────────────────────────────────────────────────────────────

  const customerProfiles = profiles.filter((p) => p.role === 'customer');
  const newCustomers = customerProfiles.filter((p) => {
    const cDate = new Date(p.created_at);
    return cDate >= range.startDate && cDate <= range.endDate;
  }).length;

  // Aggregate customer order behavior across current & past orders
  const customerOrderMap = new Map<
    string,
    { totalSpent: number; totalOrders: number; lastOrderDate: string }
  >();

  for (const o of currentOrders) {
    if (o.status === 'cancelled') continue;
    const uid = o.user_id;
    if (!customerOrderMap.has(uid)) {
      customerOrderMap.set(uid, {
        totalSpent: 0,
        totalOrders: 0,
        lastOrderDate: o.created_at,
      });
    }
    const c = customerOrderMap.get(uid)!;
    c.totalSpent += Number(o.total_amount || 0);
    c.totalOrders += 1;
    if (new Date(o.created_at) > new Date(c.lastOrderDate)) {
      c.lastOrderDate = o.created_at;
    }
  }

  const purchasingCustomers = customerOrderMap.size;
  let repeatCustomers = 0;
  const topCustomerList: TopCustomerItem[] = [];

  for (const [uid, stats] of customerOrderMap.entries()) {
    if (stats.totalOrders >= 2) {
      repeatCustomers += 1;
    }
    const prof = profileMap.get(uid);
    topCustomerList.push({
      id: uid,
      fullName: prof?.full_name || 'Customer',
      emailMasked: maskEmail(prof?.email || ''),
      phoneMasked: maskPhone(prof?.phone),
      totalSpent: Math.round(stats.totalSpent * 100) / 100,
      totalOrders: stats.totalOrders,
      lastOrderDate: stats.lastOrderDate,
      isRepeat: stats.totalOrders >= 2,
    });
  }

  topCustomerList.sort((a, b) => b.totalSpent - a.totalSpent);
  const repeatCustomerRate =
    purchasingCustomers > 0
      ? Math.round((repeatCustomers / purchasingCustomers) * 1000) / 10
      : 0;

  const customerAnalytics: CustomerAnalyticsData = {
    totalCustomers: customerProfiles.length,
    newCustomers,
    purchasingCustomers,
    repeatCustomers,
    repeatCustomerRate,
    topCustomers: topCustomerList.slice(0, 15),
  };

  // ─────────────────────────────────────────────────────────────────────────
  // F. PROFIT & COST REPORT (Rule: Never claim actual profit if cost is missing)
  // ─────────────────────────────────────────────────────────────────────────

  const productsWithCost = products.filter(
    (p) => p.cost_price !== null && p.cost_price !== undefined && Number(p.cost_price) >= 0
  );
  const costDataCoveragePercent =
    products.length > 0 ? Math.round((productsWithCost.length / products.length) * 100) : 0;
  const hasCostData = productsWithCost.length > 0;

  let recordedCostOfGoods: number | null = null;
  let estimatedGrossProfit: number | null = null;
  let estimatedNetProfit: number | null = null;
  let estimatedGrossMarginPercent: number | null = null;

  if (hasCostData) {
    let totalCogs = 0;
    let unitsWithCost = 0;
    for (const o of currentOrders) {
      if (o.status === 'cancelled') continue;
      for (const it of o.order_items ?? []) {
        const prod = products.find((p) => p.id === it.product_id);
        if (prod && prod.cost_price !== null && prod.cost_price !== undefined) {
          totalCogs += Number(prod.cost_price) * Number(it.quantity || 1);
          unitsWithCost += Number(it.quantity || 1);
        }
      }
    }
    if (unitsWithCost > 0) {
      recordedCostOfGoods = Math.round(totalCogs * 100) / 100;
      estimatedGrossProfit = Math.round((netSales - recordedCostOfGoods) * 100) / 100;
      estimatedNetProfit = Math.round((estimatedGrossProfit - deliveryCharges) * 100) / 100;
      if (netSales > 0) {
        estimatedGrossMarginPercent = Math.round((estimatedGrossProfit / netSales) * 1000) / 10;
      }
    }
  }

  const costMissingNote = hasCostData
    ? `Cost data recorded for ${costDataCoveragePercent}% of catalog products.`
    : 'Product purchase cost (COGS) is not recorded for catalog products. Actual net profit cannot be computed. Estimated revenue and sales margins are shown.';

  const profitAndCost: ProfitCostReportData = {
    hasCostData,
    costDataCoveragePercent,
    totalSellingRevenue: Math.round(grossSales * 100) / 100,
    totalDiscounts: Math.round(totalDiscounts * 100) / 100,
    totalShippingCollected: Math.round(deliveryCharges * 100) / 100,
    totalRefunds: Math.round(refundAmount * 100) / 100,
    recordedCostOfGoods,
    estimatedGrossProfit,
    estimatedNetProfit,
    estimatedGrossMarginPercent,
    costMissingNote,
  };

  // ─────────────────────────────────────────────────────────────────────────
  // G. PAYMENT REPORTS & RECONCILIATION
  // ─────────────────────────────────────────────────────────────────────────

  let razorpaySuccessCount = 0;
  let razorpaySuccessAmount = 0;
  let razorpayFailedCount = 0;
  let razorpayFailedAmount = 0;
  let razorpayPendingCount = 0;
  let razorpayPendingAmount = 0;
  let codPendingCount = 0;
  let codPendingAmount = 0;
  let codCollectedCount = 0;
  let codCollectedAmount = 0;

  for (const o of currentOrders) {
    const tot = Number(o.total_amount || 0);
    if (o.payment_method === 'razorpay') {
      if (o.payment_status === 'paid' || o.payment_status === 'refunded' || o.payment_status === 'partially_refunded') {
        razorpaySuccessCount += 1;
        razorpaySuccessAmount += tot;
      } else if (o.payment_status === 'failed') {
        razorpayFailedCount += 1;
        razorpayFailedAmount += tot;
      } else {
        razorpayPendingCount += 1;
        razorpayPendingAmount += tot;
      }
    } else {
      // COD
      if (o.payment_status === 'paid' || o.status === 'delivered') {
        codCollectedCount += 1;
        codCollectedAmount += tot;
      } else {
        codPendingCount += 1;
        codPendingAmount += tot;
      }
    }
  }

  const totalPaymentsExpected = currentOrders.filter((o) => o.status !== 'cancelled').length;
  const totalPaymentsReconciled = razorpaySuccessCount + codCollectedCount;
  const reconciliationRate =
    totalPaymentsExpected > 0
      ? Math.round((totalPaymentsReconciled / totalPaymentsExpected) * 1000) / 10
      : 0;

  const paymentReports: PaymentReportData = {
    razorpaySuccessCount,
    razorpaySuccessAmount: Math.round(razorpaySuccessAmount * 100) / 100,
    razorpayFailedCount,
    razorpayFailedAmount: Math.round(razorpayFailedAmount * 100) / 100,
    razorpayPendingCount,
    razorpayPendingAmount: Math.round(razorpayPendingAmount * 100) / 100,
    codPendingCount,
    codPendingAmount: Math.round(codPendingAmount * 100) / 100,
    codCollectedCount,
    codCollectedAmount: Math.round(codCollectedAmount * 100) / 100,
    refundsCount: refunds.length,
    refundsAmount: Math.round(refundAmount * 100) / 100,
    reconciliationRate,
  };

  return {
    dateRange: {
      preset,
      startDate: startIso,
      endDate: endIso,
      compareStartDate: compareStartIso,
      compareEndDate: compareEndIso,
    },
    overview,
    timeSeries: {
      interval,
      buckets: timeSeriesBuckets,
    },
    productAnalytics,
    orderAnalytics,
    customerAnalytics,
    profitAndCost,
    paymentReports,
    lastRefreshedAt: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CSV EXPORT GENERATOR
// ─────────────────────────────────────────────────────────────────────────────

function escapeCsvCell(val: any): string {
  if (val === null || val === undefined) return '""';
  const str = String(val).replace(/"/g, '""');
  return `"${str}"`;
}

export async function generateAnalyticsCsv(params: {
  serviceClient: NonNullable<ReturnType<typeof createServiceSupabaseClient>>;
  reportType: 'sales' | 'orders' | 'products';
  preset: AnalyticsDatePreset;
  startDate?: string;
  endDate?: string;
  statusFilter?: string;
}): Promise<{ filename: string; csvContent: string }> {
  const { serviceClient, reportType, preset, startDate, endDate, statusFilter } = params;
  const range = resolveDateRanges(preset, startDate, endDate);

  const startIso = range.startDate.toISOString();
  const endIso = range.endDate.toISOString();
  const dateStr = new Date().toISOString().slice(0, 10);

  if (reportType === 'sales') {
    let query = serviceClient
      .from('orders')
      .select(`
        id, order_number, user_id, status, payment_method, payment_status,
        subtotal, discount_amount, coupon_code, delivery_fee, tax_amount, total_amount,
        created_at,
        profiles:user_id (id, full_name, email, phone)
      `)
      .gte('created_at', startIso)
      .lte('created_at', endIso)
      .order('created_at', { ascending: false });

    if (statusFilter && statusFilter !== 'all') {
      query = query.eq('status', statusFilter);
    }

    const { data: rows } = await query;
    const orders = rows ?? [];

    const headers = [
      'Order Number',
      'Date (UTC)',
      'Customer Name',
      'Customer Email',
      'Customer Phone',
      'Fulfillment Status',
      'Payment Method',
      'Payment Status',
      'Subtotal (INR)',
      'Coupon Code',
      'Discount (INR)',
      'Delivery Fee (INR)',
      'GST Tax (INR)',
      'Total Amount (INR)',
    ];

    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const o of orders) {
      const prof = (o as any).profiles;
      lines.push(
        [
          o.order_number,
          o.created_at,
          prof?.full_name || 'Customer',
          prof?.email || '',
          prof?.phone || '',
          o.status,
          o.payment_method?.toUpperCase(),
          o.payment_status,
          Number(o.subtotal || 0).toFixed(2),
          o.coupon_code || '',
          Number(o.discount_amount || 0).toFixed(2),
          Number(o.delivery_fee || 0).toFixed(2),
          Number(o.tax_amount || 0).toFixed(2),
          Number(o.total_amount || 0).toFixed(2),
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    return {
      filename: `VexoKart_Sales_Report_${dateStr}.csv`,
      csvContent: lines.join('\n'),
    };
  }

  if (reportType === 'orders') {
    let query = serviceClient
      .from('orders')
      .select(`
        id, order_number, user_id, status, payment_method, payment_status,
        total_amount, delivery_fee, address_snapshot, created_at,
        shipments (id, courier_name, awb_code, status, tracking_url)
      `)
      .gte('created_at', startIso)
      .lte('created_at', endIso)
      .order('created_at', { ascending: false });

    if (statusFilter && statusFilter !== 'all') {
      query = query.eq('status', statusFilter);
    }

    const { data: rows } = await query;
    const orders = rows ?? [];

    const headers = [
      'Order Number',
      'Date (UTC)',
      'Status',
      'Payment Method',
      'Payment Status',
      'Total Amount (INR)',
      'Delivery Pincode',
      'City',
      'State',
      'Courier Name',
      'AWB Code',
      'Shipment Status',
      'Tracking URL',
    ];

    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const o of orders) {
      const addr = (o as any).address_snapshot || {};
      const ship = ((o as any).shipments ?? [])[0];
      lines.push(
        [
          o.order_number,
          o.created_at,
          o.status,
          o.payment_method?.toUpperCase(),
          o.payment_status,
          Number(o.total_amount || 0).toFixed(2),
          addr.pincode || '',
          addr.city || '',
          addr.state || '',
          ship?.courier_name || '',
          ship?.awb_code || '',
          ship?.status || '',
          ship?.tracking_url || '',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    return {
      filename: `VexoKart_Orders_Report_${dateStr}.csv`,
      csvContent: lines.join('\n'),
    };
  }

  // products report
  const analytics = await computeCompleteAnalytics({
    serviceClient,
    preset,
    startDate,
    endDate,
  });

  const headers = [
    'Product ID',
    'Product Name',
    'SKU',
    'Category',
    'MRP (INR)',
    'Selling Price (INR)',
    'Purchase Cost (INR)',
    'Units Sold',
    'Total Revenue (INR)',
    'Current Stock',
    'Catalog Status',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const p of analytics.productAnalytics.allProductPerformances) {
    lines.push(
      [
        p.id,
        p.name,
        p.sku,
        p.categoryName || '',
        p.mrp.toFixed(2),
        p.sellingPrice.toFixed(2),
        p.costPrice !== null && p.costPrice !== undefined ? p.costPrice.toFixed(2) : 'Not Recorded',
        p.unitsSold,
        p.revenue.toFixed(2),
        p.currentStock,
        p.status,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return {
    filename: `VexoKart_Product_Performance_${dateStr}.csv`,
    csvContent: lines.join('\n'),
  };
}
