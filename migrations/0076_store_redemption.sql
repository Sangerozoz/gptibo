-- Live card orders never record a payment or simulated purchase.
ALTER TABLE orders ADD COLUMN card_phase TEXT CHECK(card_phase IN ('ready','buying','waiting','review','used','returned'));
ALTER TABLE orders ADD COLUMN card_supplier INTEGER;
ALTER TABLE orders ADD COLUMN card_cost REAL;
ALTER TABLE orders ADD COLUMN card_code TEXT;
ALTER TABLE orders ADD COLUMN card_attempt INTEGER;
ALTER TABLE orders ADD COLUMN card_checked INTEGER;
CREATE UNIQUE INDEX card_supplier_unique ON orders(card_supplier) WHERE card_supplier IS NOT NULL;
CREATE INDEX card_attempts ON orders(card_attempt) WHERE card_attempt IS NOT NULL;
CREATE INDEX card_pending ON orders(card_phase,card_checked) WHERE card_phase IS NOT NULL;
CREATE TRIGGER live_card_lock AFTER INSERT ON orders WHEN NEW.card_phase IS NOT NULL BEGIN
 SELECT CASE WHEN NEW.mode!='live' OR NEW.plan!='codex-sms-once' OR NEW.payment_status!='unpaid'
 OR NEW.status!='session' OR NEW.card_phase!='ready' OR NEW.partner_id IS NOT NULL THEN RAISE(ABORT,'invalid_card_order') END;
 UPDATE sms_cards SET status='locked',order_id=NEW.id WHERE id=NEW.sms_card_id AND status='available'
 AND country=NEW.demo_country AND state='enabled' AND (expires_at IS NULL OR expires_at>NEW.created_at);
 SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'sms_card_unavailable') END;
 INSERT INTO order_events(id,order_id,actor,action,to_status,note,order_version,created_at)
 VALUES(NEW.last_event_id,NEW.id,'customer','card-lock','session','卡密验证通过',0,NEW.created_at);
END;
CREATE TRIGGER live_card_guard BEFORE UPDATE OF status,payment_status ON orders WHEN OLD.card_phase IS NOT NULL BEGIN
 SELECT CASE WHEN NEW.payment_status!='unpaid' OR (NEW.status!=OLD.status AND NOT
 ((NEW.status='success' AND NEW.card_phase='used' AND NEW.card_code IS NOT NULL) OR
 (NEW.status='failed' AND NEW.card_phase='returned'))) THEN RAISE(ABORT,'card_order_protected') END;
END;
CREATE TRIGGER live_card_event AFTER UPDATE OF card_phase ON orders WHEN NEW.card_phase IS NOT OLD.card_phase BEGIN
 INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
 VALUES(NEW.last_event_id,NEW.id,'system','card-'||NEW.card_phase,OLD.status,NEW.status,
 CASE NEW.card_phase WHEN 'used' THEN '收码并核销' WHEN 'returned' THEN '未收码，卡密已退回'
 WHEN 'waiting' THEN '已取号' WHEN 'review' THEN '供应商结果待核查' ELSE '请求取号' END,NEW.version,NEW.updated_at);
END;
