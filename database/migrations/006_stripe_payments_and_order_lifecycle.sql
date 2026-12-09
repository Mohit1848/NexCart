-- =============================================================================
-- Migration: 006_stripe_payments_and_order_lifecycle.sql
-- Description: Forward-only schema for Stripe payment processing, webhook idempotency,
--              and safe inventory reservation & release lifecycle
-- =============================================================================

-- 1. ORDERS TABLE PAYMENT & EXPIRATION ENHANCEMENTS

-- Add payment_status column with explicit lifecycle state check
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS payment_status VARCHAR(30) NOT NULL DEFAULT 'unpaid' 
CHECK (payment_status IN ('unpaid', 'pending', 'paid', 'failed', 'refunded', 'cancelled', 'expired'));

-- Add Stripe identifiers for session and payment intent linkage
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS stripe_session_id VARCHAR(255);

ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS stripe_payment_intent_id VARCHAR(255);

-- Bounded expiration timestamp for pending orders (e.g. 30 minutes from creation)
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Guard flag ensuring inventory is never restored more than once
ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS stock_released BOOLEAN NOT NULL DEFAULT FALSE;

-- Performance and lookup indexes
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_stripe_session_id ON orders(stripe_session_id);
CREATE INDEX IF NOT EXISTS idx_orders_expires_at ON orders(expires_at) WHERE expires_at IS NOT NULL;

-- Historical alignment for existing orders
UPDATE orders 
SET payment_status = 'paid' 
WHERE status IN ('processing', 'shipped', 'delivered') AND payment_status = 'unpaid';

UPDATE orders 
SET payment_status = 'cancelled' 
WHERE status = 'cancelled' AND payment_status = 'unpaid';

-- 2. PAYMENTS TABLE ENHANCEMENTS

-- Ensure currency has sufficient length for standard codes
ALTER TABLE payments 
ALTER COLUMN currency TYPE VARCHAR(10);

-- Add provider session id column if separate from reference
ALTER TABLE payments 
ADD COLUMN IF NOT EXISTS provider_session_id VARCHAR(255);

-- Add stripe event tracking column
ALTER TABLE payments 
ADD COLUMN IF NOT EXISTS stripe_event_id VARCHAR(255);

-- Enforce uniqueness on provider_reference for idempotent payment matching
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_reference 
ON payments(provider_reference) 
WHERE provider_reference IS NOT NULL;

-- 3. PROCESSED WEBHOOK EVENTS TABLE FOR STRICT IDEMPOTENCY
-- Guarantees that duplicate Stripe webhook deliveries are recognized and discarded safely
CREATE TABLE IF NOT EXISTS processed_webhook_events (
  id SERIAL PRIMARY KEY,
  event_id VARCHAR(255) NOT NULL UNIQUE,
  event_type VARCHAR(100) NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_processed_webhook_events_id 
ON processed_webhook_events(event_id);

