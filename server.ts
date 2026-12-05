import crypto from 'crypto';
import dotenv from 'dotenv';
dotenv.config();

import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CANONICAL_CATEGORIES, DEFAULT_STORE_SETTINGS } from './src/server/categoriesSeed.js';
import {
  createAnonSupabaseClient,
  createServiceSupabaseClient,
  createUserSupabaseClient,
  isSupabaseConfigured,
} from './src/server/supabaseClient.js';
import {
  describeIndianPostalZone,
  isValidEmail,
  isValidIndianPhone,
  isValidIndianPincode,
  rateLimit,
  sanitizeText,
  securityHeaders,
} from './src/server/security.js';
import { createAdminRouter, syncAdminPromotion } from './src/server/adminRoutes.js';
import { createCartAndCheckoutRouter } from './src/server/cartAndCheckoutRoutes.js';
import { createShippingRouter } from './src/server/shippingRoutes.js';
import {
  createReturnsRouter,
  createAdminReturnsRouter,
  createAdminCancellationsRouter,
} from './src/server/returnsRoutes.js';
import { createAnalyticsRouter } from './src/server/analyticsRoutes.js';
import { createLegalAndSeoRouter } from './src/server/legalAndSeoRoutes.js';
import {
  isShiprocketConfigured,
  logShippingApiCall,
  mapShiprocketStatus,
  parseIsoDateOrNull,
} from './src/server/shiprocketService.js';
import {
  fetchRazorpayPaymentApi,
  finalizeVerifiedRazorpayOrder,
  getRazorpayMode,
  isRazorpayConfigured,
  verifyRazorpayWebhookSignature,
} from './src/server/razorpayService.js';
import { recordInvoiceCancellationOrCreditNote } from './src/server/gstInvoiceService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

interface AuthedRequest extends Request {
  accessToken?: string;
  userId?: string;
  userEmail?: string;
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 10 ? token : null;
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    if (!isSupabaseConfigured()) {
      return res.status(503).json({
        error: 'Authentication requires Supabase configuration (SUPABASE_URL and SUPABASE_ANON_KEY).',
        code: 'SUPABASE_NOT_CONFIGURED',
      });
    }

    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }

    const anon = createAnonSupabaseClient();
    if (!anon) {
      return res.status(503).json({ error: 'Supabase client unavailable.', code: 'SUPABASE_NOT_CONFIGURED' });
    }

    const { data, error } = await anon.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    }

    req.accessToken = token;
    req.userId = data.user.id;
    req.userEmail = data.user.email ?? undefined;
    return next();
  } catch (err: any) {
    console.error('[requireAuth error]', err?.message || err);
    if (res.headersSent) return;
    return res.status(502).json({ error: 'Authentication verification failed. Please retry.' });
  }
}

