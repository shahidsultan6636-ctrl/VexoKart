-- VexoKart Phase 4 Shipping Migration 005
-- Safe incremental additions for Shiprocket API logging, shipment dimensions, and duplicate booking guard

-- 1. Extend shipments table with package dimensions & pickup location metadata
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS length_cm NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS breadth_cm NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS height_cm NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS pickup_location_name TEXT,
  ADD COLUMN IF NOT EXISTS provider_status_code INTEGER;

-- Prevent duplicate active shipments per order (cancelled shipments remain allowed for re-booking)
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_active_order
  ON public.shipments(order_id)
  WHERE status <> 'cancelled';

-- 2. Extend shipping_labels table for provider response audit & timestamps
ALTER TABLE public.shipping_labels
  ADD COLUMN IF NOT EXISTS raw_response JSONB,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 3. Dedicated Shipping API Logs table (never stores raw API secrets/passwords)
CREATE TABLE IF NOT EXISTS public.shipping_api_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  shipment_id UUID REFERENCES public.shipments(id) ON DELETE SET NULL,
  admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'shiprocket',
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'POST',
  http_status INTEGER,
  success BOOLEAN NOT NULL DEFAULT FALSE,
  request_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipping_api_logs_created ON public.shipping_api_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipping_api_logs_order ON public.shipping_api_logs(order_id, created_at DESC);

ALTER TABLE public.shipping_api_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage shipping api logs" ON public.shipping_api_logs;
CREATE POLICY "Admins manage shipping api logs" ON public.shipping_api_logs
  FOR ALL USING (public.is_admin());
