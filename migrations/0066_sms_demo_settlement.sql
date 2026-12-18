-- Local simulator. A purchase is identified by the issue event, never by phone text.
CREATE TABLE sms_demo_purchases (
  issue_id TEXT PRIMARY KEY REFERENCES sms_demo_ledger(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_version INTEGER NOT NULL,
  phone TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0),
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','consumed','pending','confirmed','rejected','mismatch')),
  received_at INTEGER,
  close_unknown INTEGER NOT NULL DEFAULT 0,
  -- Scripted supplier responses, never set from a buyer request.
  refund_mode TEXT NOT NULL DEFAULT 'immediate' CHECK(refund_mode IN ('immediate','deferred','rejected')),
  UNIQUE(order_id,order_version)
);
CREATE UNIQUE INDEX sms_demo_active_purchase ON sms_demo_purchases(order_id) WHERE state='active';
CREATE INDEX sms_demo_unsettled ON sms_demo_purchases(state,order_id);
-- Keep historical accounting intact; adopt only the current open allocation.
INSERT INTO sms_demo_purchases(issue_id,order_id,order_version,phone,amount)
SELECT l.id,o.id,o.version,o.sms_phone,l.amount FROM orders o JOIN sms_demo_ledger l
 ON l.rowid=(SELECT max(rowid) FROM sms_demo_ledger WHERE order_id=o.id AND kind='issue')
WHERE o.mode='demo' AND o.plan='codex-sms-once' AND o.status='session' AND o.sms_phone IS NOT NULL;

CREATE TRIGGER sms_demo_purchase AFTER INSERT ON sms_demo_ledger
WHEN NEW.kind='issue' AND NEW.order_id IS NOT NULL
BEGIN
 INSERT INTO sms_demo_purchases(issue_id,order_id,order_version,phone,amount)
 SELECT NEW.id,id,version,sms_phone,NEW.amount FROM orders WHERE id=NEW.order_id AND mode='demo' AND plan='codex-sms-once';
END;

CREATE TABLE sms_demo_refund_receipts (
  receipt_id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES sms_demo_purchases(issue_id),
  amount INTEGER NOT NULL CHECK(amount>=0),
  result TEXT NOT NULL CHECK(result IN ('confirmed','rejected')),
  ts INTEGER NOT NULL
);
CREATE TRIGGER sms_demo_reconcile AFTER INSERT ON sms_demo_refund_receipts
BEGIN
 INSERT INTO sms_demo_ledger(id,order_id,kind,amount,ts)
 SELECT 'refund:'||issue_id,order_id,'return',amount,NEW.ts FROM sms_demo_purchases
 WHERE issue_id=NEW.issue_id AND state IN ('pending','mismatch','rejected')
   AND NEW.result='confirmed' AND amount=NEW.amount;
 UPDATE sms_demo_purchases SET state=CASE WHEN NEW.result='rejected' THEN 'rejected'
    WHEN NEW.amount=amount THEN 'confirmed' ELSE 'mismatch' END
 WHERE issue_id=NEW.issue_id AND state IN ('pending','mismatch','rejected');
END;

-- The supplier's cancellation acknowledgement and its refund are separate events.
CREATE TRIGGER sms_demo_close_purchase AFTER UPDATE OF status,sms_phone ON orders
WHEN OLD.mode='demo' AND OLD.plan='codex-sms-once' AND OLD.status='session' AND OLD.sms_phone IS NOT NULL
 AND (NEW.sms_phone IS NOT OLD.sms_phone OR NEW.status IN ('success','failed','cancelled'))
BEGIN
 UPDATE sms_demo_purchases SET state=CASE WHEN NEW.status='success' THEN 'consumed' ELSE 'pending' END
 WHERE order_id=OLD.id AND state='active' AND phone=OLD.sms_phone;
 INSERT INTO sms_demo_refund_receipts(receipt_id,issue_id,amount,result,ts)
 SELECT 'auto:'||issue_id,issue_id,amount,CASE refund_mode WHEN 'immediate' THEN 'confirmed' ELSE 'rejected' END,NEW.updated_at
 FROM sms_demo_purchases WHERE order_id=OLD.id AND state='pending' AND refund_mode!='deferred' AND close_unknown=0 AND received_at IS NULL;
END;

-- Admin bans use the same refund path.
DROP TRIGGER sms_card_control;
CREATE TRIGGER sms_card_control AFTER UPDATE OF state ON sms_cards
WHEN OLD.status='locked' AND NEW.state!=OLD.state
BEGIN
 UPDATE orders SET sms_card_state=NEW.state WHERE id=OLD.order_id AND status='session';
 UPDATE orders SET status='failed',sms_phone=NULL,demo_phone_until=NULL,demo_reserved_cost=NULL,
   demo_claim_until=NULL,version=version+1,last_event_id=lower(hex(randomblob(16))),
   updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE id=OLD.order_id AND status='session' AND NEW.state='banned';

 INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
 SELECT last_event_id,id,'admin','sms-card-ban','session','failed','卡密已永久封禁，终止接码',version,updated_at
 FROM orders WHERE id=OLD.order_id AND sms_card_state='banned' AND NEW.state='banned';
END;
