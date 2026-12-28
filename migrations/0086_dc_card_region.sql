ALTER TABLE dc_cards ADD COLUMN payment_country TEXT;
ALTER TABLE dc_cards ADD COLUMN payment_currency TEXT;

-- Rollback:
-- Existing cards without payment_country fall back to product defaults (PH/PHP for GPT, US/USD for Grok).
