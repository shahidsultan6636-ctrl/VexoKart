import { Router, type Response } from 'express';
import { createServiceSupabaseClient } from './supabaseClient.js';
import { sanitizeText } from './security.js';
import { requireAdmin, type AdminAuthedRequest } from './adminRoutes.js';
import {
  computeCompleteAnalytics,
  generateAnalyticsCsv,
} from './analyticsService.js';
import type { AnalyticsDatePreset, TimeSeriesInterval } from '../types/vexokart.js';

function wrapAsync(fn: (req: any, res: Response) => Promise<any>) {
  return (req: any, res: Response, next: any) => {
    fn(req, res).catch(next);
  };
}

export function createAnalyticsRouter(): Router {
  const router = Router();
  router.use(requireAdmin);

  // 1. Complete Analytics & BI Payload
  router.get(
    '/dashboard',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const preset = (sanitizeText(req.query.preset, 20) || '30d') as AnalyticsDatePreset;
      const startDate = sanitizeText(req.query.startDate, 40);
      const endDate = sanitizeText(req.query.endDate, 40);
      const interval = (sanitizeText(req.query.interval, 20) || 'daily') as TimeSeriesInterval;

      const data = await computeCompleteAnalytics({
        serviceClient,
        preset,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        interval,
      });

      return res.json({ ok: true, data });
    })
  );

  // 2. CSV Report Export
  router.get(
    '/export',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const reportType = (sanitizeText(req.query.type, 20) || 'sales') as 'sales' | 'orders' | 'products';
      const preset = (sanitizeText(req.query.preset, 20) || '30d') as AnalyticsDatePreset;
      const startDate = sanitizeText(req.query.startDate, 40);
      const endDate = sanitizeText(req.query.endDate, 40);
      const statusFilter = sanitizeText(req.query.status, 30);

      const { filename, csvContent } = await generateAnalyticsCsv({
        serviceClient,
        reportType,
        preset,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        statusFilter: statusFilter || undefined,
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(csvContent);
    })
  );

  // 3. Update Product Purchase Cost (COGS)
  router.patch(
    '/products/:id/cost',
    wrapAsync(async (req: AdminAuthedRequest, res: Response) => {
      const serviceClient = createServiceSupabaseClient();
      if (!serviceClient) return res.status(503).json({ error: 'Supabase unavailable.' });

      const productId = sanitizeText(req.params.id, 64);
      const rawCost = req.body?.costPrice;
      const parsedCost =
        rawCost === null || rawCost === '' || rawCost === undefined
          ? null
          : Math.max(0, Math.round(Number(rawCost) * 100) / 100);

      const { data, error } = await serviceClient
        .from('products')
        .update({ cost_price: parsedCost, updated_at: new Date().toISOString() })
        .eq('id', productId)
        .select('id, name, sku, cost_price')
        .single();

      if (error) return res.status(400).json({ error: error.message });

      return res.json({
        ok: true,
        product: data,
        message: `Product cost price updated to ${parsedCost !== null ? `₹${parsedCost}` : 'Unrecorded'}.`,
      });
    })
  );

  return router;
}
