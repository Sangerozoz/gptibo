ALTER TABLE orders ADD COLUMN demo_claim_until INTEGER;
ALTER TABLE orders ADD COLUMN demo_reserved_cost INTEGER;
-- Legacy paid orders without a number still need a bounded path to after-sales.
UPDATE orders SET demo_claim_until=updated_at+300000
 WHERE mode='demo' AND plan='codex-sms-once' AND payment_status='simulated'
 AND status='session' AND sms_phone IS NULL AND demo_until IS NULL;
CREATE INDEX demo_pending_claims ON orders(demo_claim_until) WHERE demo_claim_until IS NOT NULL;
