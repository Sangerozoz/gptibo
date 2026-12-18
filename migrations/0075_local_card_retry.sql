-- Only an explicitly cancelled allocation may be retired on a new card lock.
CREATE TABLE local_cancelled_allocations (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  card_id TEXT NOT NULL REFERENCES sms_cards(id),
  channel_id TEXT NOT NULL REFERENCES api_channels(id),
  supplier_id INTEGER NOT NULL UNIQUE,
  issued_phone TEXT,
  cancelled_at INTEGER NOT NULL
);
CREATE INDEX local_cancelled_card ON local_cancelled_allocations(card_id);
CREATE TRIGGER local_card_retry AFTER UPDATE OF status ON sms_cards
WHEN NEW.status='locked' AND OLD.status='available'
 AND EXISTS(SELECT 1 FROM local_single_test WHERE card_id=NEW.id AND phase='cancelled')
BEGIN
 INSERT INTO local_cancelled_allocations(order_id,card_id,channel_id,supplier_id,issued_phone,cancelled_at)
 SELECT t.order_id,t.card_id,t.channel_id,t.supplier_id,t.issued_phone,t.updated
 FROM local_single_test t JOIN orders o ON o.id=t.order_id
 WHERE t.card_id=NEW.id AND t.phase='cancelled' AND t.supplier_id IS NOT NULL
 AND o.status='cancelled' AND o.sms_card_id=NEW.id AND NEW.order_id<>o.id;
 SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'previous_order_not_cancelled') END;
 UPDATE local_single_test SET phase='ready',supplier_id=NULL,issued_phone=NULL,order_id=NULL,
 updated=(SELECT updated_at FROM orders WHERE id=NEW.order_id) WHERE card_id=NEW.id;
END;
