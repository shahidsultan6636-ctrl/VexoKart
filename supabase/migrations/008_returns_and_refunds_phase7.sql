-- VexoKart Phase 7 Returns, Refunds, Cancellations & Replacements Migration 008
-- Adds return/cancellation policy settings, return_requests, return_items, and refund_records tables with strict RLS

-- 1. Extend store_settings for Returns & Cancellations Policy
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS return_window_days INTEGER NOT NULL DEFAULT 7 CHECK (return_window_days >= 0 AND return_window_days <= 90),
  ADD COLUMN IF NOT EXISTS cancellation_window_hours INTEGER NOT NULL DEFAULT 24 CHECK (cancellation_window_hours >= 0 AND cancellation_window_hours <= 168),
  ADD COLUMN IF NOT EXISTS replacement_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS return_eligible_categories JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. Return & Cancellation Requests Table
CREATE TABLE IF NOT EXISTS public.return_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number TEXT NOT NULL UNIQUE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('return', 'replacement', 'cancellation')),
  status TEXT NOT NULL DEFAULT 'requested' CHECK (
    status IN ('requested', 'approved', 'rejected', 'pickup_scheduled', 'picked_up', 'received', 'completed', 'cancelled')
  ),
  reason TEXT NOT NULL,
  customer_notes TEXT,
  images JSONB NOT NULL DEFAULT '[]'::jsonb,
  admin_notes TEXT,
  rejection_reason TEXT,
  inspection_notes TEXT,
  pickup_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  replacement_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  resolution_type TEXT CHECK (resolution_type IN ('refund', 'replacement', 'store_credit', 'cancellation')),
  requested_refund_amount NUMERIC(12,2) DEFAULT 0 CHECK (requested_refund_amount >= 0),
  approved_refund_amount NUMERIC(12,2) DEFAULT 0 CHECK (approved_refund_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_return_requests_order ON public.return_requests(order_id);
CREATE INDEX IF NOT EXISTS idx_return_requests_user ON public.return_requests(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_return_requests_status ON public.return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_return_requests_type ON public.return_requests(type, created_at DESC);

-- Prevent duplicate open return/replacement/cancellation requests for the same order and type
CREATE UNIQUE INDEX IF NOT EXISTS idx_return_requests_active_order_type
  ON public.return_requests(order_id, type)
  WHERE status NOT IN ('rejected', 'cancelled', 'completed');

-- Auto-update updated_at for return_requests
DROP TRIGGER IF EXISTS trg_return_requests_updated_at ON public.return_requests;
CREATE TRIGGER trg_return_requests_updated_at
  BEFORE UPDATE ON public.return_requests
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3. Return Items Table (Individual products included in a return/replacement request)
CREATE TABLE IF NOT EXISTS public.return_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_request_id UUID NOT NULL REFERENCES public.return_requests(id) ON DELETE CASCADE,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  variant_id UUID REFERENCES public.product_variants(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  refund_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  reason TEXT,
  condition TEXT DEFAULT 'unopened',
  restocked BOOLEAN NOT NULL DEFAULT FALSE,
  restocked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_return_items_request ON public.return_items(return_request_id);
CREATE INDEX IF NOT EXISTS idx_return_items_order_item ON public.return_items(order_item_id);

-- 4. Refund Records Table (Tracks both Razorpay API refunds & COD manual refunds)
CREATE TABLE IF NOT EXISTS public.refund_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_number TEXT NOT NULL UNIQUE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  return_request_id UUID REFERENCES public.return_requests(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  gateway TEXT NOT NULL CHECK (gateway IN ('razorpay', 'cod_manual', 'store_credit')),
  provider_refund_id TEXT,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  failure_reason TEXT,
  notes TEXT,
  processed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  processed_at TIMESTAMPTZ,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refund_records_order ON public.refund_records(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_records_user ON public.refund_records(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_records_payment ON public.refund_records(payment_id);
CREATE INDEX IF NOT EXISTS idx_refund_records_request ON public.refund_records(return_request_id);
CREATE INDEX IF NOT EXISTS idx_refund_records_status ON public.refund_records(status);

-- Auto-update updated_at for refund_records
DROP TRIGGER IF EXISTS trg_refund_records_updated_at ON public.refund_records;
CREATE TRIGGER trg_refund_records_updated_at
  BEFORE UPDATE ON public.refund_records
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 5. Row Level Security (RLS)
ALTER TABLE public.return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_records ENABLE ROW LEVEL SECURITY;

-- Customers can view their own return requests
DROP POLICY IF EXISTS "Customers view own return requests" ON public.return_requests;
CREATE POLICY "Customers view own return requests" ON public.return_requests
  FOR SELECT USING (auth.uid() = user_id);

-- Customers can create return requests for their own orders
DROP POLICY IF EXISTS "Customers insert own return requests" ON public.return_requests;
CREATE POLICY "Customers insert own return requests" ON public.return_requests
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- Customers can cancel their own return request if it is still in 'requested' status
DROP POLICY IF EXISTS "Customers cancel own pending return requests" ON public.return_requests;
CREATE POLICY "Customers cancel own pending return requests" ON public.return_requests
  FOR UPDATE USING (auth.uid() = user_id AND status = 'requested')
  WITH CHECK (auth.uid() = user_id AND status = 'cancelled');

-- Admins have full access to return requests
DROP POLICY IF EXISTS "Admins manage return requests" ON public.return_requests;
CREATE POLICY "Admins manage return requests" ON public.return_requests
  FOR ALL USING (public.is_admin());

-- Customers can view their own return items
DROP POLICY IF EXISTS "Customers view own return items" ON public.return_items;
CREATE POLICY "Customers view own return items" ON public.return_items
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.return_requests rr
      WHERE rr.id = return_request_id AND rr.user_id = auth.uid()
    )
  );

-- Customers can insert return items for their own return requests
DROP POLICY IF EXISTS "Customers insert own return items" ON public.return_items;
CREATE POLICY "Customers insert own return items" ON public.return_items
  FOR INSERT WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.return_requests rr
      WHERE rr.id = return_request_id AND rr.user_id = auth.uid()
    )
  );

-- Admins have full access to return items
DROP POLICY IF EXISTS "Admins manage return items" ON public.return_items;
CREATE POLICY "Admins manage return items" ON public.return_items
  FOR ALL USING (public.is_admin());

-- Customers can view their own refund records
DROP POLICY IF EXISTS "Customers view own refund records" ON public.refund_records;
CREATE POLICY "Customers view own refund records" ON public.refund_records
  FOR SELECT USING (auth.uid() = user_id);

-- Admins have full access to refund records
DROP POLICY IF EXISTS "Admins manage refund records" ON public.refund_records;
CREATE POLICY "Admins manage refund records" ON public.refund_records
  FOR ALL USING (public.is_admin());
