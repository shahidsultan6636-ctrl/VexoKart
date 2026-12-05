import crypto from 'crypto';
import { type NextFunction, type Request, type Response, Router } from 'express';
import {
  createAnonSupabaseClient,
  createServiceSupabaseClient,
  createUserSupabaseClient,
  isSupabaseConfigured,
} from './supabaseClient.js';
import { DEFAULT_STORE_SETTINGS } from './categoriesSeed.js';
import { sanitizeText } from './security.js';
import type {
  AppliedCouponInfo,
  CartItemHydrated,
  CartSummary,
} from '../types/vexokart.js';
import {
  createRazorpayOrderApi,
  fetchRazorpayPaymentApi,
  finalizeVerifiedRazorpayOrder,
  getRazorpayCredentials,
  getRazorpayMode,
  isRazorpayConfigured,
  sanitizeOrderForClient,
  verifyRazorpayCheckoutSignature,
} from './razorpayService.js';
import {
  attachGstInvoicesToOrders,
  enrichInvoiceAccess,
  fetchGstInvoiceForOrder,
  generateGstInvoicePdfBuffer,
  isInvoiceDownloadableForCustomer,
} from './gstInvoiceService.js';
import {
  attachCancellationMetaToOrders,
  evaluateOrderCancellationEligibility,
  executeCustomerCancellation,
  fetchFullOrderForCancellation,
} from './cancellationService.js';
import { resolveEffectiveShiprocketMode } from './shiprocketService.js';

interface AuthedRequest extends Request {
  accessToken?: string;
  userId?: string;
  userEmail?: string;
}

const IN_FLIGHT_CHECKOUT_LOCKS = new Map<string, boolean>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 10 ? token : null;
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!isSupabaseConfigured()) {
    return res.status(503).json({
      error: 'Authentication requires Supabase configuration.',
      code: 'SUPABASE_NOT_CONFIGURED',
    });
  }
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Please sign in to continue.' });

  const anon = createAnonSupabaseClient();
  if (!anon) return res.status(503).json({ error: 'Supabase unavailable.' });

  const { data, error } = await anon.auth.getUser(token);
  if (error || !data?.user) {
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }

  req.accessToken = token;
  req.userId = data.user.id;
  req.userEmail = data.user.email ?? undefined;
  return next();
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function computeAuthoritativeCart(
  userId: string,
  accessToken: string,
  rawCouponCode?: string
): Promise<{
  summary: CartSummary;
  couponRecord: any | null;
  couponError: string | null;
}> {
  const userClient = createUserSupabaseClient(accessToken);
  const serviceClient = createServiceSupabaseClient();
  if (!userClient || !serviceClient) {
    throw new Error('Supabase server clients are not configured.');
  }

  let { data: cart } = await userClient
    .from('carts')
    .select('id, pincode')
    .eq('user_id', userId)
    .maybeSingle();

  if (!cart) {
    const { data: created } = await serviceClient
      .from('carts')
      .insert({ user_id: userId })
      .select('id, pincode')
      .single();
    cart = created;
  }

  const [itemsRes, settingsRes] = await Promise.all([
    cart
      ? userClient
          .from('cart_items')
          .select(`
            id, product_id, variant_id, quantity,
            products:product_id (
              id, name, sku, brand, mrp, selling_price, gst_rate, status,
              product_images (image_url, sort_order, is_primary),
              product_variants (id, variant_name, sku, mrp, selling_price, is_active),
              inventory (stock_quantity, variant_id)
            )
          `)
          .eq('cart_id', cart.id)
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    serviceClient
      .from('store_settings')
      .select(
        'delivery_fee, free_delivery_threshold, cod_enabled, online_payment_enabled'
      )
      .limit(1)
      .maybeSingle(),
  ]);

  const settings = settingsRes.data || DEFAULT_STORE_SETTINGS;
  const baseDeliveryFee = Number(settings.delivery_fee ?? 49);
  const freeThreshold = Number(settings.free_delivery_threshold ?? 499);
  const codEnabled = settings.cod_enabled !== false;
  const onlineEnabled = Boolean(settings.online_payment_enabled);
  const razorpayConfigured = isRazorpayConfigured();
  const razorpayMode = getRazorpayMode();

  const items: CartItemHydrated[] = [];
  let subtotal = 0;
  let mrpTotal = 0;
  let taxAmount = 0;
  let itemCount = 0;

  for (const row of itemsRes.data ?? []) {
    const prod = (row as any).products;
    if (!prod) continue;

    const variants = prod.product_variants ?? [];
    const matchedVariant = row.variant_id
      ? variants.find((v: any) => v.id === row.variant_id)
      : null;

    const images = [...(prod.product_images ?? [])].sort(
      (a: any, b: any) => a.sort_order - b.sort_order
    );
    const primaryImg = images.find((i: any) => i.is_primary) || images[0] || null;
    const baseInv =
      (prod.inventory ?? []).find((inv: any) => !inv.variant_id) || prod.inventory?.[0];

    const unitPrice = Number(matchedVariant?.selling_price ?? prod.selling_price);
    const unitMrp = Number(matchedVariant?.mrp ?? prod.mrp);
    const gstRate = Number(prod.gst_rate ?? 0);
    const qty = Number(row.quantity);
    const lineTotal = roundMoney(unitPrice * qty);
    const lineMrp = roundMoney(unitMrp * qty);
    const lineIncludedTax =
      gstRate > 0 ? roundMoney((lineTotal * gstRate) / (100 + gstRate)) : 0;

    subtotal = roundMoney(subtotal + lineTotal);
    mrpTotal = roundMoney(mrpTotal + lineMrp);
    taxAmount = roundMoney(taxAmount + lineIncludedTax);
    itemCount += qty;

    items.push({
      id: row.id,
      product_id: row.product_id,
      variant_id: row.variant_id,
      variant_name: matchedVariant?.variant_name ?? null,
      quantity: qty,
      product_name: prod.name,
      sku: matchedVariant?.sku || prod.sku,
      brand: prod.brand,
      mrp: unitMrp,
      unit_price: unitPrice,
      gst_rate: gstRate,
      line_total: lineTotal,
      stock_quantity: Number(baseInv?.stock_quantity ?? 0),
      status: prod.status,
      primary_image_url: primaryImg?.image_url ?? null,
    });
  }

  let couponRecord: any | null = null;
  let appliedCoupon: AppliedCouponInfo | null = null;
  let couponError: string | null = null;
  let discountAmount = 0;

  const cleanCode = sanitizeText(rawCouponCode, 40).toUpperCase();
  if (cleanCode && subtotal > 0) {
    const { data: coupon } = await serviceClient
      .from('coupons')
      .select('*')
      .ilike('code', cleanCode)
      .maybeSingle();

    if (!coupon) {
      couponError = `Coupon "${cleanCode}" was not found.`;
    } else if (!coupon.is_active) {
      couponError = `Coupon "${cleanCode}" is currently inactive.`;
    } else if (coupon.starts_at && new Date(coupon.starts_at) > new Date()) {
      couponError = `Coupon "${cleanCode}" is not active yet.`;
    } else if (coupon.expires_at && new Date(coupon.expires_at) <= new Date()) {
      couponError = `Coupon "${cleanCode}" has expired.`;
    } else if (coupon.usage_limit !== null && coupon.used_count >= coupon.usage_limit) {
      couponError = `Coupon "${cleanCode}" has reached its usage limit.`;
    } else if (subtotal < Number(coupon.min_order_amount)) {
      couponError = `Minimum order of ₹${Number(coupon.min_order_amount).toLocaleString('en-IN')} required for "${cleanCode}".`;
    } else {
      let computed = 0;
      if (coupon.discount_type === 'percentage') {
        computed = roundMoney((subtotal * Number(coupon.discount_value)) / 100);
        if (coupon.max_discount_amount !== null) {
          computed = Math.min(computed, Number(coupon.max_discount_amount));
        }
      } else {
        computed = roundMoney(Number(coupon.discount_value));
      }
      discountAmount = Math.min(subtotal, Math.max(0, roundMoney(computed)));
      couponRecord = coupon;
      appliedCoupon = {
        code: coupon.code,
        discount_type: coupon.discount_type,
        discount_value: Number(coupon.discount_value),
        discount_amount: discountAmount,
      };
    }
  }

  const discountedSubtotal = Math.max(0, roundMoney(subtotal - discountAmount));
  const deliveryFee =
    items.length === 0
      ? 0
      : discountedSubtotal >= freeThreshold
      ? 0
      : baseDeliveryFee;
  const amountForFreeDelivery =
    items.length === 0 || discountedSubtotal >= freeThreshold
      ? 0
      : roundMoney(freeThreshold - discountedSubtotal);

  const totalAmount = roundMoney(discountedSubtotal + deliveryFee);

  return {
    summary: {
      cart_id: cart?.id ?? null,
      items,
      item_count: itemCount,
      subtotal,
      mrp_total: mrpTotal,
      product_savings: Math.max(0, roundMoney(mrpTotal - subtotal)),
      coupon: appliedCoupon,
      discount_amount: discountAmount,
      delivery_fee: deliveryFee,
      free_delivery_threshold: freeThreshold,
      amount_for_free_delivery: amountForFreeDelivery,
      tax_amount: taxAmount,
      total_amount: totalAmount,
      cod_enabled: codEnabled,
      online_payment_enabled: onlineEnabled,
      razorpay_configured: razorpayConfigured,
      razorpay_mode: razorpayMode,
    },
    couponRecord,
    couponError,
  };
}

