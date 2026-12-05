-- VexoKart Migration 011: Fix Missing Shipments Schema Columns & Refresh PostgREST Schema Cache
-- Safe, additive, idempotent migration. Does NOT drop/rename columns or delete any existing rows.

-- 1. Add missing shipment dimension & courier metadata columns (nullable to preserve existing rows)
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS length_cm NUMERIC(8,2) CHECK (length_cm IS NULL OR length_cm > 0),
  ADD COLUMN IF NOT EXISTS breadth_cm NUMERIC(8,2) CHECK (breadth_cm IS NULL OR breadth_cm > 0),
  ADD COLUMN IF NOT EXISTS height_cm NUMERIC(8,2) CHECK (height_cm IS NULL OR height_cm > 0),
  ADD COLUMN IF NOT EXISTS pickup_location_name TEXT,
  ADD COLUMN IF NOT EXISTS provider_status_code INTEGER;

-- 2. Backfill dimension columns for any shipments recorded with package_metrics in raw_response
UPDATE public.shipments
SET
  length_cm = COALESCE(length_cm, NULLIF((raw_response -> 'package_metrics' ->> 'length_cm'), '')::numeric),
  breadth_cm = COALESCE(breadth_cm, NULLIF((raw_response -> 'package_metrics' ->> 'breadth_cm'), '')::numeric),
  height_cm = COALESCE(height_cm, NULLIF((raw_response -> 'package_metrics' ->> 'height_cm'), '')::numeric),
  pickup_location_name = COALESCE(pickup_location_name, NULLIF((raw_response -> 'package_metrics' ->> 'pickup_location_name'), ''))
WHERE raw_response IS NOT NULL
  AND raw_response ? 'package_metrics'
  AND (
    length_cm IS NULL
    OR breadth_cm IS NULL
    OR height_cm IS NULL
    OR pickup_location_name IS NULL
  );

-- 3. Prevent duplicate active shipments per order (cancelled shipments remain allowed)
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_active_order
  ON public.shipments(order_id)
  WHERE status <> 'cancelled';

-- 4. Ensure shipping_api_logs exists (from Phase 4 Migration 005)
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

-- 5. Refresh Supabase PostgREST schema cache so newly added columns are immediately visible
NOTIFY pgrst, 'reload schema';
