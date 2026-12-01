import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response, Router } from 'express';
import {
  createAnonSupabaseClient,
  createServiceSupabaseClient,
  createUserSupabaseClient,
  isSupabaseConfigured,
} from './supabaseClient.js';
import { isSafeHttpUrl, sanitizeText, slugify, verifyImageMagicBytes } from './security.js';
import type { ProductStatus, RlsVerificationCheck } from '../types/vexokart.js';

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
    const keywords = Array.isArray(req.body?.keywords)
      ? req.body.keywords.map((k: unknown) => sanitizeText(k, 40)).filter(Boolean).slice(0, 20)
      : typeof req.body?.keywords === 'string'
      ? req.body.keywords.split(',').map((k: string) => sanitizeText(k, 40)).filter(Boolean).slice(0, 20)
      : [];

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

    if (Array.isArray(req.body?.keywords)) {
      updates.keywords = req.body.keywords.map((k: unknown) => sanitizeText(k, 40)).filter(Boolean).slice(0, 20);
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
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('orders')
      .select('*, order_items (*), payments (*)')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ orders: data ?? [] });
  });

  return router;
}