async function safelyDeductInventory(
  items: CartItemHydrated[],
  userId: string,
  orderNumber: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const serviceClient = createServiceSupabaseClient();
  if (!serviceClient) return { ok: false, error: 'Database service client unavailable.' };

  const deducted: Array<{ inventoryId: string; previousQty: number; deductedQty: number; productId: string }> = [];

  for (const item of items) {
    if (item.status !== 'published') {
      // Rollback any prior deductions
      for (const d of deducted) {
        await serviceClient
          .from('inventory')
          .update({ stock_quantity: d.previousQty })
          .eq('id', d.inventoryId);
      }
      return {
        ok: false,
        error: `"${item.product_name}" is no longer available for purchase.`,
      };
    }

    const { data: inv } = await serviceClient
      .from('inventory')
      .select('id, stock_quantity')
      .eq('product_id', item.product_id)
      .is('variant_id', null)
      .maybeSingle();

    if (!inv || inv.stock_quantity < item.quantity) {
      for (const d of deducted) {
        await serviceClient
          .from('inventory')
          .update({ stock_quantity: d.previousQty })
          .eq('id', d.inventoryId);
      }
      return {
        ok: false,
        error: `Insufficient stock for "${item.product_name}". Only ${inv?.stock_quantity ?? 0} left.`,
      };
    }

    const nextQty = inv.stock_quantity - item.quantity;
    const { data: updatedRows, error: updErr } = await serviceClient
      .from('inventory')
      .update({
        stock_quantity: nextQty,
        last_adjusted_by: userId,
        last_adjustment_reason: `Order ${orderNumber} placed (-${item.quantity})`,
      })
      .eq('id', inv.id)
      .eq('stock_quantity', inv.stock_quantity)
      .select('id');

    if (updErr || !updatedRows || updatedRows.length === 0) {
      for (const d of deducted) {
        await serviceClient
          .from('inventory')
          .update({ stock_quantity: d.previousQty })
          .eq('id', d.inventoryId);
      }
      return {
        ok: false,
        error: `Stock changed while placing order for "${item.product_name}". Please review your cart and try again.`,
      };
    }

    deducted.push({
      inventoryId: inv.id,
      previousQty: inv.stock_quantity,
      deductedQty: item.quantity,
      productId: item.product_id,
    });

    if (nextQty === 0) {
      await serviceClient
        .from('products')
        .update({ status: 'out_of_stock' })
        .eq('id', item.product_id)
        .eq('status', 'published');
    }
  }

  return { ok: true };
}

function generateOrderNumber(prefix = 'VK'): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}

