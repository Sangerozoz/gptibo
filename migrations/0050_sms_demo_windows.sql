-- minutes remains the original order-wide setting. Existing orders keep their deadline.
ALTER TABLE sms_demo_rules ADD COLUMN phone_minutes INTEGER NOT NULL DEFAULT 3 CHECK(phone_minutes BETWEEN 1 AND 60);
UPDATE sms_demo_rules SET phone_minutes=min(minutes,3), version=version+1;
ALTER TABLE orders ADD COLUMN demo_phone_until INTEGER;
ALTER TABLE orders ADD COLUMN demo_phone_minutes INTEGER;
ALTER TABLE orders ADD COLUMN demo_last_phone TEXT;
UPDATE orders SET demo_phone_until=demo_until, demo_last_phone=sms_phone
WHERE mode='demo' AND demo_until IS NOT NULL AND sms_phone IS NOT NULL;
CREATE INDEX sms_demo_phone_expiry ON orders(demo_phone_until) WHERE mode='demo' AND status='session';
