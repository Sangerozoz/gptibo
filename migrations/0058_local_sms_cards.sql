CREATE TABLE sms_cards (
  id TEXT PRIMARY KEY NOT NULL,
  digest TEXT UNIQUE NOT NULL,
  suffix TEXT NOT NULL,
  country TEXT NOT NULL CHECK(country IN ('GB','MX')),
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','locked','used')),
  order_id TEXT UNIQUE REFERENCES orders(id),
  CHECK ((status='available')=(order_id IS NULL))
);
ALTER TABLE orders ADD COLUMN sms_card_id TEXT REFERENCES sms_cards(id);
CREATE INDEX sms_cards_recent ON sms_cards(created_at DESC);

-- Same transaction as payment, risk limits and first-number reservation.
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

CREATE TRIGGER sms_card_result AFTER UPDATE OF status ON orders
WHEN OLD.sms_card_id IS NOT NULL AND NEW.status!=OLD.status
BEGIN
  SELECT CASE WHEN OLD.status!='session' OR NEW.status NOT IN ('success','failed')
    OR (NEW.status='success' AND OLD.sms_phone IS NULL)
    OR NOT EXISTS(SELECT 1 FROM sms_cards WHERE id=OLD.sms_card_id AND order_id=NEW.id AND status='locked')
    THEN RAISE(ABORT,'sms_card_unavailable') END;
  UPDATE sms_cards SET status=CASE WHEN NEW.status='success' THEN 'used' ELSE 'available' END,
    order_id=CASE WHEN NEW.status='success' THEN NEW.id ELSE NULL END WHERE id=OLD.sms_card_id;
  UPDATE risk_spend SET hold_until=0 WHERE order_id=NEW.id AND hold_until IS NOT NULL;
END;

CREATE TRIGGER sms_card_no_cash BEFORE INSERT ON refund_cases
WHEN EXISTS(SELECT 1 FROM orders WHERE id=NEW.order_id AND sms_card_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT,'sms_card_no_cash');
END;
