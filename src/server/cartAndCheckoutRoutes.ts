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

interface AuthedRequest extends Request {
  accessToken?: string;
  userId?: string;
  userEmail?: string;
}

const IN_FLIGHT_CHECKOUT_LOCKS = new Map<string, boolean>();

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
  const razorpayConfigured = Boolean(
    process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()
  );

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
        return res.status(200).json({ order: existingOrder, duplicatePrevented: true });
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

      return res.status(201).json({ order: fullOrder });
    } finally {
      IN_FLIGHT_CHECKOUT_LOCKS.delete(lockKey);
    }
  });

  // 3. CHECKOUT: RAZORPAY CREATE ORDER & SERVER-SIDE VERIFICATION
  router.post('/checkout/razorpay/create-order', requireAuth, async (req: AuthedRequest, res: Response) => {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';

    if (!keyId || !keySecret) {
      return res.status(503).json({
        error:
          'Razorpay credentials (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on the server yet. Add your Razorpay Test Mode keys in Secrets to enable online payments.',
        code: 'RAZORPAY_NOT_CONFIGURED',
      });
    }

    const addressId = sanitizeText(req.body?.addressId, 64);
    const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase();
    const notes = sanitizeText(req.body?.notes, 300);
    const idempotencyKey = sanitizeText(req.body?.idempotencyKey, 64);

    if (!addressId) return res.status(400).json({ error: 'Please select a delivery address.' });

    const serviceClient = createServiceSupabaseClient();
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!serviceClient || !userClient) {
      return res.status(503).json({ error: 'Supabase unavailable.' });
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
          error: `Insufficient stock for "${item.product_name}".`,
        });
      }
    }

    const orderNumber = generateOrderNumber('VK');
    const amountPaise = Math.round(summary.total_amount * 100);
    if (amountPaise < 100) {
      return res.status(400).json({ error: 'Minimum online payable amount is ₹1.00.' });
    }

    // Call official Razorpay Orders API
    const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: orderNumber,
        notes: {
          vexokart_user_id: req.userId,
          idempotency_key: idempotencyKey || orderNumber,
        },
      }),
    });

    const rzpData = await rzpRes.json();
    if (!rzpRes.ok || !rzpData?.id) {
      return res.status(502).json({
        error: rzpData?.error?.description || 'Unable to create Razorpay payment order.',
      });
    }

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
      raw_payload: rzpData,
    });

    return res.status(201).json({
      orderId: order.id,
      orderNumber: order.order_number,
      razorpayOrderId: rzpData.id,
      amountPaise,
      currency: 'INR',
      keyId,
    });
  });

  router.post('/checkout/razorpay/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
    if (!keySecret) {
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

    if (paymentRow.status === 'captured') {
      const { data: existingOrder } = await serviceClient
        .from('orders')
        .select('*, order_items (*), payments (*)')
        .eq('id', paymentRow.order_id)
        .single();
      return res.json({ order: existingOrder, duplicatePrevented: true });
    }

    const expectedSig = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest('hex');

    const sigValid =
      expectedSig.length === razorpaySignature.length &&
      crypto.timingSafeEqual(Buffer.from(expectedSig), Buffer.from(razorpaySignature));

    if (!sigValid) {
      await serviceClient
        .from('payments')
        .update({ status: 'failed', provider_payment_id: razorpayPaymentId })
        .eq('id', paymentRow.id);
      await serviceClient
        .from('orders')
        .update({ payment_status: 'failed' })
        .eq('id', paymentRow.order_id);
      return res.status(400).json({ error: 'Payment signature verification failed.' });
    }

    const { summary, couponRecord } = await computeAuthoritativeCart(
      req.userId!,
      req.accessToken!,
      paymentRow.orders?.coupon_code
    );

    if (summary.items.length > 0) {
      await safelyDeductInventory(
        summary.items,
        req.userId!,
        paymentRow.orders?.order_number || razorpayOrderId
      );
    }

    await serviceClient
      .from('payments')
      .update({
        status: 'captured',
        provider_payment_id: razorpayPaymentId,
        provider_signature: razorpaySignature,
        verified_at: new Date().toISOString(),
        method_detail: 'Razorpay Verified',
      })
      .eq('id', paymentRow.id);

    await serviceClient
      .from('orders')
      .update({
        payment_status: 'paid',
        status: 'confirmed',
      })
      .eq('id', paymentRow.order_id);

    if (couponRecord && Number(paymentRow.orders?.discount_amount ?? 0) > 0) {
      await serviceClient.from('coupon_usage').insert({
        coupon_id: couponRecord.id,
        user_id: req.userId!,
        order_id: paymentRow.order_id,
        discount_applied: Number(paymentRow.orders.discount_amount),
      });
      await serviceClient
        .from('coupons')
        .update({ used_count: Number(couponRecord.used_count) + 1 })
        .eq('id', couponRecord.id);
    }

    if (summary.cart_id) {
      await serviceClient.from('cart_items').delete().eq('cart_id', summary.cart_id);
    }

    const { data: fullOrder } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*)')
      .eq('id', paymentRow.order_id)
      .single();

    return res.json({ order: fullOrder });
  });

  // 4. CUSTOMER ORDER HISTORY & CANCELLATION
  router.get('/orders', requireAuth, async (req: AuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
      .eq('user_id', req.userId!)
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });

    const hydrated = (data ?? []).map((o: any) => ({
      ...o,
      shipment_events: [...(o.shipment_events ?? [])].sort(
        (a: any, b: any) => new Date(b.event_time).getTime() - new Date(a.event_time).getTime()
      ),
    }));

    return res.json({ orders: hydrated });
  });

  router.post('/orders/:id/cancel', requireAuth, async (req: AuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    const serviceClient = createServiceSupabaseClient();
    if (!userClient || !serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: order } = await userClient
      .from('orders')
      .select('*, order_items (*)')
      .eq('id', orderId)
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if (order.status !== 'new') {
      return res.status(400).json({
        error: 'Only newly placed orders awaiting confirmation can be cancelled directly.',
      });
    }

    await serviceClient
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', order.id);

    // Restore stock safely
    for (const item of order.order_items ?? []) {
      const { data: inv } = await serviceClient
        .from('inventory')
        .select('id, stock_quantity')
        .eq('product_id', item.product_id)
        .is('variant_id', null)
        .maybeSingle();

      if (inv) {
        const restoredQty = inv.stock_quantity + Number(item.quantity);
        await serviceClient
          .from('inventory')
          .update({
            stock_quantity: restoredQty,
            last_adjusted_by: req.userId!,
            last_adjustment_reason: `Cancelled Order ${order.order_number} (+${item.quantity})`,
          })
          .eq('id', inv.id);

        await serviceClient
          .from('products')
          .update({ status: 'published' })
          .eq('id', item.product_id)
          .eq('status', 'out_of_stock');
      }
    }

    const { data: updatedOrder } = await userClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*)')
      .eq('id', order.id)
      .single();

    return res.json({ order: updatedOrder });
  });

  return router;
}
