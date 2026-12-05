import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response, Router } from 'express';
import {
  createAnonSupabaseClient,
  createServiceSupabaseClient,
  createUserSupabaseClient,
  isSupabaseConfigured,
} from './supabaseClient.js';
import { isSafeHttpUrl, sanitizeText, slugify, verifyImageMagicBytes } from './security.js';
import type { ProductStatus, RefundTrackingStatus, RlsVerificationCheck } from '../types/vexokart.js';
import {
  fetchRazorpayOrderPaymentsApi,
  fetchRazorpayPaymentApi,
  finalizeVerifiedRazorpayOrder,
  getMaskedRazorpayKeyId,
  getRazorpayMode,
  isRazorpayConfigured,
  isRazorpayWebhookConfigured,
  sanitizeOrderForClient,
} from './razorpayService.js';
import {
  INDIAN_GST_STATES,
  attachGstInvoicesToOrders,
  enrichInvoiceAccess,
  ensureGstInvoiceForOrder,
  fetchGstInvoiceForOrder,
  generateGstInvoicePdfBuffer,
  getGstSellerConfig,
  recordInvoiceCancellationOrCreditNote,
  validateGstinFormat,
  validateSellerGstConfig,
} from './gstInvoiceService.js';
import {
  adminCancelOrderDirect,
  attachCancellationMetaToOrders,
} from './cancellationService.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_REFUND_STATUSES: RefundTrackingStatus[] = [
  'none',
  'refund_requested',
  'refund_processing',
  'refunded',
  'partially_refunded',
];

export interface AdminAuthedRequest extends Request {
  accessToken?: string;
  userId?: string;
  userEmail?: string;
  userRole?: string;
}

const VALID_PRODUCT_STATUSES: ProductStatus[] = ['draft', 'published', 'out_of_stock', 'disabled'];
const ALLOWED_IMAGE_MIME = new Map<string, string>([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 10 ? token : null;
}

export async function syncAdminPromotion(
  userId: string,
  email: string | undefined,
  fullNameFallback?: string
) {
  const service = createServiceSupabaseClient();
  if (!service) return;

  const configuredAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const isConfiguredAdmin = Boolean(
    configuredAdminEmail && email && email.toLowerCase() === configuredAdminEmail
  );

  const { data: existingProfile } = await service
    .from('profiles')
    .select('id, role')
    .eq('id', userId)
    .maybeSingle();

  if (!existingProfile && email) {
    await service.from('profiles').insert({
      id: userId,
      full_name: sanitizeText(fullNameFallback || email.split('@')[0] || 'Customer', 80),
      email,
      role: isConfiguredAdmin ? 'admin' : 'customer',
    });
    await service.from('carts').insert({ user_id: userId }).throwOnError().then(() => {}, () => {});
    await service.from('wishlists').insert({ user_id: userId }).throwOnError().then(() => {}, () => {});
    return;
  }

  if (existingProfile && isConfiguredAdmin && existingProfile.role === 'customer') {
    await service.from('profiles').update({ role: 'admin' }).eq('id', userId);
  }
}

export async function requireAdmin(req: AdminAuthedRequest, res: Response, next: NextFunction) {
  try {
    if (!isSupabaseConfigured()) {
      return res.status(503).json({
        error: 'Supabase is not configured on the server.',
        code: 'SUPABASE_NOT_CONFIGURED',
      });
    }

    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const anon = createAnonSupabaseClient();
    if (!anon) {
      return res.status(503).json({ error: 'Supabase client unavailable.' });
    }

    const { data, error } = await anon.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Invalid or expired session.' });
    }

    await syncAdminPromotion(
      data.user.id,
      data.user.email,
      data.user.user_metadata?.full_name as string | undefined
    );

    const userClient = createUserSupabaseClient(token);
    if (!userClient) {
      return res.status(503).json({ error: 'Supabase client unavailable.' });
    }

    const { data: profile, error: profError } = await userClient
      .from('profiles')
      .select('id, role, is_active, email, full_name')
      .eq('id', data.user.id)
      .maybeSingle();

    if (profError || !profile) {
      return res.status(403).json({ error: 'Profile unavailable or database schema missing.' });
    }

    if (!profile.is_active || (profile.role !== 'admin' && profile.role !== 'super_admin')) {
      return res.status(403).json({
        error: 'Admin access denied. Your account does not have store administrator permissions.',
      });
    }

    req.accessToken = token;
    req.userId = data.user.id;
    req.userEmail = data.user.email ?? undefined;
    req.userRole = profile.role;
    return next();
  } catch (err: any) {
    console.error('[requireAdmin error]', err?.message || err);
    if (res.headersSent) return;
    return res.status(502).json({
      error: 'Unable to verify administrator session with authentication service.',
      diagnostic: { stage: 'require_admin' },
    });
  }
}

async function logAdminActivity(
  token: string,
  adminId: string,
  action: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, unknown>,
  ipAddress?: string
) {
  const userClient = createUserSupabaseClient(token);
  if (!userClient) return;
  await userClient.from('admin_activity_logs').insert({
    admin_id: adminId,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
    ip_address: ipAddress || null,
  });
}

