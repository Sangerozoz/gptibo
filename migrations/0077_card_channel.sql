ALTER TABLE orders ADD COLUMN card_channel TEXT REFERENCES api_channels(id);
