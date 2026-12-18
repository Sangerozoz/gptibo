-- Returning a number does not consume the card. Preserve the supplier receipt.
DROP TRIGGER IF EXISTS single_test_spent;
UPDATE sms_cards SET status='available',order_id=NULL
WHERE status='used' AND EXISTS (
 SELECT 1 FROM local_single_test t JOIN orders o ON o.id=t.order_id
 WHERE t.card_id=sms_cards.id AND t.order_id=sms_cards.order_id AND o.sms_card_id=t.card_id
 AND t.phase IN ('cancelled','ended') AND o.status IN ('cancelled','failed'))
AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.sms_card_id=sms_cards.id AND o.status='success')
AND NOT EXISTS (SELECT 1 FROM orders o JOIN sms_card_phones p ON p.order_id=o.id
 WHERE o.sms_card_id=sms_cards.id AND NULLIF(p.demo_code,'') IS NOT NULL);
