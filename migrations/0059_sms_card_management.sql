ALTER TABLE sms_cards ADD COLUMN prefix TEXT NOT NULL DEFAULT 'SMS';
ALTER TABLE sms_cards ADD COLUMN ciphertext TEXT;
ALTER TABLE sms_cards ADD COLUMN expires_at INTEGER;
ALTER TABLE sms_cards ADD COLUMN state TEXT NOT NULL DEFAULT 'enabled'
  CHECK(state IN ('enabled','disabled','banned'));
CREATE TRIGGER sms_card_eligibility BEFORE UPDATE OF status ON sms_cards
WHEN NEW.status='locked' AND (OLD.state!='enabled' OR
  OLD.expires_at <= (SELECT updated_at FROM orders WHERE id=NEW.order_id))
BEGIN
  SELECT RAISE(ABORT,'sms_card_unavailable');
END;
CREATE TRIGGER sms_card_ban_final BEFORE UPDATE OF state ON sms_cards
WHEN OLD.state='banned' AND NEW.state!='banned'
BEGIN
  SELECT RAISE(ABORT,'sms_card_banned');
END;
