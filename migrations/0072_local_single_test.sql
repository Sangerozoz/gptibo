-- The single authorization cannot be reused even if its card is returned.
CREATE TABLE local_single_test(
 slot INTEGER PRIMARY KEY CHECK(slot=1),
 card_id TEXT UNIQUE NOT NULL REFERENCES sms_cards(id),
 channel_id TEXT NOT NULL REFERENCES api_channels(id),
 order_id TEXT UNIQUE REFERENCES orders(id),
 supplier_id INTEGER UNIQUE,
 phase TEXT NOT NULL DEFAULT 'ready' CHECK(phase IN ('ready','buying','unknown','active','closing','verify','cancelled','ended')),
 updated INTEGER NOT NULL
);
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
CREATE TRIGGER local_test_protect BEFORE UPDATE OF status ON orders
WHEN NEW.status!=OLD.status AND EXISTS(SELECT 1 FROM local_single_test WHERE order_id=OLD.id AND phase NOT IN ('cancelled','ended'))
BEGIN SELECT RAISE(ABORT,'trial_still_open'); END;
CREATE TRIGGER local_test_close AFTER UPDATE OF phase ON local_single_test
WHEN NEW.phase IN ('cancelled','ended') AND OLD.phase NOT IN ('cancelled','ended') BEGIN
 UPDATE orders SET status=CASE NEW.phase WHEN 'cancelled' THEN 'cancelled' ELSE 'failed' END,
 demo_reserved_cost=NULL,version=version+1,updated_at=NEW.updated,last_event_id=lower(hex(randomblob(16)))
 WHERE id=NEW.order_id AND sms_card_id=NEW.card_id AND status='session';
 SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'trial_order_changed') END;
 INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
 SELECT last_event_id,id,'system','supplier-close','session',status,'5SIM 单笔测试已结束',version,NEW.updated FROM orders WHERE id=NEW.order_id;
END;
DROP TRIGGER sms_card_result;
CREATE TRIGGER sms_card_result AFTER UPDATE OF status ON orders
WHEN OLD.sms_card_id IS NOT NULL AND NEW.status!=OLD.status
BEGIN
  SELECT CASE WHEN OLD.status!='session' OR NEW.status NOT IN ('success','failed','cancelled')
    OR (NEW.status='cancelled' AND ((OLD.sms_phone IS NULL AND NOT EXISTS(SELECT 1 FROM local_single_test WHERE order_id=OLD.id AND card_id=OLD.sms_card_id AND phase='cancelled')) OR NEW.sms_phone IS NOT NULL OR NEW.mode!='demo'))
    OR (NEW.status='success' AND OLD.sms_phone IS NULL)
    OR NOT EXISTS(SELECT 1 FROM sms_cards WHERE id=OLD.sms_card_id AND order_id=NEW.id AND status='locked')
    THEN RAISE(ABORT,'sms_card_unavailable') END;
  UPDATE sms_cards SET status=CASE WHEN NEW.status='success' THEN 'used' ELSE 'available' END,
    order_id=CASE WHEN NEW.status='success' THEN NEW.id ELSE NULL END WHERE id=OLD.sms_card_id;
  UPDATE risk_spend SET hold_until=0 WHERE order_id=NEW.id AND hold_until IS NOT NULL;
  UPDATE risk_quotes SET decision='cancelled' WHERE id=NEW.id AND NEW.status='cancelled' AND decision='paid';
END;
