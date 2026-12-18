-- A confirmed allocation consumes the one-shot authorization even when returned.
ALTER TABLE local_single_test ADD COLUMN issued_phone TEXT;
CREATE TRIGGER single_test_spent AFTER UPDATE OF status ON sms_cards
WHEN OLD.status='locked' AND NEW.status='available' AND EXISTS(
 SELECT 1 FROM local_single_test t WHERE t.card_id=NEW.id AND t.order_id=OLD.order_id
 AND t.supplier_id IS NOT NULL AND t.phase IN ('cancelled','ended'))
BEGIN
 UPDATE sms_cards SET status='used',order_id=OLD.order_id WHERE id=NEW.id;
END;

UPDATE sms_cards SET status='used',order_id=(SELECT order_id FROM local_single_test WHERE card_id=sms_cards.id)
WHERE status='available' AND order_id IS NULL AND EXISTS (
 SELECT 1 FROM local_single_test t JOIN orders o ON o.id=t.order_id
 WHERE t.card_id=sms_cards.id AND o.sms_card_id=t.card_id AND t.supplier_id IS NOT NULL
 AND t.phase IN ('cancelled','ended') AND o.status IN ('cancelled','failed'));