export function createCartAndCheckoutRouter(): Router {
  const router = Router();

  // 1. CART ROUTES
  router.get('/cart', requireAuth, async (req: AuthedRequest, res: Response) => {
    try {
      const coupon = sanitizeText(req.query.coupon, 40);
      const { summary, couponError } = await computeAuthoritativeCart(
        req.userId!,
        req.accessToken!,
        coupon
      );
      return res.json({ cart: summary, couponError });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Unable to load cart.' });
    }
  });

  router.post('/cart/items', requireAuth, async (req: AuthedRequest, res: Response) => {
    const productId = sanitizeText(req.body?.productId, 64);
    const variantId = sanitizeText(req.body?.variantId, 64) || null;
    const quantity = Math.max(1, Math.min(50, Math.round(Number(req.body?.quantity ?? 1))));

    if (!productId) return res.status(400).json({ error: 'Product ID is required.' });

    const serviceClient = createServiceSupabaseClient();
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!serviceClient || !userClient) {
      return res.status(503).json({ error: 'Supabase unavailable.' });
    }

    const { data: prod } = await serviceClient
      .from('products')
      .select('id, name, status')
      .eq('id', productId)
      .maybeSingle();

    if (!prod || prod.status !== 'published') {
      return res.status(400).json({ error: 'This product is currently unavailable.' });
    }

    const { data: inv } = await serviceClient
      .from('inventory')
      .select('stock_quantity')
      .eq('product_id', productId)
      .is('variant_id', null)
      .maybeSingle();

    const availableStock = Number(inv?.stock_quantity ?? 0);
    if (availableStock <= 0) {
      return res.status(400).json({ error: `${prod.name} is currently out of stock.` });
    }

    let { data: cart } = await userClient
      .from('carts')
      .select('id')
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!cart) {
      const { data: created } = await serviceClient
        .from('carts')
        .insert({ user_id: req.userId! })
        .select('id')
        .single();
      cart = created;
    }

    if (!cart) return res.status(500).json({ error: 'Unable to initialize cart.' });

    let existingQuery = userClient
      .from('cart_items')
      .select('id, quantity')
      .eq('cart_id', cart.id)
      .eq('product_id', productId);

    existingQuery = variantId
      ? existingQuery.eq('variant_id', variantId)
      : existingQuery.is('variant_id', null);

    const { data: existing } = await existingQuery.maybeSingle();

    const targetQty = Math.min(50, (existing?.quantity ?? 0) + quantity);
    if (targetQty > availableStock) {
      return res.status(400).json({
        error: `Only ${availableStock} unit(s) of ${prod.name} available in stock.`,
      });
    }

    if (existing) {
      const { error } = await userClient
        .from('cart_items')
        .update({ quantity: targetQty })
        .eq('id', existing.id);
      if (error) return res.status(400).json({ error: error.message });
    } else {
      const { error } = await userClient.from('cart_items').insert({
        cart_id: cart.id,
        product_id: productId,
        variant_id: variantId,
        quantity: targetQty,
      });
      if (error) return res.status(400).json({ error: error.message });
    }

    const coupon = sanitizeText(req.body?.couponCode, 40);
    const { summary } = await computeAuthoritativeCart(req.userId!, req.accessToken!, coupon);
    return res.status(201).json({ cart: summary });
  });

  router.patch('/cart/items/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
    const itemId = sanitizeText(req.params.id, 64);
    const quantity = Math.round(Number(req.body?.quantity));
    const coupon = sanitizeText(req.body?.couponCode, 40);

    const userClient = createUserSupabaseClient(req.accessToken!);
    const serviceClient = createServiceSupabaseClient();
    if (!userClient || !serviceClient) {
      return res.status(503).json({ error: 'Supabase unavailable.' });
    }

    if (!Number.isFinite(quantity) || quantity <= 0) {
      await userClient.from('cart_items').delete().eq('id', itemId);
      const { summary } = await computeAuthoritativeCart(req.userId!, req.accessToken!, coupon);
      return res.json({ cart: summary });
    }

    if (quantity > 50) {
      return res.status(400).json({ error: 'Maximum 50 units allowed per item.' });
    }

    const { data: item } = await userClient
      .from('cart_items')
      .select('id, product_id')
      .eq('id', itemId)
      .maybeSingle();

    if (!item) return res.status(404).json({ error: 'Cart item not found.' });

    const { data: inv } = await serviceClient
      .from('inventory')
      .select('stock_quantity')
      .eq('product_id', item.product_id)
      .is('variant_id', null)
      .maybeSingle();

    const availableStock = Number(inv?.stock_quantity ?? 0);
    if (quantity > availableStock) {
      return res.status(400).json({
        error: `Only ${availableStock} unit(s) available in stock.`,
      });
    }

    const { error } = await userClient
      .from('cart_items')
      .update({ quantity })
      .eq('id', itemId);

    if (error) return res.status(400).json({ error: error.message });

    const { summary } = await computeAuthoritativeCart(req.userId!, req.accessToken!, coupon);
    return res.json({ cart: summary });
  });

  router.delete('/cart/items/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
    const itemId = sanitizeText(req.params.id, 64);
    const coupon = sanitizeText(req.query.coupon, 40);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    await userClient.from('cart_items').delete().eq('id', itemId);
    const { summary } = await computeAuthoritativeCart(req.userId!, req.accessToken!, coupon);
    return res.json({ cart: summary });
  });

  router.post('/cart/from-wishlist', requireAuth, async (req: AuthedRequest, res: Response) => {
    const productId = sanitizeText(req.body?.productId, 64);
    if (!productId) return res.status(400).json({ error: 'Product ID is required.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    const serviceClient = createServiceSupabaseClient();
    if (!userClient || !serviceClient) {
      return res.status(503).json({ error: 'Supabase unavailable.' });
    }

    const { data: prod } = await serviceClient
      .from('products')
      .select('id, name, status')
      .eq('id', productId)
      .maybeSingle();

    if (!prod || prod.status !== 'published') {
      return res.status(400).json({ error: 'This product is currently out of stock or unavailable.' });
    }

    const { data: inv } = await serviceClient
      .from('inventory')
      .select('stock_quantity')
      .eq('product_id', productId)
      .is('variant_id', null)
      .maybeSingle();

    if (!inv || inv.stock_quantity <= 0) {
      return res.status(400).json({ error: `${prod.name} is currently out of stock.` });
    }

    const { data: cart } = await userClient
      .from('carts')
      .select('id')
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!cart) return res.status(400).json({ error: 'Cart unavailable.' });

    const { data: existing } = await userClient
      .from('cart_items')
      .select('id, quantity')
      .eq('cart_id', cart.id)
      .eq('product_id', productId)
      .is('variant_id', null)
      .maybeSingle();

    if (existing) {
      const nextQty = Math.min(inv.stock_quantity, existing.quantity + 1);
      await userClient.from('cart_items').update({ quantity: nextQty }).eq('id', existing.id);
    } else {
      await userClient.from('cart_items').insert({
        cart_id: cart.id,
        product_id: productId,
        variant_id: null,
        quantity: 1,
      });
    }

    const { data: wishlist } = await userClient
      .from('wishlists')
      .select('id')
      .eq('user_id', req.userId!)
      .maybeSingle();
    if (wishlist) {
      await userClient
        .from('wishlist_items')
        .delete()
        .eq('wishlist_id', wishlist.id)
        .eq('product_id', productId);
    }

    const { summary } = await computeAuthoritativeCart(req.userId!, req.accessToken!);
    return res.json({ cart: summary });
  });

  router.post('/cart/apply-coupon', requireAuth, async (req: AuthedRequest, res: Response) => {
    const code = sanitizeText(req.body?.code, 40).toUpperCase();
    const { summary, couponError } = await computeAuthoritativeCart(
      req.userId!,
      req.accessToken!,
      code
    );
    if (couponError) {
      return res.status(400).json({ error: couponError, cart: summary });
    }
    return res.json({ cart: summary });
  });

  // 2. CHECKOUT: CASH ON DELIVERY (COD)
  router.post('/checkout/cod', requireAuth, async (req: AuthedRequest, res: Response) => {
    const addressId = sanitizeText(req.body?.addressId, 64);
    const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase();
    const notes = sanitizeText(req.body?.notes, 300);
    const idempotencyKey = sanitizeText(req.body?.idempotencyKey, 64);

    if (!addressId) return res.status(400).json({ error: 'Please select a delivery address.' });
    if (!idempotencyKey || idempotencyKey.length < 8) {
      return res.status(400).json({ error: 'Invalid checkout request token. Please refresh and retry.' });
    }

    const lockKey = `${req.userId}:${idempotencyKey}`;
    if (IN_FLIGHT_CHECKOUT_LOCKS.get(lockKey)) {
      return res.status(409).json({ error: 'Order submission already in progress.' });
    }
    IN_FLIGHT_CHECKOUT_LOCKS.set(lockKey, true);

    try {
      const serviceClient = createServiceSupabaseClient();
      const userClient = createUserSupabaseClient(req.accessToken!);
      if (!serviceClient || !userClient) {
        return res.status(503).json({ error: 'Supabase unavailable.' });
      }

      // Prevent duplicate orders using idempotency key stored in payments.provider_order_id
      const codProviderOrderId = `cod_${idempotencyKey}`;
      const { data: existingPayment } = await serviceClient
        .from('payments')
        .select('order_id')
        .eq('user_id', req.userId!)
        .eq('provider_order_id', codProviderOrderId)
        .maybeSingle();

      if (existingPayment?.order_id) {
        const { data: existingOrder } = await serviceClient
          .from('orders')
          .select('*, order_items (*), payments (*)')
          .eq('id', existingPayment.order_id)
          .single();
        return res.status(200).json({
          order: sanitizeOrderForClient(existingOrder),
          duplicatePrevented: true,
        });
      }

      // Verify ownership of selected delivery address
      const { data: address } = await userClient
        .from('addresses')
        .select('*')
        .eq('id', addressId)
        .eq('user_id', req.userId!)
        .maybeSingle();

      if (!address) {
        return res.status(400).json({ error: 'Selected delivery address was not found.' });
      }

      const { summary, couponRecord, couponError } = await computeAuthoritativeCart(
        req.userId!,
        req.accessToken!,
        couponCode
      );

      if (!summary.cod_enabled) {
        return res.status(400).json({ error: 'Cash on Delivery is currently disabled by the store.' });
      }
      if (summary.items.length === 0) {
        return res.status(400).json({ error: 'Your cart is empty.' });
      }
      if (couponCode && couponError) {
        return res.status(400).json({ error: couponError });
      }

      const { data: settingsRow } = await serviceClient
        .from('store_settings')
        .select('invoice_prefix')
        .limit(1)
        .maybeSingle();

      const orderNumber = generateOrderNumber(settingsRow?.invoice_prefix || 'VK');

      // Safely deduct inventory with optimistic concurrency & rollback on conflict
      const stockRes = await safelyDeductInventory(summary.items, req.userId!, orderNumber);
      if (stockRes.ok === false) {
        return res.status(409).json({ error: stockRes.error });
      }

      const addressSnapshot = {
        label: address.label,
        full_name: address.full_name,
        phone: address.phone,
        address_line1: address.address_line1,
        address_line2: address.address_line2,
        landmark: address.landmark,
        city: address.city,
        state: address.state,
        pincode: address.pincode,
        country: address.country,
      };

      const { data: order, error: orderErr } = await serviceClient
        .from('orders')
        .insert({
          order_number: orderNumber,
          user_id: req.userId!,
          address_snapshot: addressSnapshot,
          status: 'new',
          payment_method: 'cod',
          payment_status: 'pending',
          subtotal: summary.subtotal,
          discount_amount: summary.discount_amount,
          coupon_code: summary.coupon?.code ?? null,
          delivery_fee: summary.delivery_fee,
          tax_amount: summary.tax_amount,
          total_amount: summary.total_amount,
          notes: notes || null,
        })
        .select('*')
        .single();

      if (orderErr || !order) {
        return res.status(500).json({ error: orderErr?.message || 'Failed to create order.' });
      }

      const orderItemsPayload = summary.items.map((item) => {
        const lineTax =
          item.gst_rate > 0
            ? roundMoney((item.line_total * item.gst_rate) / (100 + item.gst_rate))
            : 0;
        return {
          order_id: order.id,
          product_id: item.product_id,
          variant_id: item.variant_id,
          sku: item.sku,
          product_name: item.variant_name
            ? `${item.product_name} (${item.variant_name})`
            : item.product_name,
          quantity: item.quantity,
          unit_mrp: item.mrp,
          unit_price: item.unit_price,
          gst_rate: item.gst_rate,
          tax_amount: lineTax,
          line_total: item.line_total,
        };
      });

      await serviceClient.from('order_items').insert(orderItemsPayload);

      await serviceClient.from('payments').insert({
        order_id: order.id,
        user_id: req.userId!,
        provider: 'cod',
        provider_order_id: codProviderOrderId,
        amount: summary.total_amount,
        currency: 'INR',
        status: 'cod_pending',
        method_detail: 'Cash on Delivery',
      });

      if (couponRecord && summary.discount_amount > 0) {
        await serviceClient.from('coupon_usage').insert({
          coupon_id: couponRecord.id,
          user_id: req.userId!,
          order_id: order.id,
          discount_applied: summary.discount_amount,
        });
        await serviceClient
          .from('coupons')
          .update({ used_count: Number(couponRecord.used_count) + 1 })
          .eq('id', couponRecord.id);
      }

      if (summary.cart_id) {
        await serviceClient.from('cart_items').delete().eq('cart_id', summary.cart_id);
      }

      await serviceClient.from('notifications').insert({
        user_id: req.userId!,
        order_id: order.id,
        channel: 'in_app',
        title: `Order ${orderNumber} Placed`,
        message: `Your COD order for ₹${summary.total_amount.toLocaleString('en-IN')} has been received.`,
        status: 'sent',
        sent_at: new Date().toISOString(),
      });

      const { data: fullOrder } = await serviceClient
        .from('orders')
        .select('*, order_items (*), payments (*)')
        .eq('id', order.id)
        .single();

      return res.status(201).json({ order: sanitizeOrderForClient(fullOrder) });
    } finally {
      IN_FLIGHT_CHECKOUT_LOCKS.delete(lockKey);
    }
  });

  // 3. CHECKOUT: RAZORPAY CREATE ORDER & SERVER-SIDE VERIFICATION
  router.post('/checkout/razorpay/create-order', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { keyId } = getRazorpayCredentials();
    if (!isRazorpayConfigured()) {
      return res.status(503).json({
        error:
          'Razorpay credentials (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on the server yet. Add your Razorpay Test Mode keys (rzp_test_...) in Secrets to enable online payments.',
        code: 'RAZORPAY_NOT_CONFIGURED',
      });
    }

    const addressId = sanitizeText(req.body?.addressId, 64);
    const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase();
    const notes = sanitizeText(req.body?.notes, 300);
    const idempotencyKey = sanitizeText(req.body?.idempotencyKey, 64);

    if (!addressId) return res.status(400).json({ error: 'Please select a delivery address.' });
    if (!idempotencyKey || idempotencyKey.length < 8) {
      return res.status(400).json({ error: 'Invalid checkout request token. Please refresh and retry.' });
    }

    const lockKey = `${req.userId}:rzp_${idempotencyKey}`;
    if (IN_FLIGHT_CHECKOUT_LOCKS.get(lockKey)) {
      return res.status(409).json({ error: 'Razorpay payment initialization already in progress.' });
    }
    IN_FLIGHT_CHECKOUT_LOCKS.set(lockKey, true);

    try {
      const serviceClient = createServiceSupabaseClient();
      const userClient = createUserSupabaseClient(req.accessToken!);
      if (!serviceClient || !userClient) {
        return res.status(503).json({ error: 'Supabase unavailable.' });
      }

      // Duplicate order prevention for identical checkout idempotencyKey
      const { data: recentPayments } = await serviceClient
        .from('payments')
        .select('id, order_id, provider_order_id, amount, status, raw_payload, orders (*)')
        .eq('user_id', req.userId!)
        .eq('provider', 'razorpay')
        .order('created_at', { ascending: false })
        .limit(15);

      const dupPayment = (recentPayments ?? []).find(
        (p: any) => p?.raw_payload?.idempotency_key === idempotencyKey
      );
      if (dupPayment?.orders) {
        const dupOrder = dupPayment.orders as any;
        if (dupOrder.payment_status === 'paid') {
          return res.status(409).json({
            error: `Order ${dupOrder.order_number} has already been paid.`,
          });
        }
        if (dupOrder.status !== 'cancelled' && dupPayment.provider_order_id && dupPayment.status === 'pending') {
          return res.status(200).json({
            orderId: dupOrder.id,
            orderNumber: dupOrder.order_number,
            razorpayOrderId: dupPayment.provider_order_id,
            amountPaise: Math.round(Number(dupOrder.total_amount) * 100),
            currency: 'INR',
            keyId,
            razorpayMode: getRazorpayMode(),
            duplicatePrevented: true,
          });
        }
      }

      const { data: address } = await userClient
        .from('addresses')
        .select('*')
        .eq('id', addressId)
        .eq('user_id', req.userId!)
        .maybeSingle();

      if (!address) return res.status(400).json({ error: 'Delivery address not found.' });

      const { summary, couponError } = await computeAuthoritativeCart(
        req.userId!,
        req.accessToken!,
        couponCode
      );

      if (!summary.online_payment_enabled) {
        return res.status(400).json({ error: 'Online payment is currently disabled in Store Settings.' });
      }
      if (summary.items.length === 0) return res.status(400).json({ error: 'Your cart is empty.' });
      if (couponCode && couponError) return res.status(400).json({ error: couponError });

      for (const item of summary.items) {
        if (item.status !== 'published' || item.stock_quantity < item.quantity) {
          return res.status(409).json({
            error: `Insufficient stock for "${item.product_name}". Only ${item.stock_quantity} left.`,
          });
        }
      }

      const { data: settingsRow } = await serviceClient
        .from('store_settings')
        .select('invoice_prefix')
        .limit(1)
        .maybeSingle();

      const orderNumber = generateOrderNumber(settingsRow?.invoice_prefix || 'VK');
      const amountPaise = Math.round(summary.total_amount * 100);
      if (amountPaise < 100) {
        return res.status(400).json({ error: 'Minimum online payable amount is ₹1.00.' });
      }

      const rzpRes = await createRazorpayOrderApi({
        amountPaise,
        receipt: orderNumber,
        notes: {
          vexokart_user_id: req.userId!,
          vexokart_order_number: orderNumber,
          idempotency_key: idempotencyKey,
        },
      });

      if (rzpRes.ok === false) {
        return res.status(rzpRes.status).json({ error: rzpRes.error });
      }
      const rzpData = rzpRes.data;

      const { data: order, error: orderErr } = await serviceClient
        .from('orders')
        .insert({
          order_number: orderNumber,
          user_id: req.userId!,
          address_snapshot: {
            label: address.label,
            full_name: address.full_name,
            phone: address.phone,
            address_line1: address.address_line1,
            address_line2: address.address_line2,
            landmark: address.landmark,
            city: address.city,
            state: address.state,
            pincode: address.pincode,
            country: address.country,
          },
          status: 'new',
          payment_method: 'razorpay',
          payment_status: 'pending',
          subtotal: summary.subtotal,
          discount_amount: summary.discount_amount,
          coupon_code: summary.coupon?.code ?? null,
          delivery_fee: summary.delivery_fee,
          tax_amount: summary.tax_amount,
          total_amount: summary.total_amount,
          notes: notes || null,
        })
        .select('*')
        .single();

      if (orderErr || !order) {
        return res.status(500).json({ error: orderErr?.message || 'Failed to record pending order.' });
      }

      await serviceClient.from('order_items').insert(
        summary.items.map((item) => ({
          order_id: order.id,
          product_id: item.product_id,
          variant_id: item.variant_id,
          sku: item.sku,
          product_name: item.variant_name
            ? `${item.product_name} (${item.variant_name})`
            : item.product_name,
          quantity: item.quantity,
          unit_mrp: item.mrp,
          unit_price: item.unit_price,
          gst_rate: item.gst_rate,
          tax_amount:
            item.gst_rate > 0
              ? roundMoney((item.line_total * item.gst_rate) / (100 + item.gst_rate))
              : 0,
          line_total: item.line_total,
        }))
      );

      await serviceClient.from('payments').insert({
        order_id: order.id,
        user_id: req.userId!,
        provider: 'razorpay',
        provider_order_id: rzpData.id,
        amount: summary.total_amount,
        currency: 'INR',
        status: 'pending',
        method_detail: 'Razorpay Checkout Initiated',
        raw_payload: {
          razorpay_order_id: rzpData.id,
          amount: rzpData.amount,
          currency: rzpData.currency,
          idempotency_key: idempotencyKey,
          razorpay_mode: getRazorpayMode(),
          is_retry: false,
        },
      });

      return res.status(201).json({
        orderId: order.id,
        orderNumber: order.order_number,
        razorpayOrderId: rzpData.id,
        amountPaise,
        currency: 'INR',
        keyId,
        razorpayMode: getRazorpayMode(),
      });
    } finally {
      IN_FLIGHT_CHECKOUT_LOCKS.delete(lockKey);
    }
  });

  // 3b. Verify Razorpay Payment (HMAC signature + live Razorpay API status & amount check)
  router.post('/checkout/razorpay/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { keySecret } = getRazorpayCredentials();
    if (!isRazorpayConfigured()) {
      return res.status(503).json({ error: 'Razorpay is not configured on the server.' });
    }

    const razorpayOrderId = sanitizeText(req.body?.razorpay_order_id, 100);
    const razorpayPaymentId = sanitizeText(req.body?.razorpay_payment_id, 100);
    const razorpaySignature = sanitizeText(req.body?.razorpay_signature, 200);

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return res.status(400).json({ error: 'Missing Razorpay payment verification parameters.' });
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: paymentRow } = await serviceClient
      .from('payments')
      .select('*, orders (*)')
      .eq('provider_order_id', razorpayOrderId)
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!paymentRow) {
      return res.status(404).json({ error: 'Payment record not found.' });
    }

    if (paymentRow.status === 'captured' && paymentRow.orders?.payment_status === 'paid') {
      const { data: existingOrder } = await serviceClient
        .from('orders')
        .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
        .eq('id', paymentRow.order_id)
        .single();
      return res.json({ order: sanitizeOrderForClient(existingOrder), duplicatePrevented: true });
    }

    const sigValid = verifyRazorpayCheckoutSignature(
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      keySecret
    );

    if (!sigValid) {
      const prevRaw =
        paymentRow.raw_payload && typeof paymentRow.raw_payload === 'object'
          ? paymentRow.raw_payload
          : {};
      await serviceClient
        .from('payments')
        .update({
          status: 'failed',
          provider_payment_id: razorpayPaymentId,
          raw_payload: {
            ...prevRaw,
            failure_reason: 'HMAC payment signature verification failed.',
            updated_at: new Date().toISOString(),
          },
        })
        .eq('id', paymentRow.id);

      await serviceClient
        .from('orders')
        .update({ payment_status: 'failed' })
        .eq('id', paymentRow.order_id)
        .neq('payment_status', 'paid');

      return res.status(400).json({ error: 'Payment signature verification failed. Order remains unpaid.' });
    }

    // Never trust frontend success alone: verify live status & exact amount from Razorpay API
    const rzpPaymentRes = await fetchRazorpayPaymentApi(razorpayPaymentId);
    if (rzpPaymentRes.ok === false) {
      return res.status(rzpPaymentRes.status).json({
        error: `Signature matched, but server could not confirm live payment status with Razorpay: ${rzpPaymentRes.error}`,
      });
    }

    const finalizeRes = await finalizeVerifiedRazorpayOrder({
      orderId: paymentRow.order_id,
      paymentRowId: paymentRow.id,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      verifiedPayment: rzpPaymentRes.data,
      source: 'checkout_verify',
    });

    if (!finalizeRes.ok) {
      return res.status(finalizeRes.statusCode).json({
        error: finalizeRes.error,
        paymentStatus: finalizeRes.paymentStatus,
      });
    }

    return res.json({
      order: finalizeRes.order,
      duplicatePrevented: finalizeRes.duplicatePrevented,
    });
  });

  // 3c. Record Failed or User-Cancelled Razorpay Checkout Attempt (never marks paid)
  router.post('/checkout/razorpay/mark-failed', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.body?.orderId, 64);
    const razorpayOrderId = sanitizeText(req.body?.razorpayOrderId, 100);
    const razorpayPaymentId = sanitizeText(req.body?.razorpayPaymentId, 100) || null;
    const cancelled = Boolean(req.body?.cancelled);
    const rawReason = sanitizeText(req.body?.reason, 200);
    const failureReason =
      rawReason ||
      (cancelled
        ? 'Payment checkout dismissed/cancelled by customer before completion.'
        : 'Payment failed at Razorpay gateway.');

    if (!orderId && !razorpayOrderId) {
      return res.status(400).json({ error: 'Order reference is required.' });
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    let paymentQuery = serviceClient
      .from('payments')
      .select('*, orders (*)')
      .eq('user_id', req.userId!)
      .eq('provider', 'razorpay')
      .order('created_at', { ascending: false })
      .limit(1);

    if (razorpayOrderId) {
      paymentQuery = paymentQuery.eq('provider_order_id', razorpayOrderId);
    } else if (orderId && UUID_RE.test(orderId)) {
      paymentQuery = paymentQuery.eq('order_id', orderId);
    } else {
      return res.status(400).json({ error: 'Invalid order identifier.' });
    }

    const { data: paymentRows } = await paymentQuery;
    const paymentRow = paymentRows?.[0];
    if (!paymentRow || !paymentRow.orders) {
      return res.status(404).json({ error: 'Payment attempt not found.' });
    }

    // Never downgrade a paid order or captured payment
    if (paymentRow.orders.payment_status === 'paid' || paymentRow.status === 'captured') {
      const { data: existingOrder } = await serviceClient
        .from('orders')
        .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
        .eq('id', paymentRow.order_id)
        .single();
      return res.json({ order: sanitizeOrderForClient(existingOrder), alreadyPaid: true });
    }

    const prevRaw =
      paymentRow.raw_payload && typeof paymentRow.raw_payload === 'object'
        ? paymentRow.raw_payload
        : {};

    await serviceClient
      .from('payments')
      .update({
        status: 'failed',
        ...(razorpayPaymentId && !paymentRow.provider_payment_id
          ? { provider_payment_id: razorpayPaymentId }
          : {}),
        method_detail: cancelled ? 'Checkout Cancelled' : 'Razorpay Payment Failed',
        raw_payload: {
          ...prevRaw,
          failure_reason: failureReason,
          cancelled_by_user: cancelled,
          updated_at: new Date().toISOString(),
        },
      })
      .eq('id', paymentRow.id)
      .neq('status', 'captured');

    await serviceClient
      .from('orders')
      .update({ payment_status: 'failed' })
      .eq('id', paymentRow.order_id)
      .neq('payment_status', 'paid');

    const { data: updatedOrder } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
      .eq('id', paymentRow.order_id)
      .single();

    return res.json({ ok: true, order: sanitizeOrderForClient(updatedOrder) });
  });

  // 3d. Retry Razorpay Payment on an Existing Unpaid / Failed Order (strict DB amount)
  router.post('/orders/:id/retry-payment', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const { keyId } = getRazorpayCredentials();
    if (!isRazorpayConfigured()) {
      return res.status(503).json({
        error: 'Razorpay is not configured on the server. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Secrets.',
        code: 'RAZORPAY_NOT_CONFIGURED',
      });
    }

    const lockKey = `${req.userId}:retry_${orderId}`;
    if (IN_FLIGHT_CHECKOUT_LOCKS.get(lockKey)) {
      return res.status(409).json({ error: 'Payment retry is already in progress for this order.' });
    }
    IN_FLIGHT_CHECKOUT_LOCKS.set(lockKey, true);

    try {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const [{ data: order }, { data: settingsRow }] = await Promise.all([
        serviceClient
          .from('orders')
          .select('*, order_items (*), payments (*)')
          .eq('id', orderId)
          .eq('user_id', req.userId!)
          .maybeSingle(),
        serviceClient
          .from('store_settings')
          .select('online_payment_enabled')
          .limit(1)
          .maybeSingle(),
      ]);

      if (!order) return res.status(404).json({ error: 'Order not found.' });
      if (!settingsRow?.online_payment_enabled) {
        return res.status(400).json({ error: 'Online payment is currently disabled by the store.' });
      }
      if (order.payment_method !== 'razorpay') {
        return res.status(400).json({ error: 'Only Razorpay online orders can be retried online.' });
      }
      if (order.payment_status === 'paid' || (order.payments ?? []).some((p: any) => p.status === 'captured')) {
        return res.status(409).json({ error: 'This order is already paid.' });
      }
      if (order.status === 'cancelled') {
        return res.status(400).json({ error: 'Cancelled orders cannot be paid again.' });
      }

      // Check current product stock before opening Razorpay Checkout
      for (const item of order.order_items ?? []) {
        const [{ data: prod }, { data: inv }] = await Promise.all([
          serviceClient.from('products').select('id, status').eq('id', item.product_id).maybeSingle(),
          serviceClient
            .from('inventory')
            .select('stock_quantity')
            .eq('product_id', item.product_id)
            .is('variant_id', null)
            .maybeSingle(),
        ]);
        const available = Number(inv?.stock_quantity ?? 0);
        if (!prod || prod.status !== 'published' || available < Number(item.quantity)) {
          return res.status(409).json({
            error: `"${item.product_name}" is out of stock or has only ${available} unit(s) left.`,
          });
        }
      }

      const amountPaise = Math.round(Number(order.total_amount) * 100);
      if (amountPaise < 100) {
        return res.status(400).json({ error: 'Minimum online payable amount is ₹1.00.' });
      }

      const retryKey = crypto.randomUUID();
      const rzpRes = await createRazorpayOrderApi({
        amountPaise,
        receipt: `${order.order_number}-R${Date.now().toString().slice(-4)}`.slice(0, 40),
        notes: {
          vexokart_user_id: req.userId!,
          vexokart_order_id: order.id,
          vexokart_order_number: order.order_number,
          retry_key: retryKey,
        },
      });

      if (rzpRes.ok === false) {
        return res.status(rzpRes.status).json({ error: rzpRes.error });
      }

      await serviceClient.from('payments').insert({
        order_id: order.id,
        user_id: req.userId!,
        provider: 'razorpay',
        provider_order_id: rzpRes.data.id,
        amount: Number(order.total_amount),
        currency: 'INR',
        status: 'pending',
        method_detail: 'Razorpay Retry Initiated',
        raw_payload: {
          razorpay_order_id: rzpRes.data.id,
          amount: rzpRes.data.amount,
          currency: rzpRes.data.currency,
          idempotency_key: retryKey,
          razorpay_mode: getRazorpayMode(),
          is_retry: true,
        },
      });

      await serviceClient
        .from('orders')
        .update({ payment_status: 'pending' })
        .eq('id', order.id)
        .neq('payment_status', 'paid');

      return res.status(201).json({
        orderId: order.id,
        orderNumber: order.order_number,
        razorpayOrderId: rzpRes.data.id,
        amountPaise,
        currency: 'INR',
        keyId,
        razorpayMode: getRazorpayMode(),
      });
    } finally {
      IN_FLIGHT_CHECKOUT_LOCKS.delete(lockKey);
    }
  });

  // 4. CUSTOMER ORDER HISTORY, GST INVOICE DOWNLOAD & CANCELLATION
  router.get('/orders', requireAuth, async (req: AuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    const serviceClient = createServiceSupabaseClient();
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
      .eq('user_id', req.userId!)
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });

    const sanitized = (data ?? []).map((o: any) => sanitizeOrderForClient(o));
    const hydrated = await attachGstInvoicesToOrders(serviceClient, sanitized, {
      customerView: true,
    });
    const withCancellationMeta = await attachCancellationMetaToOrders(serviceClient, hydrated, {
      includeAuditLogs: true,
    });
    return res.json({ orders: withCancellationMeta });
  });

  // 4a. Customer cancellation eligibility check (inspects order, shipments, pickup & refund preview)
  router.get('/orders/:id/cancellation-eligibility', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const order = await fetchFullOrderForCancellation(serviceClient, orderId, {
      customerView: true,
      includeAuditLogs: false,
    });
    if (!order || order.user_id !== req.userId!) {
      return res.status(404).json({ error: 'Order not found.' });
    }

    const eligibility = evaluateOrderCancellationEligibility(order);
    return res.json({ eligibility, orderId: order.id, orderNumber: order.order_number });
  });

  // 4b. Customer GST Tax Invoice JSON (ownership + eligibility enforced)
  router.get('/orders/:id/invoice', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: order } = await serviceClient
      .from('orders')
      .select('id, user_id, order_number, status, payment_method, payment_status')
      .eq('id', orderId)
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const inv = await fetchGstInvoiceForOrder(serviceClient, order.id);
    if (!inv || inv.invoice_status === 'pending_gst_config') {
      return res.status(404).json({ error: 'GST tax invoice has not been issued for this order yet.' });
    }

    if (!isInvoiceDownloadableForCustomer(inv, order)) {
      const reason =
        order.payment_method === 'cod'
          ? 'Your GST invoice is available for download after the COD order is delivered.'
          : 'GST tax invoice is only issued after online payment is verified.';
      return res.status(403).json({ error: reason });
    }

    return res.json({ invoice: enrichInvoiceAccess(inv, order) });
  });

  // 4c. Customer GST Tax Invoice PDF Download (ownership + eligibility enforced)
  router.get('/orders/:id/invoice/pdf', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const isDownload = req.query.download === '1';
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: order } = await serviceClient
      .from('orders')
      .select('id, user_id, order_number, status, payment_method, payment_status')
      .eq('id', orderId)
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!order) return res.status(404).json({ error: 'Order not found.' });

    const inv = await fetchGstInvoiceForOrder(serviceClient, order.id);
    if (!inv || inv.invoice_status === 'pending_gst_config') {
      return res.status(404).json({ error: 'GST tax invoice has not been issued for this order yet.' });
    }

    if (!isInvoiceDownloadableForCustomer(inv, order)) {
      const reason =
        order.payment_method === 'cod'
          ? 'Your GST invoice PDF becomes downloadable after delivery of your COD order.'
          : 'GST invoice PDF is available only after payment verification.';
      return res.status(403).json({ error: reason });
    }

    const pdfBuf = await generateGstInvoicePdfBuffer(enrichInvoiceAccess(inv, order));
    const safeFilename = String(inv.invoice_number || order.order_number).replace(/[^A-Za-z0-9-_]/g, '_');

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="VexoKart-Invoice-${safeFilename}.pdf"`
    );
    return res.send(pdfBuf);
  });

  router.post('/orders/:id/cancel', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const reason = sanitizeText(req.body?.reason, 160) || 'Cancelled by customer';
    const notes = sanitizeText(req.body?.notes, 400);

    const modeInfo = await resolveEffectiveShiprocketMode(serviceClient);
    const simulateShiprocketFailure =
      modeInfo.isTestMode
        ? sanitizeText(req.body?.simulateShiprocketFailure || req.headers['x-vexokart-test-simulate-sr-fail'], 160) || null
        : null;
    const simulateRefundTest =
      getRazorpayMode() === 'test' && Boolean(req.body?.simulateRefundTest);

    const result = await executeCustomerCancellation({
      serviceClient,
      userId: req.userId!,
      orderId,
      reason,
      notes,
      simulateShiprocketFailure,
      simulateRefundTest,
    });

    if (!result.ok) {
      return res.status(result.status).json({
        error: result.error,
        request: result.request ?? null,
        order: result.order ?? null,
        canRetry: Boolean(result.canRetry),
        blockedDispatched: Boolean(result.blockedDispatched),
      });
    }

    return res.status(result.status).json({
      order: result.order,
      request: result.request,
      refundRecord: result.refundRecord,
      stockRestoredQty: result.stockRestoredQty,
      pendingVerification: Boolean(result.pendingVerification),
    });
  });

  // 5. CUSTOMER IN-APP NOTIFICATIONS (Cancellation, Refund, Shipment Sync)
  router.get('/notifications', requireAuth, async (req: AuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await serviceClient
      .from('notifications')
      .select('*')
      .eq('user_id', req.userId!)
      .order('created_at', { ascending: false })
      .limit(30);

    if (error) return res.status(400).json({ error: error.message });
    const notifications = data ?? [];
    const unreadCount = notifications.filter((n: any) => !n.is_read).length;
    return res.json({ notifications, unreadCount });
  });

  router.post('/notifications/mark-read', requireAuth, async (req: AuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const notificationId = sanitizeText(req.body?.notificationId, 64);
    let q = serviceClient
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', req.userId!);

    if (notificationId && UUID_RE.test(notificationId)) {
      q = q.eq('id', notificationId);
    } else {
      q = q.eq('is_read', false);
    }

    const { error } = await q;
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ ok: true });
  });

  return router;
}