function hydrateProductRow(p: any) {
  const images = [...(p.product_images ?? [])].sort((a, b) => a.sort_order - b.sort_order);
  const primary = images.find((img) => img.is_primary) || images[0] || null;
  const baseInv = (p.inventory ?? []).find((inv: any) => !inv.variant_id) || p.inventory?.[0];
  const variants = (p.product_variants ?? []).filter((v: any) => v.is_active !== false);

  return {
    id: p.id,
    category_id: p.category_id,
    category_name: p.categories?.name ?? undefined,
    category_slug: p.categories?.slug ?? undefined,
    name: p.name,
    slug: p.slug,
    sku: p.sku,
    brand: p.brand,
    description: p.description,
    keywords: p.keywords ?? [],
    hsn_code: p.hsn_code ?? null,
    mrp: Number(p.mrp),
    selling_price: Number(p.selling_price),
    discount_percent: Number(p.discount_percent ?? 0),
    gst_rate: Number(p.gst_rate ?? 0),
    weight_grams: Number(p.weight_grams ?? 500),
    length_cm: Number(p.length_cm ?? 15),
    breadth_cm: Number(p.breadth_cm ?? 15),
    height_cm: Number(p.height_cm ?? 10),
    status: p.status,
    is_featured: Boolean(p.is_featured),
    stock_quantity: Number(baseInv?.stock_quantity ?? 0),
    low_stock_threshold: Number(baseInv?.low_stock_threshold ?? 5),
    primary_image_url: primary?.image_url ?? null,
    images,
    variants,
    created_at: p.created_at,
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(securityHeaders);

  // Raw-body Razorpay Webhook Verification (must precede express.json)
  app.post(
    '/api/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '512kb' }),
    async (req, res) => {
      const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '';
      if (!webhookSecret) {
        return res.status(503).json({ error: 'Razorpay webhook secret not configured.' });
      }
      const signature = String(req.headers['x-razorpay-signature'] || '');
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

      if (!verifyRazorpayWebhookSignature(rawBody, signature, webhookSecret)) {
        return res.status(401).json({ error: 'Invalid webhook signature.' });
      }

      try {
        const event = JSON.parse(rawBody.toString('utf8'));
        const eventType = String(event?.event || '');
        const paymentEntity = event?.payload?.payment?.entity;
        const refundEntity = event?.payload?.refund?.entity;
        const serviceClient = createServiceSupabaseClient();

        if (serviceClient && paymentEntity?.order_id) {
          const rzpOrderId = sanitizeText(paymentEntity.order_id, 100);
          const rzpPaymentId = sanitizeText(paymentEntity.id, 100);

          const { data: pmt } = await serviceClient
            .from('payments')
            .select('id, order_id, status, raw_payload, orders (id, payment_status, total_amount)')
            .eq('provider_order_id', rzpOrderId)
            .maybeSingle();

          if (pmt) {
            if (eventType === 'payment.captured' || eventType === 'order.paid') {
              if (pmt.status !== 'captured' || (pmt.orders as any)?.payment_status !== 'paid') {
                let authoritativePayment = paymentEntity;
                if (isRazorpayConfigured() && rzpPaymentId) {
                  const liveFetch = await fetchRazorpayPaymentApi(rzpPaymentId);
                  if (liveFetch.ok) authoritativePayment = liveFetch.data;
                }
                await finalizeVerifiedRazorpayOrder({
                  orderId: pmt.order_id,
                  paymentRowId: pmt.id,
                  razorpayOrderId: rzpOrderId,
                  razorpayPaymentId: rzpPaymentId,
                  verifiedPayment: authoritativePayment,
                  source: 'webhook',
                });
              }
            } else if (eventType === 'payment.failed') {
              const orderObj = pmt.orders as any;
              if (orderObj?.payment_status !== 'paid' && pmt.status !== 'captured') {
                const prevRaw =
                  pmt.raw_payload && typeof pmt.raw_payload === 'object' ? pmt.raw_payload : {};
                const failReason =
                  sanitizeText(paymentEntity.error_description || paymentEntity.error_reason, 200) ||
                  'Payment failed (webhook confirmation).';
                await serviceClient
                  .from('payments')
                  .update({
                    status: 'failed',
                    ...(rzpPaymentId ? { provider_payment_id: rzpPaymentId } : {}),
                    method_detail: 'Razorpay Payment Failed',
                    raw_payload: {
                      ...prevRaw,
                      failure_reason: failReason,
                      razorpay_status: 'failed',
                      updated_at: new Date().toISOString(),
                    },
                  })
                  .eq('id', pmt.id)
                  .neq('status', 'captured');

                await serviceClient
                  .from('orders')
                  .update({ payment_status: 'failed' })
                  .eq('id', pmt.order_id)
                  .neq('payment_status', 'paid');
              }
            }
          }
        }

        if (serviceClient && refundEntity?.payment_id && (eventType === 'refund.created' || eventType === 'refund.processed')) {
          const { data: pmt } = await serviceClient
            .from('payments')
            .select('id, order_id, amount, raw_payload')
            .eq('provider_payment_id', sanitizeText(refundEntity.payment_id, 100))
            .maybeSingle();
          if (pmt) {
            const refundRupees = Number(refundEntity.amount || 0) / 100;
            const isFull = refundRupees >= Number(pmt.amount || 0);
            const nextRefundStatus =
              eventType === 'refund.processed'
                ? isFull
                  ? 'refunded'
                  : 'partially_refunded'
                : 'refund_processing';
            const prevRaw =
              pmt.raw_payload && typeof pmt.raw_payload === 'object' ? pmt.raw_payload : {};

            await serviceClient
              .from('payments')
              .update({
                ...(eventType === 'refund.processed' && isFull ? { status: 'refunded' } : {}),
                raw_payload: {
                  ...prevRaw,
                  refund_tracking: {
                    status: nextRefundStatus,
                    amount: refundRupees,
                    reference: sanitizeText(refundEntity.id, 80),
                    notes: `Synced from Razorpay webhook (${eventType})`,
                    updated_at: new Date().toISOString(),
                  },
                },
              })
              .eq('id', pmt.id);

            if (eventType === 'refund.processed') {
              await serviceClient
                .from('orders')
                .update({ payment_status: isFull ? 'refunded' : 'partially_refunded' })
                .eq('id', pmt.order_id);
            }
          }
        }
      } catch {
        return res.status(400).json({ error: 'Malformed webhook payload.' });
      }

      return res.json({ received: true });
    }
  );

  // Raw-body Shiprocket Tracking Webhook Verification (must precede express.json)
  app.post(
    '/api/webhooks/shiprocket',
    express.raw({ type: 'application/json', limit: '512kb' }),
    async (req, res) => {
      const startedAt = Date.now();
      const webhookSecret = process.env.SHIPROCKET_WEBHOOK_SECRET?.trim() || '';
      if (!webhookSecret) {
        return res.status(503).json({ error: 'Shiprocket webhook secret not configured.' });
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
      const apiKeyHeader = String(req.headers['x-api-key'] || '').trim();
      const hmacHeader = String(req.headers['x-shiprocket-signature'] || '').trim();

      let valid = false;
      if (apiKeyHeader && apiKeyHeader.length === webhookSecret.length) {
        valid = crypto.timingSafeEqual(Buffer.from(apiKeyHeader), Buffer.from(webhookSecret));
      } else if (hmacHeader) {
        const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
        if (hmacHeader.length === expected.length) {
          valid = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(hmacHeader));
        }
      }

      if (!valid) {
        await logShippingApiCall({
          endpoint: '/webhooks/shiprocket',
          method: 'POST',
          httpStatus: 401,
          success: false,
          errorMessage: 'Invalid Shiprocket webhook token or signature.',
          durationMs: Date.now() - startedAt,
        });
        return res.status(401).json({ error: 'Invalid Shiprocket webhook signature.' });
      }

      try {
        const payload = JSON.parse(rawBody.toString('utf8'));
        const awb = sanitizeText(payload?.awb || payload?.awb_code, 80);
        const srShipmentId = sanitizeText(
          payload?.shipment_id ? String(payload.shipment_id) : '',
          80
        );
        const srOrderId = sanitizeText(
          payload?.sr_order_id || payload?.order_id ? String(payload?.sr_order_id || payload?.order_id) : '',
          80
        );
        const rawStatus = sanitizeText(
          payload?.current_status || payload?.shipment_status || payload?.status,
          80
        );
        const srStatusId = Number(payload?.current_status_id || payload?.shipment_status_id || 0);
        const serviceClient = createServiceSupabaseClient();

        if (serviceClient && (awb || srShipmentId || srOrderId)) {
          let shipment: any = null;
          if (awb) {
            const { data } = await serviceClient
              .from('shipments')
              .select('id, order_id, courier_name, status, tracking_url, estimated_delivery_date')
              .eq('awb_code', awb)
              .maybeSingle();
            shipment = data;
          }
          if (!shipment && srShipmentId) {
            const { data } = await serviceClient
              .from('shipments')
              .select('id, order_id, courier_name, status, tracking_url, estimated_delivery_date')
              .eq('provider_shipment_id', srShipmentId)
              .maybeSingle();
            shipment = data;
          }
          if (!shipment && srOrderId) {
            const { data } = await serviceClient
              .from('shipments')
              .select('id, order_id, courier_name, status, tracking_url, estimated_delivery_date')
              .eq('provider_order_id', srOrderId)
              .maybeSingle();
            shipment = data;
          }

          if (shipment) {
            const mapped = mapShiprocketStatus(rawStatus, srStatusId);
            const parsedEtd = parseIsoDateOrNull(payload?.etd);
            await serviceClient
              .from('shipments')
              .update({
                status: mapped.shipmentStatus,
                tracking_url: payload?.tracking_url || shipment.tracking_url || undefined,
                estimated_delivery_date: parsedEtd || shipment.estimated_delivery_date || undefined,
                raw_response: payload,
              })
              .eq('id', shipment.id);

            const { data: ord } = await serviceClient
              .from('orders')
              .select('id, user_id, order_number, status')
              .eq('id', shipment.order_id)
              .maybeSingle();

            if (ord && ord.status !== 'cancelled' && mapped.orderStatus !== ord.status) {
              await serviceClient
                .from('orders')
                .update({ status: mapped.orderStatus })
                .eq('id', ord.id);

              await serviceClient.from('notifications').insert({
                user_id: ord.user_id,
                order_id: ord.id,
                channel: 'in_app',
                title: `Order ${ord.order_number}: ${mapped.displayLabel}`,
                message: `Shipment ${awb || srShipmentId} update: ${rawStatus || mapped.displayLabel}.`,
                status: 'sent',
                sent_at: new Date().toISOString(),
              });

              if (
                mapped.orderStatus === 'rto' ||
                mapped.orderStatus === 'returned' ||
                mapped.orderStatus === 'cancelled'
              ) {
                try {
                  await recordInvoiceCancellationOrCreditNote({
                    orderId: ord.id,
                    reason: `Webhook ${mapped.displayLabel}: ${rawStatus || mapped.orderStatus}`,
                    issueCreditNote: true,
                  });
                } catch {
                  // Non-fatal
                }
              }
            }

            const scans = Array.isArray(payload?.scans) ? payload.scans : [];
            const latest = scans[0] || null;
            const evLocation = sanitizeText(
              latest?.location || payload?.current_city || payload?.location,
              120
            ) || null;
            const evDesc =
              sanitizeText(latest?.activity || rawStatus, 240) || mapped.displayLabel;
            const evTime =
              parseIsoDateOrNull(latest?.date || payload?.current_timestamp) ||
              new Date().toISOString();

            const { data: existingEvents } = await serviceClient
              .from('shipment_events')
              .select('id, event_status, description, event_time')
              .eq('shipment_id', shipment.id)
              .limit(20);

            const duplicate = (existingEvents ?? []).some(
              (ev: any) =>
                ev.event_status === mapped.displayLabel &&
                (ev.description || '') === evDesc &&
                ev.event_time === evTime
            );

            if (!duplicate) {
              await serviceClient.from('shipment_events').insert({
                shipment_id: shipment.id,
                order_id: shipment.order_id,
                event_status: mapped.displayLabel,
                location: evLocation,
                description: evDesc,
                event_time: evTime,
                raw_payload: payload,
              });
            }

            await logShippingApiCall({
              context: { orderId: shipment.order_id, shipmentId: shipment.id },
              endpoint: '/webhooks/shiprocket',
              method: 'POST',
              httpStatus: 200,
              success: true,
              requestSummary: { awb, srShipmentId, rawStatus, srStatusId },
              responseSummary: { mappedStatus: mapped.orderStatus },
              durationMs: Date.now() - startedAt,
            });
          }
        }
      } catch {
        return res.status(400).json({ error: 'Malformed Shiprocket webhook payload.' });
      }

      return res.json({ received: true });
    }
  );

  app.use(express.json({ limit: '1mb' }));

  const authRateLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, prefix: 'auth' });
  const apiRateLimit = rateLimit({ windowMs: 60 * 1000, max: 150, prefix: 'api' });
  app.use('/api', apiRateLimit);

  // Health Check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'vexokart',
      phase: 6,
      supabaseConfigured: isSupabaseConfigured(),
      razorpayConfigured: isRazorpayConfigured(),
      razorpayMode: getRazorpayMode(),
      shiprocketConfigured: isShiprocketConfigured(),
      gstInvoicingEnabled: true,
      timestamp: new Date().toISOString(),
    });
  });

  // Storefront Bootstrap
  app.get('/api/storefront', async (_req, res) => {
    const supabaseConfigured = isSupabaseConfigured();
    let supabaseSchemaReady = false;
    let storageBucketReady = false;
    let categories = CANONICAL_CATEGORIES;
    let settings: any = DEFAULT_STORE_SETTINGS;
    let products: any[] = [];
    let banners: any[] = [];
    let bestSellerIds: string[] = [];

    if (supabaseConfigured) {
      const client = createAnonSupabaseClient();
      const service = createServiceSupabaseClient();
      if (client) {
        try {
          const [catRes, setRes, prodRes, bannerRes] = await Promise.all([
            client
              .from('categories')
              .select('id, name, slug, parent_id, description, image_url, sort_order, is_active')
              .eq('is_active', true)
              .order('sort_order', { ascending: true }),
            client
              .from('store_settings')
              .select('*')
              .limit(1)
              .maybeSingle(),
            client
              .from('products')
              .select(`
                *,
                categories:category_id (id, name, slug),
                product_images (id, product_id, image_url, alt_text, sort_order, is_primary),
                product_variants (id, product_id, variant_name, sku, mrp, selling_price, attributes, is_active),
                inventory (id, stock_quantity, low_stock_threshold, variant_id)
              `)
              .in('status', ['published', 'out_of_stock'])
              .order('is_featured', { ascending: false })
              .order('created_at', { ascending: false })
              .limit(48),
            client
              .from('banners')
              .select('id, title, subtitle, image_url, target_url, placement, sort_order, is_active, starts_at, ends_at')
              .eq('is_active', true)
              .order('sort_order', { ascending: true }),
          ]);

          if (!catRes.error) {
            supabaseSchemaReady = true;
            if (catRes.data && catRes.data.length > 0) {
              categories = catRes.data;
            }
          }
          if (!setRes.error && setRes.data) {
            settings = {
              store_name: setRes.data.store_name ?? DEFAULT_STORE_SETTINGS.store_name,
              tagline: setRes.data.tagline ?? DEFAULT_STORE_SETTINGS.tagline,
              delivery_fee: Number(setRes.data.delivery_fee ?? DEFAULT_STORE_SETTINGS.delivery_fee),
              free_delivery_threshold: Number(
                setRes.data.free_delivery_threshold ?? DEFAULT_STORE_SETTINGS.free_delivery_threshold
              ),
              cod_enabled: setRes.data.cod_enabled !== false,
              online_payment_enabled: Boolean(setRes.data.online_payment_enabled),
              support_phone: setRes.data.support_phone ?? null,
              support_email: setRes.data.support_email ?? null,
              return_window_days: Number(setRes.data.return_window_days ?? 7),
              social_links:
                setRes.data.social_links && typeof setRes.data.social_links === 'object'
                  ? setRes.data.social_links
                  : null,
            };
          }
          if (!prodRes.error && prodRes.data) {
            products = prodRes.data.map(hydrateProductRow);
          }
          if (!bannerRes.error && Array.isArray(bannerRes.data)) {
            const nowMs = Date.now();
            banners = bannerRes.data.filter((b: any) => {
              const startOk = !b.starts_at || new Date(b.starts_at).getTime() <= nowMs;
              const endOk = !b.ends_at || new Date(b.ends_at).getTime() >= nowMs;
              return startOk && endOk;
            });
          }

          if (service) {
            const [{ data: buckets }, { data: realOrderRows }] = await Promise.all([
              service.storage.listBuckets(),
              service
                .from('orders')
                .select('id, status, order_items (product_id, quantity)')
                .not('status', 'in', '("cancelled","rto","returned")')
                .limit(200),
            ]);
            storageBucketReady = Boolean(buckets?.some((b) => b.id === 'product-images'));

            if (Array.isArray(realOrderRows) && realOrderRows.length > 0) {
              const qtyMap = new Map<string, number>();
              for (const ord of realOrderRows as any[]) {
                for (const item of ord.order_items ?? []) {
                  if (item?.product_id) {
                    qtyMap.set(
                      item.product_id,
                      (qtyMap.get(item.product_id) || 0) + Math.max(1, Number(item.quantity || 1))
                    );
                  }
                }
              }
              bestSellerIds = Array.from(qtyMap.entries())
                .sort((a, b) => b[1] - a[1])
                .map(([pid]) => pid);
            }
          }
        } catch {
          supabaseSchemaReady = false;
        }
      }
    }

    res.json({
      settings,
      categories,
      products,
      banners,
      bestSellerIds,
      integrationStatus: {
        supabaseConfigured,
        supabaseSchemaReady,
        storageBucketReady,
        razorpayConfigured: isRazorpayConfigured(),
        razorpayMode: getRazorpayMode(),
        shiprocketConfigured: isShiprocketConfigured(),
      },
    });
  });

  // Real Promotional Newsletter Signup (never fakes success)
  app.post('/api/newsletter/subscribe', authRateLimit, async (req, res) => {
    if (!isSupabaseConfigured()) {
      return res.status(503).json({
        error: 'Newsletter subscriptions require active Supabase configuration.',
      });
    }

    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const serviceClient = createServiceSupabaseClient();
    if (!serviceClient) {
      return res.status(503).json({ error: 'Database service key is not configured for newsletter signups.' });
    }

    const { error } = await serviceClient
      .from('newsletter_subscribers')
      .upsert(
        {
          email,
          source: 'homepage',
          is_active: true,
        },
        { onConflict: 'email' }
      );

    if (error) {
      const msg = String(error.message || '');
      if (msg.includes('newsletter_subscribers') || error.code === 'PGRST205' || error.code === '42P01') {
        return res.status(503).json({
          error: 'Newsletter subscription storage is not enabled yet. Run Migration 012 in Supabase SQL Editor.',
        });
      }
      return res.status(400).json({ error: msg || 'Unable to save subscription.' });
    }

    return res.status(201).json({
      subscribed: true,
      email,
      message: 'Subscribed! You will receive VexoKart new arrival and offer updates.',
    });
  });

  // Public Products Search & Filter
  app.get('/api/products', async (req, res) => {
    if (!isSupabaseConfigured()) {
      return res.json({ products: [] });
    }
    const client = createAnonSupabaseClient();
    if (!client) return res.json({ products: [] });

    const categorySlug = sanitizeText(req.query.category, 80);
    const search = sanitizeText(req.query.q, 100).toLowerCase();

    let query = client
      .from('products')
      .select(`
        *,
        categories:category_id (id, name, slug),
        product_images (id, product_id, image_url, alt_text, sort_order, is_primary),
        product_variants (id, product_id, variant_name, sku, mrp, selling_price, attributes, is_active),
        inventory (id, stock_quantity, low_stock_threshold, variant_id)
      `)
      .in('status', ['published', 'out_of_stock'])
      .order('created_at', { ascending: false });

    if (categorySlug) {
      const { data: cat } = await client
        .from('categories')
        .select('id')
        .eq('slug', categorySlug)
        .maybeSingle();
      if (cat?.id) {
        query = query.eq('category_id', cat.id);
      }
    }

    const { data, error } = await query.limit(60);
    if (error) return res.status(400).json({ error: error.message });

    let items = (data ?? []).map(hydrateProductRow);
    if (search) {
      items = items.filter(
        (p) =>
          p.name.toLowerCase().includes(search) ||
          p.brand.toLowerCase().includes(search) ||
          p.sku.toLowerCase().includes(search) ||
          p.keywords.some((k: string) => k.toLowerCase().includes(search))
      );
    }

    return res.json({ products: items });
  });

  // Single Product Detail
  app.get('/api/products/:slug', async (req, res) => {
    if (!isSupabaseConfigured()) {
      return res.status(404).json({ error: 'Product not found.' });
    }
    const client = createAnonSupabaseClient();
    if (!client) return res.status(404).json({ error: 'Product not found.' });

    const slug = sanitizeText(req.params.slug, 140);
    const { data, error } = await client
      .from('products')
      .select(`
        *,
        categories:category_id (id, name, slug),
        product_images (id, product_id, image_url, alt_text, sort_order, is_primary),
        product_variants (id, product_id, variant_name, sku, mrp, selling_price, attributes, is_active),
        inventory (id, stock_quantity, low_stock_threshold, variant_id)
      `)
      .eq('slug', slug)
      .in('status', ['published', 'out_of_stock'])
      .maybeSingle();

    if (error || !data) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    return res.json({ product: hydrateProductRow(data) });
  });

  // Categories endpoint
  app.get('/api/categories', async (_req, res) => {
    if (isSupabaseConfigured()) {
      const client = createAnonSupabaseClient();
      if (client) {
        const { data, error } = await client
          .from('categories')
          .select('id, name, slug, parent_id, description, image_url, sort_order, is_active')
          .eq('is_active', true)
          .order('sort_order', { ascending: true });

        if (!error && data && data.length > 0) {
          return res.json({ categories: data, source: 'database' });
        }
      }
    }
    return res.json({ categories: CANONICAL_CATEGORIES, source: 'canonical_seed' });
  });

  // Indian Pincode validation
  app.post('/api/pincode/validate', (req, res) => {
    const pincode = sanitizeText(req.body?.pincode, 10);
    if (!isValidIndianPincode(pincode)) {
      return res.status(400).json({
        valid: false,
        error: 'Please enter a valid 6-digit Indian pincode (e.g. 110001, 400001, 560001).',
      });
    }
    return res.json({
      valid: true,
      pincode,
      zone: describeIndianPostalZone(pincode),
      note: 'Delivery serviceability and courier rates will be verified live once Shiprocket is connected in Shipping Setup.',
    });
  });

  // Serve SQL migrations read-only for mobile-friendly one-tap Supabase setup
  app.get('/api/setup/migrations', (_req, res) => {
    try {
      const migrationsDir = path.resolve(__dirname, 'supabase', 'migrations');
      if (!fs.existsSync(migrationsDir)) {
        return res.status(404).json({ error: 'Migration files not found.' });
      }
      const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      const migrations = files.map((filename) => {
        const fullPath = path.resolve(migrationsDir, filename);
        if (!fullPath.startsWith(migrationsDir + path.sep)) {
          throw new Error('Invalid migration path');
        }
        return {
          filename,
          sql: fs.readFileSync(fullPath, 'utf8'),
        };
      });
      return res.json({ migrations });
    } catch {
      return res.status(500).json({ error: 'Unable to read SQL migrations.' });
    }
  });

  // AUTHENTICATION ROUTES
  app.post('/api/auth/register', authRateLimit, async (req, res) => {
    if (!isSupabaseConfigured()) {
      return res.status(503).json({
        error: 'Supabase is not connected yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in your Secrets panel to enable customer registration.',
        code: 'SUPABASE_NOT_CONFIGURED',
      });
    }

    const fullName = sanitizeText(req.body?.fullName, 80);
    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 15);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (fullName.length < 2) {
      return res.status(400).json({ error: 'Please enter your full name (at least 2 characters).' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (phone && !isValidIndianPhone(phone)) {
      return res.status(400).json({ error: 'Please enter a valid 10-digit Indian mobile number starting with 6-9.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const anon = createAnonSupabaseClient();
    if (!anon) return res.status(503).json({ error: 'Supabase client unavailable.' });

    const { data, error } = await anon.auth.signUp({
      email,
      password,
      options: {
        data: {
          full_name: fullName,
          phone: phone || null,
        },
      },
    });

    if (error) {
      return res.status(400).json({ error: error.message });
    }

    if (data.user) {
      await syncAdminPromotion(data.user.id, data.user.email, fullName);
    }

    let profile = null;
    if (data.session?.access_token && data.user) {
      const userClient = createUserSupabaseClient(data.session.access_token);
      if (userClient) {
        const { data: profData } = await userClient
          .from('profiles')
          .select('*')
          .eq('id', data.user.id)
          .maybeSingle();
        profile = profData;
      }
    }

    return res.status(201).json({
      requiresEmailVerification: !data.session,
      accessToken: data.session?.access_token ?? null,
      profile,
      message: data.session
        ? 'Account created and signed in.'
        : 'Account created! Please check your email inbox to confirm your email before signing in.',
    });
  });

  app.post('/api/auth/login', authRateLimit, async (req, res) => {
    if (!isSupabaseConfigured()) {
      return res.status(503).json({
        error: 'Supabase is not connected yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in your Secrets panel to enable login.',
        code: 'SUPABASE_NOT_CONFIGURED',
      });
    }

    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Please enter a valid email and password.' });
    }

    const anon = createAnonSupabaseClient();
    if (!anon) return res.status(503).json({ error: 'Supabase client unavailable.' });

    const { data, error } = await anon.auth.signInWithPassword({ email, password });
    if (error || !data.session || !data.user) {
      return res.status(401).json({ error: error?.message || 'Invalid email or password.' });
    }

    await syncAdminPromotion(
      data.user.id,
      data.user.email,
      data.user.user_metadata?.full_name as string | undefined
    );

    const userClient = createUserSupabaseClient(data.session.access_token);
    if (!userClient) {
      return res.status(500).json({ error: 'Unable to initialize user session.' });
    }

    const { data: profile, error: profError } = await userClient
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .maybeSingle();

    if (profError || !profile) {
      return res.status(500).json({
        error: 'Signed in, but profile record could not be loaded. Verify SQL migrations 001–003 ran cleanly.',
      });
    }

    return res.json({
      accessToken: data.session.access_token,
      profile,
    });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = extractBearerToken(req);
    if (token && isSupabaseConfigured()) {
      const userClient = createUserSupabaseClient(token);
      if (userClient) await userClient.auth.signOut();
    }
    return res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, async (req: AuthedRequest, res) => {
    await syncAdminPromotion(req.userId!, req.userEmail);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const [profileRes, addressesRes] = await Promise.all([
      userClient.from('profiles').select('*').eq('id', req.userId!).maybeSingle(),
      userClient
        .from('addresses')
        .select('*')
        .eq('user_id', req.userId!)
        .order('is_default', { ascending: false })
        .order('created_at', { ascending: false }),
    ]);

    if (profileRes.error) return res.status(500).json({ error: profileRes.error.message });
    return res.json({
      profile: profileRes.data,
      addresses: addressesRes.data ?? [],
    });
  });

  app.patch('/api/auth/profile', requireAuth, async (req: AuthedRequest, res) => {
    const fullName = sanitizeText(req.body?.fullName, 80);
    const phone = sanitizeText(req.body?.phone, 15);
    const defaultPincode = sanitizeText(req.body?.defaultPincode, 10);

    if (fullName.length < 2) {
      return res.status(400).json({ error: 'Full name must be at least 2 characters.' });
    }
    if (phone && !isValidIndianPhone(phone)) {
      return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.' });
    }
    if (defaultPincode && !isValidIndianPincode(defaultPincode)) {
      return res.status(400).json({ error: 'Enter a valid 6-digit Indian pincode.' });
    }

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('profiles')
      .update({
        full_name: fullName,
        phone: phone || null,
        default_pincode: defaultPincode || null,
      })
      .eq('id', req.userId!)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ profile: data });
  });

  app.post('/api/auth/change-password', authRateLimit, requireAuth, async (req: AuthedRequest, res) => {
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
    }

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { error } = await userClient.auth.updateUser({ password: newPassword });
    if (error) return res.status(400).json({ error: error.message });

    return res.json({ ok: true, message: 'Password updated successfully.' });
  });

  // ADDRESSES CRUD (Strictly scoped to authenticated user via RLS)
  app.get('/api/addresses', requireAuth, async (req: AuthedRequest, res) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data, error } = await userClient
      .from('addresses')
      .select('*')
      .eq('user_id', req.userId!)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ addresses: data ?? [] });
  });

  app.post('/api/addresses', requireAuth, async (req: AuthedRequest, res) => {
    const label = ['Home', 'Work', 'Other'].includes(req.body?.label) ? req.body.label : 'Home';
    const fullName = sanitizeText(req.body?.fullName, 80);
    const phone = sanitizeText(req.body?.phone, 15);
    const addressLine1 = sanitizeText(req.body?.addressLine1, 200);
    const addressLine2 = sanitizeText(req.body?.addressLine2, 200);
    const landmark = sanitizeText(req.body?.landmark, 120);
    const city = sanitizeText(req.body?.city, 80);
    const state = sanitizeText(req.body?.state, 80);
    const pincode = sanitizeText(req.body?.pincode, 10);
    const isDefault = Boolean(req.body?.isDefault);

    if (fullName.length < 2) return res.status(400).json({ error: 'Recipient name is required.' });
    if (!isValidIndianPhone(phone)) return res.status(400).json({ error: 'Valid 10-digit Indian mobile number is required.' });
    if (addressLine1.length < 4) return res.status(400).json({ error: 'House/flat/street address is required.' });
    if (city.length < 2 || state.length < 2) return res.status(400).json({ error: 'City and State are required.' });
    if (!isValidIndianPincode(pincode)) return res.status(400).json({ error: 'Valid 6-digit Indian pincode is required.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    if (isDefault) {
      await userClient.from('addresses').update({ is_default: false }).eq('user_id', req.userId!);
    }

    const { data, error } = await userClient
      .from('addresses')
      .insert({
        user_id: req.userId!,
        label,
        full_name: fullName,
        phone,
        address_line1: addressLine1,
        address_line2: addressLine2 || null,
        landmark: landmark || null,
        city,
        state,
        pincode,
        country: 'India',
        is_default: isDefault,
      })
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.status(201).json({ address: data });
  });

  app.patch('/api/addresses/:id', requireAuth, async (req: AuthedRequest, res) => {
    const addressId = sanitizeText(req.params.id, 64);
    const label = ['Home', 'Work', 'Other'].includes(req.body?.label) ? req.body.label : 'Home';
    const fullName = sanitizeText(req.body?.fullName, 80);
    const phone = sanitizeText(req.body?.phone, 15);
    const addressLine1 = sanitizeText(req.body?.addressLine1, 200);
    const addressLine2 = sanitizeText(req.body?.addressLine2, 200);
    const landmark = sanitizeText(req.body?.landmark, 120);
    const city = sanitizeText(req.body?.city, 80);
    const state = sanitizeText(req.body?.state, 80);
    const pincode = sanitizeText(req.body?.pincode, 10);
    const isDefault = Boolean(req.body?.isDefault);

    if (fullName.length < 2) return res.status(400).json({ error: 'Recipient name is required.' });
    if (!isValidIndianPhone(phone)) return res.status(400).json({ error: 'Valid 10-digit Indian mobile number is required.' });
    if (addressLine1.length < 4) return res.status(400).json({ error: 'House/flat/street address is required.' });
    if (city.length < 2 || state.length < 2) return res.status(400).json({ error: 'City and State are required.' });
    if (!isValidIndianPincode(pincode)) return res.status(400).json({ error: 'Valid 6-digit Indian pincode is required.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    if (isDefault) {
      await userClient.from('addresses').update({ is_default: false }).eq('user_id', req.userId!);
    }

    const { data, error } = await userClient
      .from('addresses')
      .update({
        label,
        full_name: fullName,
        phone,
        address_line1: addressLine1,
        address_line2: addressLine2 || null,
        landmark: landmark || null,
        city,
        state,
        pincode,
        is_default: isDefault,
      })
      .eq('id', addressId)
      .eq('user_id', req.userId!)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ address: data });
  });

  app.patch('/api/addresses/:id/default', requireAuth, async (req: AuthedRequest, res) => {
    const addressId = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    await userClient.from('addresses').update({ is_default: false }).eq('user_id', req.userId!);
    const { data, error } = await userClient
      .from('addresses')
      .update({ is_default: true })
      .eq('id', addressId)
      .eq('user_id', req.userId!)
      .select('*')
      .single();

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ address: data });
  });

  app.delete('/api/addresses/:id', requireAuth, async (req: AuthedRequest, res) => {
    const addressId = sanitizeText(req.params.id, 64);
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { error } = await userClient
      .from('addresses')
      .delete()
      .eq('id', addressId)
      .eq('user_id', req.userId!);

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ ok: true });
  });

  // CUSTOMER WISHLIST (RLS-enforced)
  app.get('/api/wishlist', requireAuth, async (req: AuthedRequest, res) => {
    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    const { data: wishlist } = await userClient
      .from('wishlists')
      .select('id')
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!wishlist) return res.json({ items: [] });

    const { data: items, error } = await userClient
      .from('wishlist_items')
      .select(`
        id, product_id, variant_id, created_at,
        products:product_id (
          *,
          categories:category_id (id, name, slug),
          product_images (id, product_id, image_url, alt_text, sort_order, is_primary),
          product_variants (id, product_id, variant_name, sku, mrp, selling_price, attributes, is_active),
          inventory (id, stock_quantity, low_stock_threshold, variant_id)
        )
      `)
      .eq('wishlist_id', wishlist.id)
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json({ error: error.message });

    return res.json({
      items: (items ?? []).map((item: any) => ({
        id: item.id,
        product_id: item.product_id,
        variant_id: item.variant_id,
        created_at: item.created_at,
        product: item.products ? hydrateProductRow(item.products) : null,
      })),
    });
  });

  app.post('/api/wishlist/toggle', requireAuth, async (req: AuthedRequest, res: Response) => {
    const productId = sanitizeText(req.body?.productId, 64);
    if (!productId) return res.status(400).json({ error: 'Product ID is required.' });

    const userClient = createUserSupabaseClient(req.accessToken!);
    if (!userClient) return res.status(503).json({ error: 'Supabase unavailable.' });

    let { data: wishlist } = await userClient
      .from('wishlists')
      .select('id')
      .eq('user_id', req.userId!)
      .maybeSingle();

    if (!wishlist) {
      const { data: created } = await userClient
        .from('wishlists')
        .insert({ user_id: req.userId! })
        .select('id')
        .single();
      wishlist = created;
    }

    if (!wishlist) return res.status(400).json({ error: 'Unable to access wishlist.' });

    const { data: existing } = await userClient
      .from('wishlist_items')
      .select('id')
      .eq('wishlist_id', wishlist.id)
      .eq('product_id', productId)
      .is('variant_id', null)
      .maybeSingle();

    if (existing) {
      await userClient.from('wishlist_items').delete().eq('id', existing.id);
      return res.json({ wishlisted: false });
    }

    const { error } = await userClient.from('wishlist_items').insert({
      wishlist_id: wishlist.id,
      product_id: productId,
      variant_id: null,
    });

    if (error) return res.status(400).json({ error: error.message });
    return res.json({ wishlisted: true });
  });

  // CART, CHECKOUT, PAYMENTS & ORDERS ROUTES
  app.use('/api', createCartAndCheckoutRouter());

  // CUSTOMER RETURNS, CANCELLATIONS & REFUNDS ROUTES
  app.use('/api/returns', createReturnsRouter());

  // ADMIN RETURNS & REFUNDS ROUTES (Protected by requireAdmin)
  app.use('/api/admin/returns', createAdminReturnsRouter());

  // ADMIN SMART ORDER CANCELLATIONS ROUTES (Protected by requireAdmin)
  app.use('/api/admin/cancellations', createAdminCancellationsRouter());

  // ADMIN ANALYTICS & BUSINESS INTELLIGENCE ROUTES (Protected by requireAdmin)
  app.use('/api/admin/analytics', createAnalyticsRouter());

  // ADMIN SHIPPING ROUTES (Protected by requireAdmin)
  app.use('/api/admin/shipping', createShippingRouter());

  // ADMIN ROUTES (Protected by requireAdmin)
  app.use('/api/admin', createAdminRouter());

  // Ensure unknown /api/* routes always return JSON instead of falling into SPA HTML
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global /api JSON error handler (prevents Express HTML 500 pages breaking fetch().json())
  app.use('/api', (err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[API Unhandled Error]', err?.message || err);
    if (res.headersSent) return;
    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
    return res.status(status).json({
      error: err?.message || 'Unexpected server error while processing API request.',
      diagnostic: {
        stage: 'express_middleware',
        errorType: err?.name || 'Error',
      },
    });
  });

  // LEGAL & SEO ROUTES (robots.txt, sitemap.xml)
  app.use(createLegalAndSeoRouter());

  // Frontend mounting (Vite middleware in dev, static dist in production)
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VexoKart server listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start VexoKart server:', err);
  process.exit(1);
});
