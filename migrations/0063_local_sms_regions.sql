-- Local card simulation only. Preserve existing assignments, ciphertext and history.
DROP TRIGGER sms_card_lock;
ALTER TABLE orders RENAME COLUMN demo_country TO old_demo_country;
ALTER TABLE orders ADD COLUMN demo_country TEXT CHECK(demo_country IN ('GB','MX','US','DE','FR','AU','ES','BR','IN'));
UPDATE orders SET demo_country=old_demo_country WHERE old_demo_country IS NOT NULL;
ALTER TABLE orders DROP COLUMN old_demo_country;
ALTER TABLE sms_cards RENAME COLUMN country TO old_country;
ALTER TABLE sms_cards ADD COLUMN country TEXT NOT NULL DEFAULT 'MX' CHECK(country IN ('GB','MX','US','DE','FR','AU','ES','BR','IN'));
UPDATE sms_cards SET country=old_country;
ALTER TABLE sms_cards DROP COLUMN old_country;
CREATE TRIGGER sms_card_lock AFTER UPDATE OF sms_card_id ON orders
WHEN NEW.sms_card_id IS NOT NULL
BEGIN
  SELECT CASE WHEN OLD.sms_card_id IS NOT NULL OR OLD.payment_status!='unpaid'
    OR NEW.payment_status!='simulated' OR NEW.plan!='codex-sms-once'
    OR NEW.mode!='demo' OR NEW.status!='session' OR NEW.partner_id IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM sms_cards WHERE id=NEW.sms_card_id
      AND country=NEW.demo_country AND status='available')
    THEN RAISE(ABORT,'sms_card_unavailable') END;
  UPDATE sms_cards SET status='locked',order_id=NEW.id WHERE id=NEW.sms_card_id;
END;
-- Initialize independent local caps conservatively. Preserve existing GB/MX policy.
UPDATE risk_suppliers SET prices=json_insert(prices, '$.US', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB')), '$.DE', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB')), '$.FR', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB')), '$.AU', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB')), '$.ES', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB')), '$.BR', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB')), '$.IN', MIN(json_extract(prices,'$.MX'),json_extract(prices,'$.GB'))) WHERE id='fivesim';
