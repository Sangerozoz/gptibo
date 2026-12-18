-- Local simulation only. Excluded from the production schema.
CREATE TABLE risk_switch(id INTEGER PRIMARY KEY CHECK(id=1), stopped INTEGER NOT NULL DEFAULT 0);
INSERT INTO risk_switch VALUES(1,0);
CREATE TABLE risk_suppliers(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, prices TEXT NOT NULL,
 per_order INTEGER NOT NULL DEFAULT 500000, hourly INTEGER NOT NULL DEFAULT 2000000,
 daily INTEGER NOT NULL DEFAULT 5000000, threshold INTEGER NOT NULL DEFAULT 500000,
 max_failures INTEGER NOT NULL DEFAULT 5, failures INTEGER NOT NULL DEFAULT 0,
 paused INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0
);
INSERT INTO risk_suppliers(id,name,prices) VALUES
 ('recharge','Recharge','{"plus":12500,"pro-5x":68000,"pro-20x":110000,"pro-25x":295000}'),
 ('fivesim','5SIM','{"GB":400,"MX":500}');
CREATE TABLE risk_quotes(
 id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
 supplier TEXT NOT NULL REFERENCES risk_suppliers(id), sku TEXT NOT NULL,
 cost INTEGER NOT NULL CHECK(cost>0), supplier_version INTEGER NOT NULL,
 decision TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE risk_spend(
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES risk_quotes(id) ON DELETE CASCADE,
 supplier TEXT NOT NULL, cost INTEGER NOT NULL, ts INTEGER NOT NULL, hold_until INTEGER
);
CREATE INDEX risk_window ON risk_spend(supplier,ts);
CREATE INDEX risk_by_order ON risk_spend(order_id);
CREATE INDEX risk_pending ON risk_quotes(decision,expires);

-- D1 runs these checks in the same write as the payment, including concurrent requests.
CREATE TRIGGER risk_budget BEFORE INSERT ON risk_spend BEGIN
 SELECT CASE WHEN (SELECT stopped FROM risk_switch WHERE id=1)<>0 OR
   NOT EXISTS(SELECT 1 FROM risk_suppliers s JOIN risk_quotes q ON q.supplier=s.id
    WHERE q.id=NEW.order_id AND s.id=NEW.supplier AND s.paused=0
    AND NEW.cost BETWEEN 1 AND s.per_order
    AND NEW.cost<=json_extract(s.prices,'$."'||q.sku||'"')
    AND NEW.cost+COALESCE((SELECT SUM(cost) FROM risk_spend WHERE supplier=s.id AND ts>NEW.ts-3600000
      AND (hold_until IS NULL OR hold_until>NEW.ts)),0)<=s.hourly
    AND NEW.cost+COALESCE((SELECT SUM(cost) FROM risk_spend WHERE supplier=s.id AND ts>NEW.ts-86400000
      AND (hold_until IS NULL OR hold_until>NEW.ts)),0)<=s.daily)
 THEN RAISE(ABORT,'risk_capacity') END;
END;

CREATE TRIGGER risk_payment AFTER UPDATE OF payment_status ON orders
WHEN OLD.payment_status='unpaid' AND NEW.payment_status='simulated' AND EXISTS(SELECT 1 FROM risk_quotes WHERE id=NEW.id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM risk_quotes q JOIN risk_suppliers s ON s.id=q.supplier
  WHERE q.id=NEW.id AND q.supplier_version=s.version AND q.expires>NEW.updated_at
   AND (q.decision='approved' OR (q.decision='auto' AND max(q.cost,NEW.price_cents)<=s.threshold))
   AND (q.supplier!='fivesim' OR q.cost=NEW.demo_reserved_cost*100))
 THEN RAISE(ABORT,'risk_quote') END;
 INSERT INTO risk_spend SELECT id,id,supplier,cost,NEW.updated_at,NEW.demo_claim_until FROM risk_quotes WHERE id=NEW.id;
 UPDATE risk_quotes SET decision='paid' WHERE id=NEW.id;
END;

-- First claim converts the hold, replacements consume a new gross procurement.
CREATE TRIGGER risk_issue AFTER INSERT ON sms_demo_ledger
WHEN NEW.kind='issue' AND EXISTS(SELECT 1 FROM risk_quotes WHERE id=NEW.order_id)
BEGIN
 SELECT CASE WHEN (SELECT stopped FROM risk_switch WHERE id=1)=1 OR
  (SELECT paused FROM risk_suppliers WHERE id='fivesim')=1 THEN RAISE(ABORT,'risk_capacity') END;
 INSERT INTO risk_spend SELECT NEW.id,NEW.order_id,'fivesim',NEW.amount*100,NEW.ts,NULL
  WHERE NOT EXISTS(SELECT 1 FROM risk_spend WHERE id=NEW.order_id AND hold_until>NEW.ts);
 UPDATE risk_spend SET hold_until=NULL,ts=NEW.ts WHERE id=NEW.order_id AND hold_until>NEW.ts;
END;

CREATE TRIGGER risk_outcome AFTER UPDATE OF status ON orders
WHEN OLD.status NOT IN ('failed','success') AND NEW.status IN ('failed','success')
 AND EXISTS(SELECT 1 FROM risk_quotes WHERE id=NEW.id AND decision='paid')
BEGIN
 UPDATE risk_suppliers SET failures=CASE WHEN NEW.status='success' THEN 0 ELSE failures+1 END,
  paused=CASE WHEN NEW.status='failed' AND failures+1>=max_failures THEN 1 ELSE paused END,
  version=version+CASE WHEN NEW.status='failed' AND failures+1>=max_failures THEN 1 ELSE 0 END
 WHERE id=(SELECT supplier FROM risk_quotes WHERE id=NEW.id) AND (id!='fivesim' OR OLD.outcome IS NOT NULL OR NEW.status='success');
 UPDATE risk_quotes SET decision=NEW.status WHERE id=NEW.id;
END;

CREATE TRIGGER risk_stop BEFORE UPDATE OF status ON orders
WHEN NEW.status='processing' AND OLD.status='session'
 AND EXISTS(SELECT 1 FROM risk_quotes q JOIN risk_suppliers s ON s.id=q.supplier
   WHERE q.id=NEW.id AND (s.paused=1 OR (SELECT stopped FROM risk_switch WHERE id=1)=1))
BEGIN
 SELECT RAISE(ABORT,'risk_capacity');
END;
