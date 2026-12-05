-- VexoKart Migration 010: Phase 10 Production Launch Readiness, Shiprocket Safe Test Mode & Custom Shipping Labels
-- Safe, idempotent migration designed for live production Supabase projects.
-- Preserves all existing tables, data, orders, payments, GST invoices, and RLS protections.

-- ============================================================================
-- 1. PRODUCT FRAGILE FLAG (Synced with products.keywords for Custom AWB Labels)
-- ============================================================================
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS is_fragile BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill is_fragile for any existing products tagged with 'fragile' in keywords
UPDATE public.products
SET is_fragile = TRUE
WHERE is_fragile = FALSE
  AND EXISTS (
    SELECT 1
    FROM unnest(COALESCE(keywords, '{}'::text[])) AS kw
    WHERE lower(trim(kw)) = 'fragile'
  );

-- Keep products.is_fragile and 'fragile' keyword synchronized both ways
CREATE OR REPLACE FUNCTION public.sync_product_fragile_keyword()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_has_kw BOOLEAN;
  v_cleaned TEXT[];
BEGIN
  SELECT COALESCE(
    ARRAY(
      SELECT kw
      FROM unnest(COALESCE(NEW.keywords, '{}'::text[])) AS kw
      WHERE trim(kw) <> ''
    ),
    '{}'::text[]
  ) INTO v_cleaned;

  v_has_kw := EXISTS (
    SELECT 1 FROM unnest(v_cleaned) AS kw WHERE lower(trim(kw)) = 'fragile'
  );

  IF TG_OP = 'INSERT' THEN
    IF NEW.is_fragile AND NOT v_has_kw THEN
      NEW.keywords := array_append(v_cleaned, 'fragile');
    ELSIF v_has_kw AND NOT NEW.is_fragile THEN
      NEW.is_fragile := TRUE;
      NEW.keywords := v_cleaned;
    ELSE
      NEW.keywords := v_cleaned;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.keywords IS DISTINCT FROM OLD.keywords THEN
    NEW.is_fragile := v_has_kw;
    NEW.keywords := v_cleaned;
  ELSIF NEW.is_fragile IS DISTINCT FROM OLD.is_fragile THEN
    IF NEW.is_fragile AND NOT v_has_kw THEN
      NEW.keywords := array_append(v_cleaned, 'fragile');
    ELSIF NOT NEW.is_fragile AND v_has_kw THEN
      NEW.keywords := COALESCE(
        ARRAY(
          SELECT kw
          FROM unnest(v_cleaned) AS kw
          WHERE lower(trim(kw)) <> 'fragile'
        ),
        '{}'::text[]
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_product_fragile_keyword ON public.products;
CREATE TRIGGER trg_sync_product_fragile_keyword
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.sync_product_fragile_keyword();

-- ============================================================================
-- 2. SHIPPING LABELS AUDIT COLUMNS, TRIGGER & CUSTOM BARCODE METADATA
-- ============================================================================
ALTER TABLE public.shipping_labels
  ADD COLUMN IF NOT EXISTS raw_response JSONB,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_shipping_labels_updated_at ON public.shipping_labels;
CREATE TRIGGER trg_shipping_labels_updated_at
  BEFORE UPDATE ON public.shipping_labels
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Ensure shipping_labels remains strictly admin-managed under RLS
ALTER TABLE public.shipping_labels ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage shipping labels" ON public.shipping_labels;
CREATE POLICY "Admins manage shipping labels" ON public.shipping_labels
  FOR ALL USING (public.is_admin());

-- ============================================================================
-- 3. SAFE DEFAULT COURIER & STORE SINGLETON INITIALIZATION
-- ============================================================================
-- Ensure Shiprocket courier_accounts record exists in Safe Test Mode by default
INSERT INTO public.courier_accounts (
  provider,
  display_name,
  is_active,
  is_sandbox,
  config_meta
)
VALUES (
  'shiprocket',
  'Shiprocket',
  FALSE,
  TRUE,
  '{"shipping_mode":"test"}'::jsonb
)
ON CONFLICT (provider) DO NOTHING;

-- Ensure at least one store_settings singleton row exists for production storefront/SEO/GST
INSERT INTO public.store_settings (
  store_name,
  tagline,
  delivery_fee,
  free_delivery_threshold,
  cod_enabled,
  online_payment_enabled,
  invoice_prefix
)
SELECT
  'VexoKart',
  'Shop Online, Shop Smart.',
  49.00,
  499.00,
  TRUE,
  FALSE,
  'VK'
WHERE NOT EXISTS (SELECT 1 FROM public.store_settings);

-- ============================================================================
-- 4. PRODUCTION SECURITY HARDENING (RPC & TRIGGER FUNCTION SEARCH PATHS)
-- ============================================================================
-- Restrict GST sequence allocator to backend service_role only so clients cannot increment invoice counters directly
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'allocate_gst_invoice_sequence'
  ) THEN
    REVOKE ALL ON FUNCTION public.allocate_gst_invoice_sequence(TEXT) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.allocate_gst_invoice_sequence(TEXT) TO service_role;
  END IF;
END $$;

-- Lock search_path on trigger helper functions for Supabase Security Advisor compliance
ALTER FUNCTION public.update_updated_at_column() SET search_path = public;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'prevent_gst_invoice_delete'
  ) THEN
    ALTER FUNCTION public.prevent_gst_invoice_delete() SET search_path = public;
  END IF;
END $$;

-- ============================================================================
-- 5. PRODUCTION PERFORMANCE INDEXES (SEARCH, SHIPPING, NOTIFICATIONS, AUDIT)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_shipping_labels_order_shipment
  ON public.shipping_labels(order_id, shipment_id);

CREATE INDEX IF NOT EXISTS idx_shipping_labels_barcode
  ON public.shipping_labels(barcode_value)
  WHERE barcode_value IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shipments_status_created
  ON public.shipments(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_shipments_provider_shipment_id
  ON public.shipments(provider_shipment_id)
  WHERE provider_shipment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON public.notifications(user_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_logs_entity
  ON public.admin_activity_logs(entity_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_products_keywords_gin
  ON public.products USING GIN (keywords);

CREATE INDEX IF NOT EXISTS idx_products_fragile
  ON public.products(is_fragile)
  WHERE is_fragile = TRUE;
