-- VexoKart Phase 11: Smart Order Cancellation System Migration 013
-- Safely extends orders and return_requests, adds cancellation_audit_logs, and configures RLS.
-- Additive & idempotent: preserves all existing orders, shipments, payments, and return requests.

-- 1. Extend public.orders with explicit cancellation & idempotent stock restoration tracking
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS stock_restored BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS stock_restored_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_orders_cancelled_at ON public.orders(cancelled_at DESC) WHERE cancelled_at IS NOT NULL;

-- 2. Extend public.return_requests to support full smart cancellation lifecycle
DO $$
DECLARE
  chk_name TEXT;
BEGIN
  SELECT conname INTO chk_name
  FROM pg_constraint
  WHERE conrelid = 'public.return_requests'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%status%';

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.return_requests DROP CONSTRAINT %I', chk_name);
  END IF;
END $$;

ALTER TABLE public.return_requests
  ADD CONSTRAINT return_requests_status_check CHECK (
    status IN (
      'requested',
      'approved',
      'rejected',
      'pending_verification',
      'failed',
      'pickup_scheduled',
      'picked_up',
      'received',
      'completed',
      'cancelled'
    )
  );

ALTER TABLE public.return_requests
  ADD COLUMN IF NOT EXISTS cancellation_stage TEXT,
  ADD COLUMN IF NOT EXISTS shiprocket_cancel_status TEXT,
  ADD COLUMN IF NOT EXISTS shiprocket_error TEXT,
  ADD COLUMN IF NOT EXISTS verified_shipment_status TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_status TEXT,
  ADD COLUMN IF NOT EXISTS timeline JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_return_requests_idempotency
  ON public.return_requests(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP INDEX IF EXISTS idx_return_requests_active_order_type;
CREATE UNIQUE INDEX IF NOT EXISTS idx_return_requests_active_order_type
  ON public.return_requests(order_id, type)
  WHERE status NOT IN ('rejected', 'cancelled', 'completed');

-- 3. Cancellation Audit & Event Timeline Table
CREATE TABLE IF NOT EXISTS public.cancellation_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  return_request_id UUID REFERENCES public.return_requests(id) ON DELETE SET NULL,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('customer', 'admin', 'system')),
  event_type TEXT NOT NULL,
  previous_order_status TEXT,
  next_order_status TEXT,
  shipment_status TEXT,
  shiprocket_response JSONB,
  stock_restored_qty INTEGER NOT NULL DEFAULT 0,
  refund_id UUID REFERENCES public.refund_records(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cancellation_audit_order
  ON public.cancellation_audit_logs(order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cancellation_audit_request
  ON public.cancellation_audit_logs(return_request_id, created_at DESC);

-- 4. Strict Row Level Security (RLS)
ALTER TABLE public.cancellation_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Customers view own cancellation audit logs" ON public.cancellation_audit_logs;
CREATE POLICY "Customers view own cancellation audit logs" ON public.cancellation_audit_logs
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_id AND o.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins manage cancellation audit logs" ON public.cancellation_audit_logs;
CREATE POLICY "Admins manage cancellation audit logs" ON public.cancellation_audit_logs
  FOR ALL USING (public.is_admin());

-- Allow customers to mark their own notifications read
DROP POLICY IF EXISTS "Customers mark own notifications read" ON public.notifications;
CREATE POLICY "Customers mark own notifications read" ON public.notifications
  FOR UPDATE USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
