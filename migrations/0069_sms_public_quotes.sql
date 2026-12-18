CREATE TABLE IF NOT EXISTS sms_public_quotes (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
INSERT OR IGNORE INTO sms_public_quotes VALUES(1,1);
