-- Local only. Stop the current number without revoking the card.
DROP TRIGGER sms_card_result;
CREATE TRIGGER sms_card_result AFTER UPDATE OF status ON orders
WHEN OLD.sms_card_id IS NOT NULL AND NEW.status!=OLD.status
BEGIN
  SELECT CASE WHEN OLD.status!='session' OR NEW.status NOT IN ('success','failed','cancelled')
    OR (NEW.status='cancelled' AND (OLD.sms_phone IS NULL OR NEW.sms_phone IS NOT NULL OR NEW.mode!='demo'))
    OR (NEW.status='success' AND OLD.sms_phone IS NULL)
    OR NOT EXISTS(SELECT 1 FROM sms_cards WHERE id=OLD.sms_card_id AND order_id=NEW.id AND status='locked')
    THEN RAISE(ABORT,'sms_card_unavailable') END;
  UPDATE sms_cards SET status=CASE WHEN NEW.status='success' THEN 'used' ELSE 'available' END,
    order_id=CASE WHEN NEW.status='success' THEN NEW.id ELSE NULL END WHERE id=OLD.sms_card_id;
  UPDATE risk_spend SET hold_until=0 WHERE order_id=NEW.id AND hold_until IS NOT NULL;
  UPDATE risk_quotes SET decision='cancelled' WHERE id=NEW.id AND NEW.status='cancelled' AND decision='paid';
END;
