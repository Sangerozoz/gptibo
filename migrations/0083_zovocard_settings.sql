CREATE TABLE IF NOT EXISTS zovocard_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  env TEXT NOT NULL DEFAULT 'sandbox' CHECK (env IN ('sandbox', 'production')),
  sandbox_card_id TEXT,
  production_card_id TEXT,
  updated_at INTEGER NOT NULL
);

-- Rollback:
-- DROP TABLE IF EXISTS zovocard_settings;
