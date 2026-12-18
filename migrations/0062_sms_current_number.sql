-- Pause blocks new allocations, not delivery to the number already assigned.
DROP TRIGGER sms_card_pause_guard;
CREATE TRIGGER sms_card_pause_guard BEFORE UPDATE OF status,sms_phone ON orders
WHEN OLD.sms_card_state='disabled' AND (
  (NEW.sms_phone IS NOT NULL AND NEW.sms_phone IS NOT OLD.sms_phone)
  OR (NEW.status='success' AND (OLD.sms_phone IS NULL OR NEW.sms_phone IS NOT OLD.sms_phone
    OR COALESCE(OLD.demo_phone_until,0)<=NEW.updated_at OR COALESCE(OLD.demo_until,0)<=NEW.updated_at)))
BEGIN
 SELECT RAISE(ABORT,'sms_card_unavailable');
END;
