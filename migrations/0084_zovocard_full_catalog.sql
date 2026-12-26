-- Align catalog_plans & direct_products with actual ZovoCard direct-recharge plans:
--   - ChatGPT: Go, Plus, Pro 5x, Pro 20x, Pro 50x (retire duplicate legacy plans)
--   - GPT / Codex Credits (standalone product card): 250 / 500 / 1000 / 2500 / 5000 / 25000
--   - Grok (monthly only): Plus, Premium, Super, Ultra

INSERT INTO direct_products(id, category_id, name_zh, name_en, description_zh, description_en, card_size, sort_order, listed, version, updated_at)
VALUES (
  'gpt-credits',
  'ai',
  'GPT / Codex 积分',
  'GPT / Codex Credits',
  '自有账号直充 · 250 – 25000 积分',
  'Direct credit top-up for your ChatGPT / Codex account',
  'large',
  15,
  1,
  1,
  strftime('%s','now')*1000
)
ON CONFLICT(id) DO UPDATE SET
  listed=1,
  name_zh=excluded.name_zh,
  description_zh=excluded.description_zh,
  updated_at=excluded.updated_at;

UPDATE direct_products SET
  description_zh='自有账号直充 · Plus / Pro 5× / 20× / 50×',
  description_en='Direct recharge · Plus / Pro',
  listed=1,
  version=version+1,
  updated_at=strftime('%s','now')*1000
WHERE id='chatgpt';

UPDATE direct_products SET
  description_zh='自有账号直充 · Plus / Premium / Super / Ultra 月付',
  description_en='Direct monthly recharge · Plus / Premium / Super / Ultra',
  card_size='large',
  listed=1,
  version=version+1,
  updated_at=strftime('%s','now')*1000
WHERE id='grok';

-- Disable legacy ChatGPT plans (kept in DB for historical FK integrity; hidden in UI when zc-* plans exist).
UPDATE catalog_plans SET enabled=0, updated_at=strftime('%s','now')*1000
WHERE id IN ('plus', 'pro-5x', 'pro-20x', 'pro-25x');

-- Upsert all 15 ZovoCard direct-recharge plans with clean, non-duplicated names.
INSERT INTO catalog_plans(id, product_id, name, price_cents, enabled, updated_at, purchase_note, delivery_instructions) VALUES
  ('zc-gpt-plus',        'chatgpt',     'Plus',         13900,  1, strftime('%s','now')*1000, '自有 ChatGPT 账号直充 Plus 订阅。',        '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-pro5x',       'chatgpt',     'Pro 5×',       69900,  1, strftime('%s','now')*1000, '自有 ChatGPT 账号直充 Pro 5× 订阅。',      '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-pro20x',      'chatgpt',     'Pro 20×',      140000, 1, strftime('%s','now')*1000, '自有 ChatGPT 账号直充 Pro 20× 订阅。',     '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-pro50x',      'chatgpt',     'Pro 50×',      360000, 1, strftime('%s','now')*1000, '自有 ChatGPT 账号直充 Pro 50× 订阅。',     '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-go',          'chatgpt',     'Go',           5900,   1, strftime('%s','now')*1000, '自有 ChatGPT 账号直充 Go 订阅（隐藏套餐）。', '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-credit250',   'gpt-credits', '250 积分',     7900,   1, strftime('%s','now')*1000, '自有 ChatGPT / Codex 账号直充 250 积分。',   '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-credit500',   'gpt-credits', '500 积分',     15500,  1, strftime('%s','now')*1000, '自有 ChatGPT / Codex 账号直充 500 积分。',   '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-credit1000',  'gpt-credits', '1000 积分',    29900,  1, strftime('%s','now')*1000, '自有 ChatGPT / Codex 账号直充 1000 积分。',  '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-credit2500',  'gpt-credits', '2500 积分',    72900,  1, strftime('%s','now')*1000, '自有 ChatGPT / Codex 账号直充 2500 积分。',  '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-credit5000',  'gpt-credits', '5000 积分',    142000, 1, strftime('%s','now')*1000, '自有 ChatGPT / Codex 账号直充 5000 积分。',  '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-credit25000', 'gpt-credits', '25000 积分',   699000, 1, strftime('%s','now')*1000, '自有 ChatGPT / Codex 账号直充 25000 积分。', '提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-grok-plus',       'grok',        'Plus 月付',    6800,   1, strftime('%s','now')*1000, '自有 Grok 账号直充 Plus 月付。',            '提交 grok.com 账号授权后自动直充，订单页可查进度。'),
  ('zc-grok-premium',    'grok',        'Premium 月付', 9900,   1, strftime('%s','now')*1000, '自有 Grok 账号直充 Premium 月付。',         '提交 grok.com 账号授权后自动直充，订单页可查进度。'),
  ('zc-grok-super',      'grok',        'Super 月付',   29900,  1, strftime('%s','now')*1000, '自有 Grok 账号直充 Super 月付。',           '提交 grok.com 账号授权后自动直充，订单页可查进度。'),
  ('zc-grok-ultra',      'grok',        'Ultra 月付',   89900,  1, strftime('%s','now')*1000, '自有 Grok 账号直充 Ultra 月付。',           '提交 grok.com 账号授权后自动直充，订单页可查进度。')
ON CONFLICT(id) DO UPDATE SET
  product_id=excluded.product_id,
  name=excluded.name,
  enabled=1,
  purchase_note=excluded.purchase_note,
  delivery_instructions=excluded.delivery_instructions,
  updated_at=excluded.updated_at;
