-- Catalog seed for the ZovoCard direct-recharge line.
--
-- Reuses the existing direct_products rows for `chatgpt` and `grok` (they were
-- already listed, with "plans coming soon"). New plans are prefixed `zc-` so
-- they cannot collide with the existing recharge-supplier plans (`plus`,
-- `pro-5x`, ...) that the current ChatGPT商品 uses.
--
-- Prices are in cents (RMB retail). They are SELLING prices only; the actual
-- ZovoCard cost is debited to a card in the seller's own ZovoCard account and
-- recorded per order in dc_orders.cost_cents. Adjust freely via admin.
--
-- `purchase_note` / `delivery_instructions` feed the existing product detail
-- copy. The ZovoCard product + tier mapping lives in code, not in this seed.
--
-- Rollback: DELETE FROM catalog_plans WHERE id IN (...the six ids below...);

INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,updated_at,purchase_note,delivery_instructions) VALUES
  ('zc-gpt-plus',   'chatgpt','ChatGPT Plus · 30 天',  13900,1,strftime('%s','now')*1000,'自有 ChatGPT 账号直充 Plus，30 天。','提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-pro5x',  'chatgpt','ChatGPT Pro 5× · 30 天',69900,1,strftime('%s','now')*1000,'自有 ChatGPT 账号直充 Pro 5×，30 天。','提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-gpt-pro20x', 'chatgpt','ChatGPT Pro 20× · 30 天',140000,1,strftime('%s','now')*1000,'自有 ChatGPT 账号直充 Pro 20×，30 天。','提交账号 Session 后自动直充，订单页可查进度。'),
  ('zc-grok-premium','grok','Grok Premium · 30 天',9900,1,strftime('%s','now')*1000,'自有 Grok 账号直充 Premium，30 天。','提交 grok.com 账号授权后自动直充，订单页可查进度。'),
  ('zc-grok-super',  'grok','Grok Super · 30 天',29900,1,strftime('%s','now')*1000,'自有 Grok 账号直充 Super，30 天。','提交 grok.com 账号授权后自动直充，订单页可查进度。'),
  ('zc-grok-ultra',  'grok','Grok Ultra · 30 天',89900,1,strftime('%s','now')*1000,'自有 Grok 账号直充 Ultra，30 天。','提交 grok.com 账号授权后自动直充，订单页可查进度。')
ON CONFLICT(id) DO NOTHING;

-- Refresh the two product cards from "coming soon" to live copy.
UPDATE direct_products SET
  description_zh='自有账号直充 · Plus / Pro',
  description_en='Direct recharge your own account',
  listed=1,
  version=version+1,
  updated_at=strftime('%s','now')*1000
WHERE id='chatgpt' AND description_zh='套餐待公布';
UPDATE direct_products SET
  description_zh='自有账号直充 · Premium / Super / Ultra',
  description_en='Direct recharge your own account',
  listed=1,
  version=version+1,
  updated_at=strftime('%s','now')*1000
WHERE id='grok' AND description_zh='套餐待公布';
