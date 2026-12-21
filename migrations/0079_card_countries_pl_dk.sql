-- Sell Poland and Denmark cards alongside Mexico. Supplier stays virtual66.
--
-- SQLite cannot alter a CHECK, and D1 rejects PRAGMA writable_schema, so the
-- column is swapped instead of the table: rename it aside, add the widened
-- column, copy the values, drop the old one. D1 enforces foreign keys, and
-- 20+ tables reference orders, so rebuilding the table is not an option.
--
-- This mirrors migration 0063, which widened the same constraints the same way.
--
-- Triggers that compare orders.demo_country with sms_cards.country are dropped
-- before the swap and recreated after, because SQLite would otherwise rewrite
-- their references to the renamed column.

PRAGMA foreign_keys = OFF;

-- Drop triggers that read the two country columns.
DROP TRIGGER IF EXISTS live_card_lock;
DROP TRIGGER IF EXISTS local_test_reserve;
DROP TRIGGER IF EXISTS sms_card_lock;
DROP TRIGGER IF EXISTS sms_trial_check;
DROP TRIGGER IF EXISTS sms_trial_mx;

-- orders.demo_country
ALTER TABLE orders RENAME COLUMN demo_country TO old_demo_country;
ALTER TABLE orders ADD COLUMN demo_country TEXT CHECK(demo_country IN ('GB','MX','US','DE','FR','AU','ES','BR','IN','PL','DK'));
UPDATE orders SET demo_country = old_demo_country WHERE old_demo_country IS NOT NULL;
ALTER TABLE orders DROP COLUMN old_demo_country;

-- sms_cards.country
ALTER TABLE sms_cards RENAME COLUMN country TO old_country;
ALTER TABLE sms_cards ADD COLUMN country TEXT NOT NULL DEFAULT 'MX' CHECK(country IN ('GB','MX','US','DE','FR','AU','ES','BR','IN','PL','DK'));
UPDATE sms_cards SET country = old_country;
ALTER TABLE sms_cards DROP COLUMN old_country;

-- Recreate the dropped triggers from their original definitions.
CREATE TRIGGER live_card_lock AFTER INSERT ON orders WHEN NEW.card_phase IS NOT NULL BEGIN
 SELECT CASE WHEN NEW.mode!='live' OR NEW.plan!='codex-sms-once' OR NEW.payment_status!='unpaid'
 OR NEW.status!='session' OR NEW.card_phase!='ready' OR NEW.partner_id IS NOT NULL THEN RAISE(ABORT,'invalid_card_order') END;
 UPDATE sms_cards SET status='locked',order_id=NEW.id WHERE id=NEW.sms_card_id AND status='available'
 AND country=NEW.demo_country AND state='enabled' AND (expires_at IS NULL OR expires_at>NEW.created_at);
 SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'sms_card_unavailable') END;
 INSERT INTO order_events(id,order_id,actor,action,to_status,note,order_version,created_at)
 VALUES(NEW.last_event_id,NEW.id,'customer','card-lock','session','卡密验证通过',0,NEW.created_at);
END;
CREATE TRIGGER local_test_reserve AFTER UPDATE OF phase ON local_single_test
WHEN NEW.phase='buying' BEGIN
 UPDATE orders SET demo_claim_until=NULL,version=version+1,updated_at=NEW.updated
 WHERE id=NEW.order_id AND sms_card_id=NEW.card_id AND mode='demo' AND payment_status='simulated'
 AND status='session' AND demo_country='MX' AND plan='codex-sms-once' AND partner_id IS NULL
 AND refund_hold=0 AND redemption_blocked=0 AND refunded_cents<price_cents
 AND demo_claim_until>NEW.updated AND sms_phone IS NULL
 AND EXISTS(SELECT 1 FROM sms_cards WHERE id=NEW.card_id AND state='enabled' AND status='locked' AND order_id=NEW.order_id AND expires_at>NEW.updated)
 AND (SELECT stopped FROM risk_switch WHERE id=1)=0
 AND (SELECT paused FROM risk_suppliers WHERE id='fivesim')=0;
 SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'trial_unavailable') END;
END;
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
CREATE TRIGGER sms_trial_check BEFORE INSERT ON sms_trial_attempt
WHEN NOT EXISTS(
 SELECT 1 FROM sms_cards c JOIN orders o ON o.id=c.order_id AND o.sms_card_id=c.id
 WHERE c.id=NEW.card_id AND c.status='locked' AND c.state='enabled' AND c.country='MX'
 AND c.expires_at>NEW.created_at AND o.id=NEW.order_id AND o.version=NEW.version
 AND o.demo_country='MX' AND o.mode='demo' AND o.status='session' AND o.payment_status='simulated'
 AND o.plan='codex-sms-once' AND o.partner_id IS NULL AND o.refund_hold=0 AND o.redemption_blocked=0
 AND o.refunded_cents<o.price_cents AND COALESCE(o.demo_until,o.demo_claim_until)>NEW.created_at
 AND (SELECT stopped FROM risk_switch WHERE id=1)=0
 AND (SELECT paused FROM risk_suppliers WHERE id='fivesim')=0)
BEGIN SELECT RAISE(ABORT,'invalid_trial_attempt'); END;
CREATE TRIGGER sms_trial_mx BEFORE INSERT ON sms_trial_card
WHEN NOT EXISTS(SELECT 1 FROM sms_cards c WHERE c.id=NEW.card_id AND c.country='MX'
  AND c.created_at=NEW.created_at AND c.status='available' AND c.state='enabled')
BEGIN SELECT RAISE(ABORT,'invalid_trial_card'); END;

PRAGMA foreign_keys = ON;
