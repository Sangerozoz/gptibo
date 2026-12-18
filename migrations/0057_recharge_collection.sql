-- Recharge collects directly. Its review amount is the sale price, never supplier spend.
UPDATE risk_suppliers SET prices='{}', version=version+1 WHERE id='recharge';
DROP TRIGGER risk_payment;
CREATE TRIGGER risk_payment AFTER UPDATE OF payment_status ON orders
WHEN OLD.payment_status='unpaid' AND NEW.payment_status='simulated' AND EXISTS(SELECT 1 FROM risk_quotes WHERE id=NEW.id)
BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM risk_quotes q JOIN risk_suppliers s ON s.id=q.supplier
  WHERE q.id=NEW.id AND q.supplier_version=s.version AND q.expires>NEW.updated_at
   AND (q.decision='approved' OR (q.decision='auto' AND max(q.cost,NEW.price_cents)<=s.threshold))
   AND s.paused=0 AND (SELECT stopped FROM risk_switch WHERE id=1)=0
   AND ((q.supplier='recharge' AND q.cost=NEW.price_cents AND NEW.plan!='codex-sms-once')
     OR (q.supplier='fivesim' AND q.cost=NEW.demo_reserved_cost*100)))
 THEN RAISE(ABORT,'risk_quote') END;
 INSERT INTO risk_spend SELECT id,id,supplier,cost,NEW.updated_at,NEW.demo_claim_until FROM risk_quotes WHERE id=NEW.id AND supplier='fivesim';
 UPDATE risk_quotes SET decision='paid' WHERE id=NEW.id;
END;
