-- VexoKart Phase 5 Payments & Order Management Migration 006
-- Incremental additions for payment idempotency, failure tracking, and manual refund status tracking

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'none'
    CHECK (refund_status IN ('none', 'refund_requested', 'refund_processing', 'refunded', 'partially_refunded')),
  ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(12,2) CHECK (refund_amount IS NULL OR refund_amount >= 0),
  ADD COLUMN IF NOT EXISTS refund_reference TEXT,
  ADD COLUMN IF NOT EXISTS refund_notes TEXT;

-- Prevent duplicate payment attempts for the same user + idempotency key
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_user_idempotency
  ON public.payments(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_payment_filter
  ON public.orders(payment_method, payment_status, created_at DESC);
