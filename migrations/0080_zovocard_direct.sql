-- ZovoCard direct-recharge product line.
--
-- This is a SECOND, INDEPENDENT product from the 5SIM card-code line. Nothing
-- in sms_cards / card_phase / demo_country is touched. A recharge card binds a
-- fixed catalog plan (product + tier) instead of a country; the buyer never
-- chooses the tier, mirroring the "card decides what you get" rule of 5SIM.
--
-- Reversibility: this migration only CREATEs tables and ADDs nullable columns,
-- so no existing data is rewritten. Rollback SQL is at the bottom. The seller
-- configures the ZovoCard key through the existing admin channel screen
-- (api_channels + CHANNEL_MASTER_KEY); no secret lives in this file.

CREATE TABLE IF NOT EXISTS dc_cards (
  id TEXT PRIMARY KEY NOT NULL,
  digest TEXT UNIQUE NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT NOT NULL,
  plan TEXT NOT NULL REFERENCES catalog_plans(id),
  ciphertext TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','locked','used')),
  state TEXT NOT NULL DEFAULT 'enabled' CHECK(state IN ('enabled','disabled','banned')),
  order_id TEXT UNIQUE REFERENCES orders(id),
  CHECK ((status = 'available') = (order_id IS NULL))
);

CREATE INDEX IF NOT EXISTS dc_cards_digest_idx ON dc_cards(digest);
CREATE INDEX IF NOT EXISTS dc_cards_plan_idx ON dc_cards(plan, status);

CREATE TABLE IF NOT EXISTS dc_orders (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  channel_id TEXT REFERENCES api_channels(id),
  phase TEXT NOT NULL CHECK(phase IN ('ready','submitting','running','review','used','returned')),
  supplier_order_id TEXT,
  supplier_status TEXT,
  credential_mode TEXT CHECK(credential_mode IN ('session','cookie')),
  cost_cents INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER,
  lease_until INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS dc_orders_lease_idx ON dc_orders(lease_until);

-- orders needs its own FK column; sms_card_id points at sms_cards and must not
-- be reused for a direct-recharge card.
ALTER TABLE orders ADD COLUMN dc_card_id TEXT REFERENCES dc_cards(id);

-- Locking trigger: a live direct-recharge order must bind an available card
-- whose fixed plan matches the order plan. The digest is verified in app code
-- (hash) before the insert reaches here; the trigger enforces card/plan match.
CREATE TRIGGER IF NOT EXISTS dc_card_lock AFTER INSERT ON orders
WHEN NEW.dc_card_id IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.mode != 'live' OR NEW.payment_status != 'unpaid'
    OR NEW.status != 'session' OR NEW.partner_id IS NOT NULL
    THEN RAISE(ABORT, 'invalid_dc_order') END;
  UPDATE dc_cards SET status = 'locked', order_id = NEW.id
    WHERE id = NEW.dc_card_id AND status = 'available' AND state = 'enabled'
      AND plan = NEW.plan AND (expires_at IS NULL OR expires_at > NEW.created_at);
  SELECT CASE WHEN changes() != 1 THEN RAISE(ABORT, 'dc_card_unavailable') END;
  INSERT INTO order_events(id,order_id,actor,action,to_status,note,order_version,created_at)
    VALUES(NEW.last_event_id, NEW.id, 'customer', 'dc-card-lock', 'session', '直充卡密验证通过', 0, NEW.created_at);
END;

-- Rollback (run manually only if this migration must be undone):
-- DROP TRIGGER IF EXISTS dc_card_lock;
-- ALTER TABLE orders DROP COLUMN dc_card_id;
-- DROP TABLE IF EXISTS dc_orders;
-- DROP TABLE IF EXISTS dc_cards;
-- (catalog_plans / direct_products seed rows are removed with 0081 rollback)
