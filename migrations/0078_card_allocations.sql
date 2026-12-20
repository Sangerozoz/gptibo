-- Retain supplier receipts across replacements without storing phones or codes.
CREATE TABLE card_allocations (
  supplier INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  channel TEXT, cost REAL NOT NULL, issued INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('active','returned','used','review')),
  closed INTEGER
);
CREATE INDEX card_allocations_order ON card_allocations(order_id,issued);
INSERT INTO card_allocations
 SELECT card_supplier,id,card_channel,card_cost,card_attempt,
 CASE card_phase WHEN 'waiting' THEN 'active' WHEN 'returned' THEN 'returned' WHEN 'used' THEN 'used' ELSE 'review' END,
 CASE WHEN card_phase!='waiting' THEN updated_at END
 FROM orders WHERE card_supplier IS NOT NULL;
CREATE TRIGGER record_card_issue AFTER UPDATE OF card_phase ON orders
WHEN OLD.card_phase='buying' AND NEW.card_supplier IS NOT NULL BEGIN
 INSERT INTO card_allocations(supplier,order_id,channel,cost,issued,outcome)
 VALUES(NEW.card_supplier,NEW.id,NEW.card_channel,NEW.card_cost,NEW.card_attempt,
 CASE NEW.card_phase WHEN 'waiting' THEN 'active' ELSE 'review' END);
END;
CREATE TRIGGER record_card_close AFTER UPDATE OF card_phase ON orders
WHEN OLD.card_phase='waiting' AND NEW.card_phase!='waiting' BEGIN
 UPDATE card_allocations SET closed=NEW.updated_at,
 outcome=CASE NEW.card_phase WHEN 'buying' THEN 'returned' ELSE NEW.card_phase END
 WHERE supplier=OLD.card_supplier AND order_id=OLD.id AND outcome='active';
 SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'allocation_changed') END;
END;
CREATE INDEX card_attempt_events ON order_events(created_at) WHERE action='card-buying';
