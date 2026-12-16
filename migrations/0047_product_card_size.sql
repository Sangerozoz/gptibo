ALTER TABLE direct_products ADD COLUMN card_size TEXT NOT NULL DEFAULT 'large'
  CHECK (card_size IN ('large', 'compact'));
UPDATE direct_products SET card_size='compact' WHERE id IN ('claude','grok');
