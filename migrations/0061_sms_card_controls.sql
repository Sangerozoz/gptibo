ALTER TABLE orders ADD COLUMN sms_card_state TEXT CHECK(sms_card_state IN ('enabled','disabled','banned'));

-- State changes and delivery compete in the same transaction as the order.
CREATE TRIGGER sms_card_pause_guard BEFORE UPDATE OF status,sms_phone ON orders
WHEN OLD.sms_card_state='disabled' AND (NEW.status='success' OR
 (NEW.sms_phone IS NOT NULL AND NEW.sms_phone IS NOT OLD.sms_phone))
BEGIN
 SELECT RAISE(ABORT,'sms_card_unavailable');
END;

CREATE TRIGGER sms_card_control AFTER UPDATE OF state ON sms_cards
WHEN OLD.status='locked' AND NEW.state!=OLD.state
BEGIN
 UPDATE orders SET sms_card_state=NEW.state WHERE id=OLD.order_id AND status='session';
 INSERT INTO sms_demo_ledger(id,order_id,kind,amount,ts)
 SELECT lower(hex(randomblob(16))),o.id,'return',
   (SELECT amount FROM sms_demo_ledger WHERE order_id=o.id AND kind='issue' ORDER BY rowid DESC LIMIT 1),
   CAST(unixepoch('subsec')*1000 AS INTEGER)
 FROM orders o WHERE o.id=OLD.order_id AND o.status='session' AND o.sms_phone IS NOT NULL AND NEW.state='banned';

 UPDATE orders SET status='failed',sms_phone=NULL,demo_phone_until=NULL,demo_reserved_cost=NULL,
   demo_claim_until=NULL,version=version+1,last_event_id=lower(hex(randomblob(16))),
   updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE id=OLD.order_id AND status='session' AND NEW.state='banned';

 INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
 SELECT last_event_id,id,'admin','sms-card-ban','session','failed','卡密已永久封禁，终止接码',version,updated_at
 FROM orders WHERE id=OLD.order_id AND sms_card_state='banned' AND NEW.state='banned';
END;

UPDATE orders SET sms_card_state='disabled' WHERE id IN
 (SELECT order_id FROM sms_cards WHERE state='disabled' AND status='locked');