export function createAdminRouter(): Router {
  const router = Router();
  router.use(requireAdmin);

  // 1. Verify Admin Session & Summary Stats
  router.get('/verify', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const [productsRes, inventoryRes, categoriesRes, customersRes] = await Promise.all([
      userClient.from('products').select('id, status'),
      userClient.from('inventory').select('stock_quantity, low_stock_threshold'),
      userClient.from('categories').select('id, is_active'),
      userClient.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'customer'),
    ]);

    const products = productsRes.data ?? [];
    const invRows = inventoryRes.data ?? [];

    return res.json({
      verified: true,
      role: req.userRole,
      email: req.userEmail,
      stats: {
        totalProducts: products.length,
        publishedProducts: products.filter((p) => p.status === 'published').length,
        outOfStockProducts: products.filter((p) => p.status === 'out_of_stock').length,
        lowStockProducts: invRows.filter(
          (i) => i.stock_quantity > 0 && i.stock_quantity <= i.low_stock_threshold
        ).length,
        totalCategories: (categoriesRes.data ?? []).length,
        totalCustomers: customersRes.count ?? 0,
      },
    });
  });

  // 2. Category Management (Create categories & subcategories)
  router.get('/categories', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('categories')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ categories: data ?? [] });
  });

  router.post('/categories', async (req: AdminAuthedRequest, res: Response) => {
    const name = sanitizeText(req.body?.name, 80);
    const description = sanitizeText(req.body?.description, 300);
    const parentId = sanitizeText(req.body?.parentId, 64) || null;
    const sortOrder = Number.isFinite(Number(req.body?.sortOrder)) ? Number(req.body.sortOrder) : 99;
    const isActive = req.body?.isActive !== false;

    if (name.length < 2) {
      return res.status(400).json({ error: 'Category name must be at least 2 characters.' });
    }

    const slug = slugify(sanitizeText(req.body?.slug, 100) || name);
    if (!slug) return res.status(400).json({ error: 'Invalid category slug.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('categories')
      .insert({
        name,
        slug,
        parent_id: parentId,
        description: description || null,
        sort_order: sortOrder,
        is_active: isActive,
      })
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });

    await logAdminActivity(req.accessToken!, req.userId!, 'create_category', 'category', data.id, {
      name: data.name,
      parent_id: data.parent_id,
    }, req.ip);

    return res.status(201).json({ category: data });
  });

  router.patch('/categories/:id', async (req: AdminAuthedRequest, res: Response) => {
    const id = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const updates: Record<string, unknown> = {};
    if (req.body?.name !== undefined) {
      const name = sanitizeText(req.body.name, 80);
      if (name.length < 2) return res.status(400).json({ error: 'Category name too short.' });
      updates.name = name;
    }
    if (req.body?.description !== undefined) {
      updates.description = sanitizeText(req.body.description, 300) || null;
    }
    if (req.body?.isActive !== undefined) {
      updates.is_active = Boolean(req.body.isActive);
    }
    if (req.body?.parentId !== undefined) {
      updates.parent_id = sanitizeText(req.body.parentId, 64) || null;
    }

    const { data, error } = await userClient
      .from('categories')
      .update(updates)
      .eq('id', id)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ category: data });
  });

  router.delete('/categories/:id', async (req: AdminAuthedRequest, res: Response) => {
    const id = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { error } = await userClient.from('categories').delete().eq('id', id);
    if (error) {
      return res.status(409).json({
        error: 'Cannot delete category while products or subcategories reference it. Disable it instead.',
      });
    }
    return res.json({ ok: true });
  });

  // 3. Product Image Upload to Supabase Storage ('product-images' bucket)
  router.post(
    '/upload-image',
    express.json({ limit: '8mb' }),
    async (req: AdminAuthedRequest, res: Response) => {
      const mimeType = sanitizeText(req.body?.mimeType, 40).toLowerCase();
      const base64Raw = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';

      const ext = ALLOWED_IMAGE_MIME.get(mimeType);
      if (!ext) {
        return res.status(400).json({
          error: 'Only JPEG, PNG, and WebP images are supported.',
        });
      }

      const cleanBase64 = base64Raw.replace(/^data:[^;]+;base64,/, '');
      if (!cleanBase64) {
        return res.status(400).json({ error: 'Image data is empty.' });
      }

      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
        return res.status(400).json({ error: 'Image size must be under 5 MB.' });
      }

      if (!verifyImageMagicBytes(buffer, mimeType)) {
        return res.status(400).json({
          error: 'Invalid image file signature. Upload a genuine JPEG, PNG, or WebP photo.',
        });
      }

      // Ensure bucket exists if service key is available
      const serviceClient = createServiceSupabaseClient();
      if (serviceClient) {
        const { data: bucket } = await serviceClient.storage.getBucket('product-images');
        if (!bucket) {
          await serviceClient.storage.createBucket('product-images', {
            public: true,
            fileSizeLimit: 5242880,
            allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
          });
        }
      }

      const objectPath = `products/${crypto.randomUUID()}.${ext}`;
      const userClient = createUserSupabaseClient(req.accessToken!);
      if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const uploadRes = await userClient.storage.from('product-images').upload(objectPath, buffer, {
        contentType: mimeType,
        upsert: false,
      });

      if (uploadRes.error) {
        return res.status(400).json({
          error: `${uploadRes.error.message}. Ensure migration 004_storage_bucket.sql has been executed in Supabase.`,
        });
      }

      const { data: pubUrl } = userClient.storage.from('product-images').getPublicUrl(objectPath);

      await logAdminActivity(req.accessToken!, req.userId!, 'upload_product_image', 'storage', objectPath, {
        mimeType,
        bytes: buffer.length,
      }, req.ip);

      return res.status(201).json({
        url: pubUrl.publicUrl,
        path: objectPath,
      });
    }
  );

  // 4. Product Management (Full CRUD + up to 10 images + variants + initial inventory)
  router.get('/products', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('products')
      .select(`
        *,
        categories:category_id (id, name, slug),
        product_images (id, product_id, image_url, alt_text, sort_order, is_primary),
        product_variants (id, product_id, variant_name, sku, mrp, selling_price, attributes, is_active),
        inventory (id, stock_quantity, reserved_quantity, low_stock_threshold, variant_id)
      `)
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });

    const hydrated = (data ?? []).map((p: any) => {
      const images = [...(p.product_images ?? [])].sort((a, b) => a.sort_order - b.sort_order);
      const primary = images.find((img) => img.is_primary) || images[0] || null;
      const baseInv = (p.inventory ?? []).find((inv: any) => !inv.variant_id) || p.inventory?.[0];
      return {
        ...p,
        category_name: p.categories?.name ?? null,
        category_slug: p.categories?.slug ?? null,
        stock_quantity: baseInv?.stock_quantity ?? 0,
        low_stock_threshold: baseInv?.low_stock_threshold ?? 5,
        primary_image_url: primary?.image_url ?? null,
        is_fragile: Array.isArray(p.keywords)
          ? p.keywords.some((k: unknown) => String(k || '').trim().toLowerCase() === 'fragile')
          : false,
        images,
        variants: p.product_variants ?? [],
      };
    });

    return res.json({ products: hydrated });
  });

  router.post('/products', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const name = sanitizeText(req.body?.name, 140);
    const sku = sanitizeText(req.body?.sku, 64).toUpperCase();
    const categoryId = sanitizeText(req.body?.categoryId, 64);
    const brand = sanitizeText(req.body?.brand, 80) || 'VexoKart';
    const description = sanitizeText(req.body?.description, 4000);
    const hsnCode = sanitizeText(req.body?.hsnCode, 20) || null;
    const rawKw = Array.isArray(req.body?.keywords)
      ? req.body.keywords.map((k: unknown) => sanitizeText(k, 40)).filter(Boolean)
      : typeof req.body?.keywords === 'string'
      ? req.body.keywords.split(',').map((k: string) => sanitizeText(k, 40)).filter(Boolean)
      : [];
    const filteredKw = rawKw.filter((k: string) => k.toLowerCase() !== 'fragile');
    if (req.body?.isFragile === true || rawKw.some((k: string) => k.toLowerCase() === 'fragile')) {
      filteredKw.push('fragile');
    }
    const keywords = filteredKw.slice(0, 20);

    const mrp = Number(req.body?.mrp);
    const sellingPrice = Number(req.body?.sellingPrice);
    const gstRate = Number(req.body?.gstRate ?? 0);
    const weightGrams = Math.round(Number(req.body?.weightGrams ?? 500));
    const lengthCm = Number(req.body?.lengthCm ?? 15);
    const breadthCm = Number(req.body?.breadthCm ?? 15);
    const heightCm = Number(req.body?.heightCm ?? 10);
    const stockQuantity = Math.max(0, Math.round(Number(req.body?.stockQuantity ?? 0)));
    const lowStockThreshold = Math.max(0, Math.round(Number(req.body?.lowStockThreshold ?? 5)));
    const isFeatured = Boolean(req.body?.isFeatured);
    let status: ProductStatus = VALID_PRODUCT_STATUSES.includes(req.body?.status)
      ? req.body.status
      : 'draft';

    if (name.length < 2) return res.status(400).json({ error: 'Product name is required.' });
    if (sku.length < 2) return res.status(400).json({ error: 'Product SKU is required.' });
    if (!categoryId) return res.status(400).json({ error: 'Category is required.' });
    if (!Number.isFinite(mrp) || mrp <= 0) return res.status(400).json({ error: 'Valid MRP is required.' });
    if (!Number.isFinite(sellingPrice) || sellingPrice < 0 || sellingPrice > mrp) {
      return res.status(400).json({ error: 'Selling price must be between ₹0 and MRP.' });
    }
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 28) {
      return res.status(400).json({ error: 'GST rate must be between 0% and 28%.' });
    }
    if (!Number.isFinite(weightGrams) || weightGrams <= 0) {
      return res.status(400).json({ error: 'Product weight in grams must be greater than 0.' });
    }

    if (status === 'published' && stockQuantity === 0) {
      status = 'out_of_stock';
    }

    const baseSlug = slugify(name) || slugify(sku);
    const slug = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;

    const rawImages = Array.isArray(req.body?.images) ? req.body.images.slice(0, 10) : [];
    const cleanImages = rawImages
      .filter((img: any) => typeof img?.image_url === 'string' && isSafeHttpUrl(img.image_url))
      .map((img: any, index: number) => ({
        image_url: img.image_url.trim(),
        alt_text: sanitizeText(img.alt_text || name, 140),
        sort_order: index,
        is_primary: Boolean(img.is_primary) || index === 0,
      }));

    if (cleanImages.length > 0 && !cleanImages.some((i: any) => i.is_primary)) {
      cleanImages[0].is_primary = true;
    }

    const { data: product, error: prodError } = await userClient
      .from('products')
      .insert({
        category_id: categoryId,
        name,
        slug,
        sku,
        brand,
        description,
        keywords,
        hsn_code: hsnCode,
        mrp,
        selling_price: sellingPrice,
        gst_rate: gstRate,
        weight_grams: weightGrams,
        length_cm: lengthCm > 0 ? lengthCm : 15,
        breadth_cm: breadthCm > 0 ? breadthCm : 15,
        height_cm: heightCm > 0 ? heightCm : 10,
        status,
        is_featured: isFeatured,
      })
      .select('*')
      .single();

    if (prodError || !product) {
      return res.status(400).json({ error: prodError?.message || 'Failed to create product.' });
    }

    // Create initial inventory row
    await userClient.from('inventory').insert({
      product_id: product.id,
      variant_id: null,
      stock_quantity: stockQuantity,
      low_stock_threshold: lowStockThreshold,
      last_adjusted_by: req.userId!,
      last_adjustment_reason: 'Initial product stock',
    });

    // Insert up to 10 product images
    if (cleanImages.length > 0) {
      await userClient.from('product_images').insert(
        cleanImages.map((img: any) => ({
          product_id: product.id,
          ...img,
        }))
      );
    }

    // Insert optional product variants
    const rawVariants = Array.isArray(req.body?.variants) ? req.body.variants.slice(0, 20) : [];
    const cleanVariants = rawVariants
      .filter((v: any) => sanitizeText(v?.variant_name, 80) && sanitizeText(v?.sku, 64))
      .map((v: any) => ({
        product_id: product.id,
        variant_name: sanitizeText(v.variant_name, 80),
        sku: sanitizeText(v.sku, 64).toUpperCase(),
        mrp: v.mrp ? Number(v.mrp) : null,
        selling_price: v.selling_price ? Number(v.selling_price) : null,
        attributes: typeof v.attributes === 'object' && v.attributes !== null ? v.attributes : {},
        is_active: true,
      }));

    if (cleanVariants.length > 0) {
      await userClient.from('product_variants').insert(cleanVariants);
    }

    await logAdminActivity(req.accessToken!, req.userId!, 'create_product', 'product', product.id, {
      name: product.name,
      sku: product.sku,
      status: product.status,
      initial_stock: stockQuantity,
    }, req.ip);

    return res.status(201).json({ product });
  });

  router.patch('/products/:id', async (req: AdminAuthedRequest, res: Response) => {
    const productId = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const updates: Record<string, unknown> = {};
    if (req.body?.name !== undefined) updates.name = sanitizeText(req.body.name, 140);
    if (req.body?.sku !== undefined) updates.sku = sanitizeText(req.body.sku, 64).toUpperCase();
    if (req.body?.categoryId !== undefined) updates.category_id = sanitizeText(req.body.categoryId, 64);
    if (req.body?.brand !== undefined) updates.brand = sanitizeText(req.body.brand, 80);
    if (req.body?.description !== undefined) updates.description = sanitizeText(req.body.description, 4000);
    if (req.body?.hsnCode !== undefined) updates.hsn_code = sanitizeText(req.body.hsnCode, 20) || null;
    if (req.body?.mrp !== undefined) updates.mrp = Number(req.body.mrp);
    if (req.body?.sellingPrice !== undefined) updates.selling_price = Number(req.body.sellingPrice);
    if (req.body?.gstRate !== undefined) updates.gst_rate = Number(req.body.gstRate);
    if (req.body?.weightGrams !== undefined) updates.weight_grams = Math.round(Number(req.body.weightGrams));
    if (req.body?.lengthCm !== undefined) updates.length_cm = Number(req.body.lengthCm);
    if (req.body?.breadthCm !== undefined) updates.breadth_cm = Number(req.body.breadthCm);
    if (req.body?.heightCm !== undefined) updates.height_cm = Number(req.body.heightCm);
    if (req.body?.isFeatured !== undefined) updates.is_featured = Boolean(req.body.isFeatured);
    if (req.body?.status !== undefined && VALID_PRODUCT_STATUSES.includes(req.body.status)) {
      updates.status = req.body.status;
    }

    if (Array.isArray(req.body?.keywords) || typeof req.body?.keywords === 'string' || req.body?.isFragile !== undefined) {
      const parsedKw = Array.isArray(req.body?.keywords)
        ? req.body.keywords.map((k: unknown) => sanitizeText(k, 40)).filter(Boolean)
        : typeof req.body?.keywords === 'string'
        ? req.body.keywords.split(',').map((k: string) => sanitizeText(k, 40)).filter(Boolean)
        : [];
      const withoutFragile = parsedKw.filter((k: string) => k.toLowerCase() !== 'fragile');
      if (
        req.body?.isFragile === true ||
        (req.body?.isFragile === undefined && parsedKw.some((k: string) => k.toLowerCase() === 'fragile'))
      ) {
        withoutFragile.push('fragile');
      }
      updates.keywords = withoutFragile.slice(0, 20);
    }

    const { data: product, error } = await userClient
      .from('products')
      .update(updates)
      .eq('id', productId)
      .select('*')
      .single();

    if (error || !product) {
      return res.status(400).json({ error: error?.message || 'Failed to update product.' });
    }

    if (Array.isArray(req.body?.images)) {
      const cleanImages = req.body.images
        .slice(0, 10)
        .filter((img: any) => typeof img?.image_url === 'string' && isSafeHttpUrl(img.image_url))
        .map((img: any, index: number) => ({
          product_id: productId,
          image_url: img.image_url.trim(),
          alt_text: sanitizeText(img.alt_text || product.name, 140),
          sort_order: index,
          is_primary: Boolean(img.is_primary) || index === 0,
        }));

      await userClient.from('product_images').delete().eq('product_id', productId);
      if (cleanImages.length > 0) {
        if (!cleanImages.some((i: any) => i.is_primary)) cleanImages[0].is_primary = true;
        await userClient.from('product_images').insert(cleanImages);
      }
    }

    if (Array.isArray(req.body?.variants)) {
      const cleanVariants = req.body.variants
        .slice(0, 20)
        .filter((v: any) => sanitizeText(v?.variant_name, 80) && sanitizeText(v?.sku, 64))
        .map((v: any) => ({
          product_id: productId,
          variant_name: sanitizeText(v.variant_name, 80),
          sku: sanitizeText(v.sku, 64).toUpperCase(),
          mrp: v.mrp ? Number(v.mrp) : null,
          selling_price: v.selling_price ? Number(v.selling_price) : null,
          attributes: typeof v.attributes === 'object' && v.attributes !== null ? v.attributes : {},
          is_active: v.is_active !== false,
        }));
      await userClient.from('product_variants').delete().eq('product_id', productId);
      if (cleanVariants.length > 0) {
        await userClient.from('product_variants').insert(cleanVariants);
      }
    }

    await logAdminActivity(req.accessToken!, req.userId!, 'update_product', 'product', productId, {
      sku: product.sku,
      status: product.status,
    }, req.ip);

    return res.json({ product });
  });

  router.delete('/products/:id', async (req: AdminAuthedRequest, res: Response) => {
    const productId = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { error } = await userClient.from('products').delete().eq('id', productId);
    if (error) {
      return res.status(409).json({
        error: 'Product is linked to existing orders and cannot be deleted. Set its status to Disabled instead.',
      });
    }

    await logAdminActivity(req.accessToken!, req.userId!, 'delete_product', 'product', productId, {}, req.ip);
    return res.json({ ok: true });
  });

  // 5. Inventory Management + Stock Adjustment History
  router.get('/inventory', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const [invRes, logsRes] = await Promise.all([
      userClient
        .from('inventory')
        .select(`
          *,
          products:product_id (id, name, sku, status, selling_price)
        `)
        .order('updated_at', { ascending: false }),
      userClient
        .from('admin_activity_logs')
        .select('id, admin_id, action, entity_id, details, created_at')
        .eq('entity_type', 'inventory')
        .order('created_at', { ascending: false })
        .limit(30),
    ]);

    if (invRes.error) return res.status(400).json({ error: invRes.error.message });

    const items = (invRes.data ?? []).map((row: any) => ({
      id: row.id,
      product_id: row.product_id,
      variant_id: row.variant_id,
      stock_quantity: row.stock_quantity,
      reserved_quantity: row.reserved_quantity,
      low_stock_threshold: row.low_stock_threshold,
      last_adjusted_by: row.last_adjusted_by,
      last_adjustment_reason: row.last_adjustment_reason,
      updated_at: row.updated_at,
      product_name: row.products?.name ?? 'Unknown Product',
      product_sku: row.products?.sku ?? '',
      product_status: row.products?.status ?? 'draft',
      selling_price: Number(row.products?.selling_price ?? 0),
    }));

    return res.json({
      inventory: items,
      logs: logsRes.data ?? [],
    });
  });

  router.patch('/inventory/:id', async (req: AdminAuthedRequest, res: Response) => {
    const inventoryId = sanitizeText(req.params.id, 64);
    const reason = sanitizeText(req.body?.reason, 200) || 'Manual stock adjustment';
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: current, error: fetchErr } = await userClient
      .from('inventory')
      .select('*, products:product_id (id, name, sku, status)')
      .eq('id', inventoryId)
      .single();

    if (fetchErr || !current) {
      return res.status(404).json({ error: 'Inventory record not found.' });
    }

    const previousStock = Number(current.stock_quantity);
    let newStock = previousStock;
    if (req.body?.stockQuantity !== undefined) {
      newStock = Math.max(0, Math.round(Number(req.body.stockQuantity)));
    } else if (req.body?.delta !== undefined) {
      newStock = Math.max(0, previousStock + Math.round(Number(req.body.delta)));
    }

    const lowStockThreshold =
      req.body?.lowStockThreshold !== undefined
        ? Math.max(0, Math.round(Number(req.body.lowStockThreshold)))
        : current.low_stock_threshold;

    const { data: updated, error: updateErr } = await userClient
      .from('inventory')
      .update({
        stock_quantity: newStock,
        low_stock_threshold: lowStockThreshold,
        last_adjusted_by: req.userId!,
        last_adjustment_reason: reason,
      })
      .eq('id', inventoryId)
      .select('*')
      .single();

    if (updateErr) return res.status(400).json({ error: updateErr.message });

    // Auto-detect out of stock or restocked published status
    const prod = (current as any).products;
    if (prod) {
      if (newStock === 0 && prod.status === 'published') {
        await userClient.from('products').update({ status: 'out_of_stock' }).eq('id', prod.id);
      } else if (newStock > 0 && prod.status === 'out_of_stock') {
        await userClient.from('products').update({ status: 'published' }).eq('id', prod.id);
      }
    }

    await logAdminActivity(
      req.accessToken!,
      req.userId!,
      'adjust_inventory',
      'inventory',
      inventoryId,
      {
        product_name: prod?.name,
        sku: prod?.sku,
        previous_stock: previousStock,
        new_stock: newStock,
        delta: newStock - previousStock,
        reason,
      },
      req.ip
    );

    return res.json({ inventory: updated });
  });

  // 6. Live Row Level Security & Storage Verification
  router.get('/rls-status', async (req: AdminAuthedRequest, res: Response) => {
    const anon = createAnonSupabaseClient();
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!anon || !userClient) {
      return res.status(503).json({ error: 'Supabase unavailable.' });
    }

    const checks: RlsVerificationCheck[] = [];

    // Check 1: Unauthenticated anon query on profiles must return 0 rows (or RLS error)
    const anonProfiles = await anon.from('profiles').select('id').limit(1);
    checks.push({
      name: 'Customer PII Isolation (profiles)',
      passed: !anonProfiles.error && (anonProfiles.data?.length ?? 0) === 0,
      detail:
        (anonProfiles.data?.length ?? 0) === 0
          ? 'Anonymous callers receive 0 profile rows via RLS.'
          : 'Warning: Anonymous access returned profile data.',
    });

    // Check 2: Unauthenticated anon query on addresses must return 0 rows
    const anonAddresses = await anon.from('addresses').select('id').limit(1);
    checks.push({
      name: 'Delivery Address Protection (addresses)',
      passed: !anonAddresses.error && (anonAddresses.data?.length ?? 0) === 0,
      detail:
        (anonAddresses.data?.length ?? 0) === 0
          ? 'Customer delivery addresses are hidden from unauthenticated requests.'
          : 'Warning: Anonymous access returned address rows.',
    });

    // Check 3: Unauthenticated anon query on admin_activity_logs must return 0 rows
    const anonLogs = await anon.from('admin_activity_logs').select('id').limit(1);
    checks.push({
      name: 'Admin Audit Log Lockdown (admin_activity_logs)',
      passed: !anonLogs.error && (anonLogs.data?.length ?? 0) === 0,
      detail:
        (anonLogs.data?.length ?? 0) === 0
          ? 'Admin activity logs are inaccessible to anonymous users.'
          : 'Warning: Anonymous access returned admin logs.',
    });

    // Check 4: Authenticated admin verification via is_admin()
    const adminRpc = await userClient.rpc('is_admin');
    checks.push({
      name: 'Server & Database Admin Role Check (is_admin)',
      passed: !adminRpc.error && adminRpc.data === true,
      detail:
        adminRpc.data === true
          ? `Verified active admin session (${req.userEmail}).`
          : adminRpc.error?.message || 'is_admin() did not return true.',
    });

    // Check 5: Storage bucket 'product-images'
    const service = createServiceSupabaseClient();
    const bucketChecker = service || userClient;
    const { data: buckets } = await bucketChecker.storage.listBuckets();
    const hasBucket = Boolean(buckets?.some((b) => b.id === 'product-images'));
    checks.push({
      name: 'Supabase Storage Bucket (product-images)',
      passed: hasBucket,
      detail: hasBucket
        ? 'product-images bucket is active for admin uploads and public product display.'
        : 'Bucket not found yet. Run 004_storage_bucket.sql in Supabase SQL Editor.',
    });

    return res.json({ checks });
  });

  // 7. Coupon Management
  router.get('/coupons', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('coupons')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ coupons: data ?? [] });
  });

  router.post('/coupons', async (req: AdminAuthedRequest, res: Response) => {
    const code = sanitizeText(req.body?.code, 40).toUpperCase().replace(/\s+/g, '');
    const discountType = req.body?.discountType === 'fixed' ? 'fixed' : 'percentage';
    const discountValue = Number(req.body?.discountValue);
    const minOrderAmount = Math.max(0, Number(req.body?.minOrderAmount ?? 0));
    const maxDiscountAmount = req.body?.maxDiscountAmount
      ? Math.max(0, Number(req.body.maxDiscountAmount))
      : null;
    const usageLimit = req.body?.usageLimit ? Math.max(1, Math.round(Number(req.body.usageLimit))) : null;
    const expiresAt = req.body?.expiresAt ? new Date(req.body.expiresAt).toISOString() : null;
    const isActive = req.body?.isActive !== false;

    if (code.length < 3) return res.status(400).json({ error: 'Coupon code must be at least 3 characters.' });
    if (!Number.isFinite(discountValue) || discountValue <= 0) {
      return res.status(400).json({ error: 'Discount value must be greater than 0.' });
    }
    if (discountType === 'percentage' && discountValue > 90) {
      return res.status(400).json({ error: 'Percentage discount cannot exceed 90%.' });
    }

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('coupons')
      .insert({
        code,
        discount_type: discountType,
        discount_value: discountValue,
        min_order_amount: minOrderAmount,
        max_discount_amount: maxDiscountAmount,
        usage_limit: usageLimit,
        expires_at: expiresAt,
        is_active: isActive,
      })
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });

    await logAdminActivity(req.accessToken!, req.userId!, 'create_coupon', 'coupon', data.id, {
      code: data.code,
      discount_type: data.discount_type,
      discount_value: data.discount_value,
    }, req.ip);

    return res.status(201).json({ coupon: data });
  });

  router.patch('/coupons/:id', async (req: AdminAuthedRequest, res: Response) => {
    const id = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('coupons')
      .update({ is_active: Boolean(req.body?.isActive) })
      .eq('id', id)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ coupon: data });
  });

  router.delete('/coupons/:id', async (req: AdminAuthedRequest, res: Response) => {
    const id = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { error } = await userClient.from('coupons').delete().eq('id', id);
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ ok: true });
  });

  // 8. Store Settings (Delivery Charges, Free Delivery Threshold, COD/Razorpay availability)
  router.get('/store-settings', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient.from('store_settings').select('*').limit(1).maybeSingle();
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ settings: data });
  });

  router.patch('/store-settings', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: current } = await userClient.from('store_settings').select('id').limit(1).maybeSingle();
    if (!current) return res.status(404).json({ error: 'Store settings row not found.' });

    const updates: Record<string, unknown> = {};
    if (req.body?.deliveryFee !== undefined) {
      updates.delivery_fee = Math.max(0, Number(req.body.deliveryFee));
    }
    if (req.body?.freeDeliveryThreshold !== undefined) {
      updates.free_delivery_threshold = Math.max(0, Number(req.body.freeDeliveryThreshold));
    }
    if (req.body?.codEnabled !== undefined) {
      updates.cod_enabled = Boolean(req.body.codEnabled);
    }
    if (req.body?.onlinePaymentEnabled !== undefined) {
      updates.online_payment_enabled = Boolean(req.body.onlinePaymentEnabled);
    }
    if (req.body?.supportPhone !== undefined) {
      updates.support_phone = sanitizeText(req.body.supportPhone, 20) || null;
    }
    if (req.body?.supportEmail !== undefined) {
      updates.support_email = sanitizeText(req.body.supportEmail, 120) || null;
    }

    const { data, error } = await userClient
      .from('store_settings')
      .update(updates)
      .eq('id', current.id)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });

    await logAdminActivity(req.accessToken!, req.userId!, 'update_store_settings', 'store_settings', current.id, updates, req.ip);
    return res.json({ settings: data });
  });

  // 9. Admin Orders Overview
  router.get('/orders', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    const serviceClient = createServiceSupabaseClient();
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('orders')
      .select('*, order_items (*), payments (*)')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) return res.status(400).json({ error: error.message });
    const sanitized = (data ?? []).map((o: any) => sanitizeOrderForClient(o));
    const withInvoices = await attachGstInvoicesToOrders(serviceClient, sanitized, { customerView: false });
    const orders = serviceClient
      ? await attachCancellationMetaToOrders(serviceClient, withInvoices, { includeAuditLogs: false })
      : withInvoices;
    return res.json({ orders });
  });

  // 9b. Admin direct order cancellation endpoint (alias under /api/admin/orders/:id/cancel)
  router.post('/orders/:id/cancel', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const reason = sanitizeText(req.body?.reason, 220) || 'Cancelled by admin prior to dispatch';
    const notes = sanitizeText(req.body?.notes || req.body?.adminNotes, 500) || null;

    const result = await adminCancelOrderDirect({
      serviceClient,
      orderId,
      adminId: req.userId!,
      reason,
      adminNotes: notes,
      ipAddress: req.ip || null,
    });

    if (!result.ok) {
      return res.status(result.status || 400).json({
        error: result.error || 'Unable to cancel order.',
        blockedDispatched: Boolean('blockedDispatched' in result && result.blockedDispatched),
        shiprocketFailed: Boolean('shiprocketFailed' in result && result.shiprocketFailed),
        shiprocketError: 'shiprocketError' in result ? result.shiprocketError || null : null,
      });
    }

    return res.json({
      order: result.order,
      refundRecord: result.refundRecord || null,
      stockRestoredQty: result.stockRestoredQty || 0,
      shiprocketResult: result.shiprocketResult || null,
      message: result.message,
    });
  });

  // 10. Admin Razorpay & Payment Gateway Status (Read-only, zero secrets)
  router.get('/payments/status', async (_req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    const { data: settingsRow } = serviceClient
      ? await serviceClient
          .from('store_settings')
          .select('cod_enabled, online_payment_enabled')
          .limit(1)
          .maybeSingle()
      : { data: null };

    return res.json({
      razorpayConfigured: isRazorpayConfigured(),
      razorpayMode: getRazorpayMode(),
      maskedKeyId: getMaskedRazorpayKeyId(),
      webhookConfigured: isRazorpayWebhookConfigured(),
      codEnabled: settingsRow ? settingsRow.cod_enabled !== false : true,
      onlinePaymentEnabled: Boolean(settingsRow?.online_payment_enabled),
    });
  });

  // 11. Admin Verify / Sync Pending or Failed Razorpay Payment Status via Razorpay REST API
  router.post('/payments/:orderId/verify-status', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.orderId, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    if (!isRazorpayConfigured()) {
      return res.status(503).json({
        error: 'Razorpay credentials (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on the server.',
      });
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: order } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)')
      .eq('id', orderId)
      .maybeSingle();

    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if (order.payment_method !== 'razorpay') {
      return res.status(400).json({ error: 'Only Razorpay orders can be verified against Razorpay API.' });
    }
    if (order.payment_status === 'paid') {
      return res.json({
        order: sanitizeOrderForClient(order),
        message: 'Order payment is already verified as Paid.',
      });
    }

    const latestPayment = [...(order.payments ?? [])].sort(
      (a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    )[0];

    if (!latestPayment?.provider_order_id && !latestPayment?.provider_payment_id) {
      return res.status(400).json({
        error: 'No Razorpay order ID or payment ID found on this order.',
      });
    }

    let candidatePayment: any = null;

    if (latestPayment.provider_order_id) {
      const listRes = await fetchRazorpayOrderPaymentsApi(latestPayment.provider_order_id);
      if (listRes.ok === false) {
        return res.status(listRes.status).json({ error: listRes.error });
      }
      candidatePayment =
        listRes.items.find((p: any) => p.status === 'captured') ||
        listRes.items.find((p: any) => p.status === 'authorized') ||
        listRes.items[0] ||
        null;
    } else if (latestPayment.provider_payment_id) {
      const pRes = await fetchRazorpayPaymentApi(latestPayment.provider_payment_id);
      if (pRes.ok === false) return res.status(pRes.status).json({ error: pRes.error });
      candidatePayment = pRes.data;
    }

    if (!candidatePayment) {
      return res.json({
        order: sanitizeOrderForClient(order),
        reconciled: false,
        message: 'No payment attempts completed at Razorpay for this order yet. Order remains unpaid.',
      });
    }

    const finalizeRes = await finalizeVerifiedRazorpayOrder({
      orderId: order.id,
      paymentRowId: latestPayment.id,
      razorpayOrderId: latestPayment.provider_order_id || candidatePayment.order_id,
      razorpayPaymentId: candidatePayment.id,
      verifiedPayment: candidatePayment,
      source: 'admin_sync',
    });

    await logAdminActivity(
      req.accessToken!,
      req.userId!,
      'admin_verify_razorpay_payment',
      'order',
      order.id,
      {
        order_number: order.order_number,
        provider_order_id: latestPayment.provider_order_id,
        provider_payment_id: candidatePayment.id,
        razorpay_status: candidatePayment.status,
        marked_paid: finalizeRes.ok,
      },
      req.ip
    );

    const { data: refreshed } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)')
      .eq('id', order.id)
      .single();

    if (!finalizeRes.ok) {
      return res.status(finalizeRes.statusCode === 402 || finalizeRes.statusCode === 409 ? 200 : finalizeRes.statusCode).json({
        order: sanitizeOrderForClient(refreshed),
        reconciled: false,
        message: finalizeRes.error,
      });
    }

    return res.json({
      order: sanitizeOrderForClient(refreshed),
      reconciled: true,
      message: `Verified Razorpay payment ${candidatePayment.id} as Captured and marked order Paid.`,
    });
  });

  // 12. Admin Manual Refund Status Tracking (NEVER triggers automated Razorpay refunds)
  router.post('/payments/:orderId/refund-status', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.orderId, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const refundStatus = sanitizeText(req.body?.refundStatus, 32) as RefundTrackingStatus;
    const refundReference = sanitizeText(req.body?.refundReference, 80) || null;
    const refundNotes = sanitizeText(req.body?.refundNotes, 250) || null;
    const rawRefundAmount = req.body?.refundAmount;

    if (!VALID_REFUND_STATUSES.includes(refundStatus)) {
      return res.status(400).json({ error: 'Invalid refund tracking status.' });
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: order } = await serviceClient
      .from('orders')
      .select('*, payments (*)')
      .eq('id', orderId)
      .maybeSingle();

    if (!order) return res.status(404).json({ error: 'Order not found.' });

    if (
      refundStatus !== 'none' &&
      order.payment_status !== 'paid' &&
      order.payment_status !== 'refunded' &&
      order.payment_status !== 'partially_refunded'
    ) {
      return res.status(400).json({
        error: 'Refund tracking can only be recorded for Paid orders.',
      });
    }

    const totalOrderAmt = Number(order.total_amount || 0);
    let refundAmount: number | null = null;
    if (rawRefundAmount !== undefined && rawRefundAmount !== null && rawRefundAmount !== '') {
      const parsed = Number(rawRefundAmount);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > totalOrderAmt) {
        return res.status(400).json({
          error: `Refund amount must be between ₹0 and ₹${totalOrderAmt.toLocaleString('en-IN')}.`,
        });
      }
      refundAmount = Math.round(parsed * 100) / 100;
    } else if (refundStatus === 'refunded') {
      refundAmount = totalOrderAmt;
    }

    if (refundStatus === 'refunded' || refundStatus === 'partially_refunded') {
      await serviceClient
        .from('orders')
        .update({ payment_status: refundStatus })
        .eq('id', order.id);
    } else if (
      refundStatus === 'none' &&
      (order.payment_status === 'refunded' || order.payment_status === 'partially_refunded')
    ) {
      await serviceClient
        .from('orders')
        .update({ payment_status: 'paid' })
        .eq('id', order.id);
    }

    const targetPayment =
      (order.payments ?? []).find((p: any) => p.status === 'captured' || p.status === 'refunded') ||
      (order.payments ?? [])[0] ||
      null;

    if (targetPayment) {
      const prevRaw =
        targetPayment.raw_payload && typeof targetPayment.raw_payload === 'object'
          ? targetPayment.raw_payload
          : {};
      const nextPmtStatus =
        refundStatus === 'refunded'
          ? 'refunded'
          : targetPayment.status === 'refunded' && refundStatus === 'none'
          ? 'captured'
          : targetPayment.status;

      await serviceClient
        .from('payments')
        .update({
          status: nextPmtStatus,
          raw_payload: {
            ...prevRaw,
            refund_tracking: {
              status: refundStatus,
              amount: refundAmount,
              reference: refundReference,
              notes: refundNotes,
              updated_by: req.userId!,
              updated_at: new Date().toISOString(),
            },
          },
        })
        .eq('id', targetPayment.id);
    }

    await logAdminActivity(
      req.accessToken!,
      req.userId!,
      'manual_refund_status_update',
      'order',
      order.id,
      {
        order_number: order.order_number,
        refund_status: refundStatus,
        refund_amount: refundAmount,
        refund_reference: refundReference,
        note: 'Tracking update only; no automated gateway refund triggered.',
      },
      req.ip
    );

    const { data: refreshed } = await serviceClient
      .from('orders')
      .select('*, order_items (*), payments (*), shipments (*), shipment_events (*), pickup_requests (*), shipping_labels (*)')
      .eq('id', order.id)
      .single();

    const [hydrated] = refreshed
      ? await attachGstInvoicesToOrders(serviceClient, [sanitizeOrderForClient(refreshed)], {
          customerView: false,
        })
      : [null];

    return res.json({
      order: hydrated,
      message: `Refund tracking updated to "${refundStatus.replace(/_/g, ' ')}" (tracking only, no automatic payout sent).`,
    });
  });

  // 13. GST & INVOICE MANAGEMENT (Phase 6)
  router.get('/gst/config', async (_req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const config = await getGstSellerConfig(serviceClient);
    return res.json({ config, states: INDIAN_GST_STATES });
  });

  router.patch('/gst/config', async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!serviceClient || !userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: current } = await serviceClient.from('store_settings').select('*').limit(1).maybeSingle();
    if (!current) return res.status(404).json({ error: 'Store settings row missing.' });

    const legalBusinessName = sanitizeText(req.body?.legalBusinessName, 140);
    const gstinRaw = sanitizeText(req.body?.gstin, 20).toUpperCase().replace(/\s+/g, '');
    const gstinCheck = validateGstinFormat(gstinRaw);

    if (!legalBusinessName || legalBusinessName.length < 3) {
      return res.status(400).json({ error: 'Legal business name must be at least 3 characters.' });
    }
    if (!gstinCheck.valid) {
      return res.status(400).json({
        error: 'Enter a valid 15-character Indian GSTIN (example: 27ABCDE1234F1Z5).',
      });
    }

    const regInput = req.body?.registeredAddress || {};
    const addressLine1 = sanitizeText(regInput.address_line1, 200);
    const addressLine2 = sanitizeText(regInput.address_line2, 200);
    const city = sanitizeText(regInput.city, 80);
    const pincode = sanitizeText(regInput.pincode, 10);
    const sellerStateCode = sanitizeText(req.body?.sellerStateCode || gstinCheck.stateCode, 4).padStart(2, '0');
    const matchedState = INDIAN_GST_STATES.find((s) => s.code === sellerStateCode);
    const sellerState = matchedState?.name || sanitizeText(req.body?.sellerState, 60);

    if (!addressLine1 || !city || !/^[1-9][0-9]{5}$/.test(pincode)) {
      return res.status(400).json({
        error: 'Registered street address, city, and valid 6-digit Indian pincode are required.',
      });
    }
    if (!matchedState) {
      return res.status(400).json({ error: 'Select a valid Indian GST State / Union Territory.' });
    }
    if (gstinCheck.stateCode && gstinCheck.stateCode !== matchedState.code) {
      return res.status(400).json({
        error: `GSTIN first 2 digits (${gstinCheck.stateCode}) do not match ${matchedState.name} (${matchedState.code}).`,
      });
    }

    const invoicePrefix =
      sanitizeText(req.body?.invoicePrefix, 10).toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'VK';
    const separator = req.body?.invoiceFySeparator === '-' ? '-' : '/';

    let cleanLogoUrl: string | null = current.logo_url || null;
    if (req.body?.logoUrl !== undefined) {
      const candidate = sanitizeText(req.body.logoUrl, 400);
      if (!candidate) {
        cleanLogoUrl = null;
      } else if (
        candidate.startsWith('/assets/') ||
        candidate.startsWith('/src/assets/') ||
        isSafeHttpUrl(candidate)
      ) {
        cleanLogoUrl = candidate;
      } else {
        return res.status(400).json({ error: 'Logo URL must be a valid HTTP/HTTPS URL or asset path.' });
      }
    }

    const updates: Record<string, unknown> = {
      legal_business_name: legalBusinessName,
      gstin: gstinCheck.normalized,
      registered_address: {
        address_line1: addressLine1,
        address_line2: addressLine2 || null,
        city,
        state: matchedState.name,
        state_code: matchedState.code,
        pincode,
      },
      seller_state: sellerState,
      seller_state_code: matchedState.code,
      invoice_prefix: invoicePrefix,
      invoice_fy_separator: separator,
      logo_url: cleanLogoUrl,
    };

    if (req.body?.storeName !== undefined && sanitizeText(req.body.storeName, 80)) {
      updates.store_name = sanitizeText(req.body.storeName, 80);
    }

    const { data: savedRow, error } = await serviceClient
      .from('store_settings')
      .update(updates)
      .eq('id', current.id)
      .select('*')
      .single();

    if (error) {
      return res.status(400).json({
        error: error.message.includes('column')
          ? 'Run SQL migration 007_gst_invoices_phase6.sql in Supabase first to save GST business fields.'
          : error.message,
      });
    }

    await logAdminActivity(
      req.accessToken!,
      req.userId!,
      'update_gst_configuration',
      'store_settings',
      current.id,
      {
        legal_business_name: legalBusinessName,
        gstin: gstinCheck.normalized,
        seller_state: matchedState.name,
        seller_state_code: matchedState.code,
        invoice_prefix: invoicePrefix,
      },
      req.ip
    );

    return res.json({ config: validateSellerGstConfig(savedRow) });
  });

  router.get('/gst/invoices', async (req: AdminAuthedRequest, res: Response) => {
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const paymentMethodFilter = sanitizeText(req.query.paymentMethod, 20).toLowerCase();
    const statusFilter = sanitizeText(req.query.status, 30).toLowerCase();
    const search = sanitizeText(req.query.q, 80).toLowerCase();

    const [config, invoicesRes, ordersRes] = await Promise.all([
      getGstSellerConfig(serviceClient),
      serviceClient
        .from('gst_invoices')
        .select('*, orders (id, order_number, status, payment_method, payment_status, total_amount, created_at)')
        .eq('invoice_type', 'tax_invoice')
        .order('created_at', { ascending: false })
        .limit(200),
      serviceClient
        .from('orders')
        .select('id, order_number, status, payment_method, payment_status, total_amount, address_snapshot, created_at')
        .neq('status', 'cancelled')
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    const schemaMissing = Boolean(
      invoicesRes.error && invoicesRes.error.message?.toLowerCase().includes('gst_invoices')
    );
    const rawInvoices = invoicesRes.data ?? [];
    const hydratedInvoices = rawInvoices.map((inv: any) => enrichInvoiceAccess(inv, inv.orders));

    const invoiceByOrderId = new Map<string, any>(
      hydratedInvoices.map((inv: any) => [inv.order_id, inv])
    );

    // Eligible orders that still do not have an issued GST invoice
    const pendingOrders: Array<{
      order_id: string;
      order_number: string;
      order_status: string;
      payment_method: string;
      payment_status: string;
      total_amount: number;
      customer_name: string;
      created_at: string;
      invoice_status: string;
      reason: string;
    }> = [];

    for (const o of ordersRes.data ?? []) {
      const existing = invoiceByOrderId.get(o.id);
      const isEligiblePrepaid = o.payment_method === 'razorpay' && o.payment_status === 'paid';
      const isEligibleCodDispatch = o.payment_method === 'cod' && o.status !== 'new';
      if (!isEligiblePrepaid && !isEligibleCodDispatch) continue;

      if (!existing || existing.invoice_status === 'pending_gst_config') {
        pendingOrders.push({
          order_id: o.id,
          order_number: o.order_number,
          order_status: o.status,
          payment_method: o.payment_method,
          payment_status: o.payment_status,
          total_amount: Number(o.total_amount || 0),
          customer_name: o.address_snapshot?.full_name || 'Customer',
          created_at: o.created_at,
          invoice_status: existing?.invoice_status || 'not_generated',
          reason:
            existing?.invoice_status === 'pending_gst_config'
              ? existing.warnings?.[0] || 'Seller GST details incomplete'
              : o.payment_method === 'cod'
              ? 'Ready for dispatch GST invoice'
              : 'Paid order awaiting GST invoice',
        });
      }
    }

    const issuedInvoices = hydratedInvoices.filter((i: any) => i.invoice_status !== 'pending_gst_config');
    const summary = {
      totalInvoices: issuedInvoices.length,
      prepaidInvoices: issuedInvoices.filter((i: any) => i.payment_method === 'razorpay').length,
      codInvoices: issuedInvoices.filter((i: any) => i.payment_method === 'cod').length,
      pendingInvoices: pendingOrders.length,
      cancelledInvoices: issuedInvoices.filter(
        (i: any) => i.invoice_status === 'cancelled' || i.invoice_status === 'credit_note_issued'
      ).length,
    };

    let filtered = issuedInvoices;
    if (paymentMethodFilter && paymentMethodFilter !== 'all') {
      filtered = filtered.filter((i: any) => i.payment_method === paymentMethodFilter);
    }
    if (statusFilter && statusFilter !== 'all') {
      filtered = filtered.filter((i: any) => i.invoice_status === statusFilter);
    }
    if (search) {
      filtered = filtered.filter(
        (i: any) =>
          String(i.invoice_number || '').toLowerCase().includes(search) ||
          String(i.order_number || '').toLowerCase().includes(search) ||
          String(i.buyer_snapshot?.full_name || '').toLowerCase().includes(search)
      );
    }

    return res.json({
      schemaMissing,
      config,
      states: INDIAN_GST_STATES,
      summary,
      invoices: filtered,
      pendingOrders,
    });
  });

  router.post('/gst/invoices/:orderId/generate', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.orderId, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const genRes = await ensureGstInvoiceForOrder({
      orderId,
      triggerEvent: 'admin_manual',
      allowPendingPlaceholder: false,
    });

    if (!genRes.ok || !genRes.invoice) {
      return res.status(genRes.statusCode).json({
        error: genRes.error || 'Unable to generate GST tax invoice.',
        pendingConfig: genRes.pendingConfig,
        configErrors: genRes.configErrors,
      });
    }

    if (!genRes.alreadyExisted) {
      await logAdminActivity(
        req.accessToken!,
        req.userId!,
        'issue_gst_invoice',
        'order',
        orderId,
        {
          invoice_number: genRes.invoice.invoice_number,
          order_number: genRes.invoice.order_number,
          grand_total: genRes.invoice.grand_total,
        },
        req.ip
      );
    }

    return res.status(genRes.alreadyExisted ? 200 : 201).json({
      invoice: genRes.invoice,
      alreadyExisted: Boolean(genRes.alreadyExisted),
    });
  });

  router.post('/gst/invoices/:orderId/cancel', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.orderId, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const reason = sanitizeText(req.body?.reason, 240);
    const issueCreditNote = req.body?.issueCreditNote !== false;
    if (!reason || reason.length < 4) {
      return res.status(400).json({ error: 'Provide a clear cancellation / credit note reason (min 4 characters).' });
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const existing = await fetchGstInvoiceForOrder(serviceClient, orderId);
    if (!existing || existing.invoice_status === 'pending_gst_config') {
      return res.status(404).json({ error: 'No issued GST invoice found for this order.' });
    }
    if (existing.invoice_status !== 'issued') {
      return res.status(400).json({ error: `Invoice is already marked "${existing.invoice_status}".` });
    }

    await recordInvoiceCancellationOrCreditNote({
      orderId,
      reason,
      issueCreditNote,
    });

    await logAdminActivity(
      req.accessToken!,
      req.userId!,
      issueCreditNote ? 'issue_gst_credit_note' : 'cancel_gst_invoice',
      'order',
      orderId,
      {
        invoice_number: existing.invoice_number,
        reason,
        issue_credit_note: issueCreditNote,
      },
      req.ip
    );

    const updatedInv = await fetchGstInvoiceForOrder(serviceClient, orderId);
    return res.json({ invoice: updatedInv ? enrichInvoiceAccess(updatedInv) : null });
  });

  router.get('/gst/invoices/:orderId/pdf', async (req: AdminAuthedRequest, res: Response) => {
    const orderId = sanitizeText(req.params.orderId, 64);
    if (!UUID_RE.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

    const isDownload = req.query.download === '1';
    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const [{ data: order }, inv] = await Promise.all([
      serviceClient
        .from('orders')
        .select('id, order_number, status, payment_method, payment_status')
        .eq('id', orderId)
        .maybeSingle(),
      fetchGstInvoiceForOrder(serviceClient, orderId),
    ]);

    if (!order || !inv || inv.invoice_status === 'pending_gst_config') {
      return res.status(404).json({ error: 'Issued GST tax invoice not found for this order.' });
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

  // 14. STOREFRONT BANNERS MANAGEMENT
  router.get('/banners', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('banners')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ banners: data ?? [] });
  });

  router.post('/banners', async (req: AdminAuthedRequest, res: Response) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const title = sanitizeText(req.body?.title, 120);
    const subtitle = sanitizeText(req.body?.subtitle, 220) || null;
    const imageUrl = sanitizeText(req.body?.imageUrl, 500);
    const targetUrl = sanitizeText(req.body?.targetUrl, 240) || null;
    const placement = ['hero', 'mid', 'promo'].includes(req.body?.placement) ? req.body.placement : 'hero';
    const sortOrder = Number(req.body?.sortOrder ?? 0) || 0;
    const isActive = req.body?.isActive !== false;

    if (!title || title.length < 2) {
      return res.status(400).json({ error: 'Banner title is required.' });
    }
    if (!imageUrl || (!imageUrl.startsWith('/src/assets/') && !imageUrl.startsWith('/assets/') && !isSafeHttpUrl(imageUrl))) {
      return res.status(400).json({ error: 'Valid banner image URL is required.' });
    }

    const { data, error } = await userClient
      .from('banners')
      .insert({
        title,
        subtitle,
        image_url: imageUrl,
        target_url: targetUrl,
        placement,
        sort_order: sortOrder,
        is_active: isActive,
      })
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    await logAdminActivity(req.accessToken!, req.userId!, 'create_banner', 'banner', data.id, { title }, req.ip);
    return res.status(201).json({ banner: data });
  });

  router.patch('/banners/:id', async (req: AdminAuthedRequest, res: Response) => {
    const id = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'Invalid banner ID.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const updates: Record<string, unknown> = {};
    if (req.body?.isActive !== undefined) updates.is_active = Boolean(req.body.isActive);
    if (req.body?.title !== undefined) updates.title = sanitizeText(req.body.title, 120);
    if (req.body?.subtitle !== undefined) updates.subtitle = sanitizeText(req.body.subtitle, 220) || null;
    if (req.body?.sortOrder !== undefined) updates.sort_order = Number(req.body.sortOrder) || 0;

    const { data, error } = await userClient
      .from('banners')
      .update(updates)
      .eq('id', id)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ banner: data });
  });

  router.delete('/banners/:id', async (req: AdminAuthedRequest, res: Response) => {
    const id = sanitizeText(req.params.id, 64);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: 'Invalid banner ID.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { error } = await userClient.from('banners').delete().eq('id', id);
    if (error) return res.status(400).json({ error: error.message });
    return res.json({ ok: true });
  });

  return router;
}
