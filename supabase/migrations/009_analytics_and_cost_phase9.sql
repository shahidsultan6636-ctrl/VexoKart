-- VexoKart Migration 009: Phase 9 Advanced Analytics, COGS & Business Intelligence
-- Adds cost_price to products for optional profit calculation
-- Adds high-performance indexing for temporal analytics and reporting

-- 1. Add cost_price to products table
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' 
      AND table_name = 'products' 
      AND column_name = 'cost_price'
  ) THEN
    ALTER TABLE public.products 
    ADD COLUMN cost_price NUMERIC(12,2) CHECK (cost_price IS NULL OR cost_price >= 0);
  END IF;
END $$;

-- 2. Performance Indexes for Analytics Queries
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON public.orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_payment_method ON public.orders(payment_method);
CREATE INDEX IF NOT EXISTS idx_payments_created_at ON public.payments(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments(status);
CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON public.order_items(product_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_profiles_created_at ON public.profiles(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_records_created_at ON public.refund_records(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_records_status ON public.refund_records(status);
