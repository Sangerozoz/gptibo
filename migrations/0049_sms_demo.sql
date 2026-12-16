CREATE TABLE sms_demo_rules (
  id INTEGER PRIMARY KEY CHECK(id=1),
  minutes INTEGER NOT NULL DEFAULT 10,
  swaps INTEGER NOT NULL DEFAULT 2,
  cooldown INTEGER NOT NULL DEFAULT 60,
  hourly INTEGER NOT NULL DEFAULT 5,
  budget INTEGER NOT NULL DEFAULT 100,
  cost INTEGER NOT NULL DEFAULT 1,
  change_id TEXT,
  version INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sms_demo_rules(id) VALUES(1);
ALTER TABLE orders ADD COLUMN demo_until INTEGER;
ALTER TABLE orders ADD COLUMN demo_next INTEGER;
ALTER TABLE orders ADD COLUMN demo_left INTEGER;
ALTER TABLE orders ADD COLUMN demo_cooldown INTEGER;
CREATE INDEX sms_demo_expiry ON orders(demo_until) WHERE mode='demo' AND status='session';
CREATE TABLE sms_demo_ledger (
  id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES orders(id),
  kind TEXT NOT NULL CHECK(kind IN ('issue','return','blocked')),
  amount INTEGER NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX sms_demo_usage ON sms_demo_ledger(kind,ts);
CREATE INDEX sms_demo_order ON sms_demo_ledger(order_id,kind,ts);
