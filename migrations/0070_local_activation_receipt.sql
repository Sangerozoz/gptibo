CREATE TABLE IF NOT EXISTS local_activation_receipt (
 slot INTEGER PRIMARY KEY CHECK(slot=1),
 channel_id TEXT NOT NULL REFERENCES api_channels(id),
 card_id TEXT NOT NULL REFERENCES sms_cards(id),
 order_id TEXT NOT NULL REFERENCES orders(id),
 supplier_id INTEGER UNIQUE,
 status TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
