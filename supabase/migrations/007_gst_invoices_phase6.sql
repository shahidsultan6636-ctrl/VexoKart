-- VexoKart Phase 6 Automatic GST Invoice System Migration 007
-- Extends store_settings with legal GST seller details and creates immutable gst_invoices + FY counters

-- 1. Extend store_settings for GST Registration & Invoice Numbering Settings
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS legal_business_name TEXT,
  ADD COLUMN IF NOT EXISTS registered_address JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS seller_state TEXT,
  ADD COLUMN IF NOT EXISTS seller_state_code TEXT,
  ADD COLUMN IF NOT EXISTS invoice_fy_separator TEXT NOT NULL DEFAULT '/';

-- 2. Atomic Financial-Year-Wise Sequential Invoice Counter
CREATE TABLE IF NOT EXISTS public.gst_invoice_counters (
  financial_year TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.allocate_gst_invoice_sequence(p_fy TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq INTEGER;
BEGIN
  INSERT INTO public.gst_invoice_counters (financial_year, last_seq, updated_at)
  VALUES (p_fy, 1, NOW())
  ON CONFLICT (financial_year)
  DO UPDATE SET
    last_seq = public.gst_invoice_counters.last_seq + 1,
    updated_at = NOW()
  RETURNING last_seq INTO v_seq;

  RETURN v_seq;
END;
$$;

-- 3. GST Invoices Table (Immutable Tax Invoices & Credit Notes linked to existing orders)
CREATE TABLE IF NOT EXISTS public.gst_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL UNIQUE,
  financial_year TEXT NOT NULL,
  sequence_number INTEGER NOT NULL CHECK (sequence_number >= 0),
  invoice_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  invoice_type TEXT NOT NULL DEFAULT 'tax_invoice' CHECK (invoice_type IN ('tax_invoice', 'credit_note')),
  invoice_status TEXT NOT NULL DEFAULT 'issued' CHECK (
    invoice_status IN ('issued', 'pending_gst_config', 'cancelled', 'credit_note_issued')
  ),
  supply_type TEXT NOT NULL CHECK (supply_type IN ('intra_state', 'inter_state')),
  place_of_supply TEXT NOT NULL,
  place_of_supply_code TEXT NOT NULL,
  seller_snapshot JSONB NOT NULL,
  buyer_snapshot JSONB NOT NULL,
  line_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  taxable_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (taxable_subtotal >= 0),
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  shipping_taxable NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (shipping_taxable >= 0),
  shipping_gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (shipping_gst_rate >= 0),
  shipping_cgst NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (shipping_cgst >= 0),
  shipping_sgst NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (shipping_sgst >= 0),
  shipping_igst NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (shipping_igst >= 0),
  cgst_total NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cgst_total >= 0),
  sgst_total NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (sgst_total >= 0),
  igst_total NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (igst_total >= 0),
  total_tax NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_tax >= 0),
  round_off NUMERIC(8,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (grand_total >= 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cod', 'razorpay')),
  payment_status_at_issue TEXT NOT NULL,
  transaction_id TEXT,
  trigger_event TEXT NOT NULL DEFAULT 'admin_manual',
  credit_note_number TEXT,
  credit_note_date TIMESTAMPTZ,
  cancellation_reason TEXT,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Strict Duplicate Prevention: Only 1 Tax Invoice per Order
CREATE UNIQUE INDEX IF NOT EXISTS idx_gst_invoices_order_tax
  ON public.gst_invoices(order_id)
  WHERE invoice_type = 'tax_invoice';

-- Strict Sequential Uniqueness per Financial Year for Issued Invoices
CREATE UNIQUE INDEX IF NOT EXISTS idx_gst_invoices_fy_seq
  ON public.gst_invoices(financial_year, sequence_number)
  WHERE invoice_status <> 'pending_gst_config' AND sequence_number > 0;

CREATE INDEX IF NOT EXISTS idx_gst_invoices_user_date ON public.gst_invoices(user_id, invoice_date DESC);
CREATE INDEX IF NOT EXISTS idx_gst_invoices_status ON public.gst_invoices(invoice_status, created_at DESC);

-- Auto-update updated_at
DROP TRIGGER IF EXISTS trg_gst_invoices_updated_at ON public.gst_invoices;
CREATE TRIGGER trg_gst_invoices_updated_at
  BEFORE UPDATE ON public.gst_invoices
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Legal Compliance: Never allow deletion of GST invoice records (use cancellation / credit note instead)
CREATE OR REPLACE FUNCTION public.prevent_gst_invoice_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Issued GST invoices cannot be deleted. Issue a credit note or mark cancelled instead.';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_gst_invoice_delete ON public.gst_invoices;
CREATE TRIGGER trg_prevent_gst_invoice_delete
  BEFORE DELETE ON public.gst_invoices
  FOR EACH ROW EXECUTE FUNCTION public.prevent_gst_invoice_delete();

-- 4. Row Level Security (RLS)
ALTER TABLE public.gst_invoice_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gst_invoices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage gst invoice counters" ON public.gst_invoice_counters;
CREATE POLICY "Admins manage gst invoice counters" ON public.gst_invoice_counters
  FOR ALL USING (public.is_admin());

DROP POLICY IF EXISTS "Customers view own eligible GST invoices" ON public.gst_invoices;
CREATE POLICY "Customers view own eligible GST invoices" ON public.gst_invoices
  FOR SELECT USING (
    auth.uid() = user_id
    AND invoice_status IN ('issued', 'cancelled', 'credit_note_issued')
    AND (
      payment_method = 'razorpay'
      OR EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = order_id AND o.status = 'delivered'
      )
    )
  );

DROP POLICY IF EXISTS "Admins select gst invoices" ON public.gst_invoices;
CREATE POLICY "Admins select gst invoices" ON public.gst_invoices
  FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "Admins insert gst invoices" ON public.gst_invoices;
CREATE POLICY "Admins insert gst invoices" ON public.gst_invoices
  FOR INSERT WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admins update gst invoices" ON public.gst_invoices;
CREATE POLICY "Admins update gst invoices" ON public.gst_invoices
  FOR UPDATE USING (public.is_admin()) WITH CHECK (public.is_admin());
