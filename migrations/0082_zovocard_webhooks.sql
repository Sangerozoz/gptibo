-- Idempotency ledger for ZovoCard's universal callback webhook.
--
-- Terminal events (gpt_direct.completed / failed / cancelled) are delivered at
-- least once. We dedupe by the vendor's stable event_id and never let a replay
-- re-apply a state change. The webhook itself only flags the matching dc_order
-- for an authoritative GET re-check; the payload is never trusted as truth.
--
-- Rollback: DROP TABLE IF EXISTS dc_webhooks;

CREATE TABLE IF NOT EXISTS dc_webhooks (
  event_id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  order_id TEXT,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS dc_webhooks_order_idx ON dc_webhooks(order_id);
