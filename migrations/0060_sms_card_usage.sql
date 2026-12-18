-- Only local, fictional demo numbers. Existing orders retain at most their last phone.
CREATE INDEX sms_card_orders ON orders(sms_card_id,created_at) WHERE sms_card_id IS NOT NULL;
CREATE TABLE sms_card_phones (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  phone TEXT NOT NULL,
  issued_at INTEGER,
  demo_code TEXT,
  PRIMARY KEY(order_id,seq)
);
INSERT INTO sms_card_phones(order_id,seq,phone,demo_code)
 SELECT id,version,COALESCE(sms_phone,demo_last_phone),CASE WHEN status='success' THEN '123456' END
 FROM orders WHERE sms_card_id IS NOT NULL AND mode='demo' AND COALESCE(sms_phone,demo_last_phone) IS NOT NULL;

CREATE TRIGGER sms_card_phone_issued AFTER UPDATE OF sms_phone ON orders
WHEN NEW.sms_card_id IS NOT NULL AND NEW.mode='demo' AND NEW.sms_phone IS NOT NULL
  AND OLD.sms_phone IS NOT NEW.sms_phone
BEGIN
 INSERT INTO sms_card_phones(order_id,seq,phone,issued_at)
 VALUES(NEW.id,NEW.version,NEW.sms_phone,NEW.updated_at);
END;

-- The simulator always returns the fixture displayed on the local checkout.
CREATE TRIGGER sms_card_demo_received AFTER UPDATE OF status ON orders
WHEN NEW.sms_card_id IS NOT NULL AND NEW.mode='demo' AND NEW.status='success' AND OLD.status='session'
BEGIN
 UPDATE sms_card_phones SET demo_code='123456'
 WHERE order_id=NEW.id AND seq=(SELECT MAX(seq) FROM sms_card_phones WHERE order_id=NEW.id);
END;
