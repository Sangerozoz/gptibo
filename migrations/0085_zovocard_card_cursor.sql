ALTER TABLE zovocard_settings ADD COLUMN sandbox_card_cursor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE zovocard_settings ADD COLUMN production_card_cursor INTEGER NOT NULL DEFAULT 0;

-- Rollback:
-- SQLite <3.35 does not support DROP COLUMN; columns default to 0 and are harmless if unused.
