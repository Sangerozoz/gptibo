-- Local demo only. Preserve the shop's current price and leave prior orders unlabelled.
ALTER TABLE sms_demo_rules ADD COLUMN gb_cents INTEGER NOT NULL DEFAULT 1000 CHECK(gb_cents BETWEEN 1 AND 10000000);
ALTER TABLE sms_demo_rules ADD COLUMN mx_cents INTEGER NOT NULL DEFAULT 1000 CHECK(mx_cents BETWEEN 1 AND 10000000);
UPDATE sms_demo_rules SET
  gb_cents=(SELECT price_cents FROM catalog_plans WHERE id='codex-sms-once'),
  mx_cents=(SELECT price_cents FROM catalog_plans WHERE id='codex-sms-once'),
  version=version+1;
ALTER TABLE orders ADD COLUMN demo_country TEXT CHECK(demo_country IN ('GB','MX'));
