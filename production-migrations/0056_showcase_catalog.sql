-- Production only. Applied once, from the approved public catalog.
ALTER TABLE catalog_plans ADD COLUMN gb_cents INTEGER CHECK(gb_cents BETWEEN 1 AND 10000000);
ALTER TABLE catalog_plans ADD COLUMN mx_cents INTEGER CHECK(mx_cents BETWEEN 1 AND 10000000);
UPDATE direct_products SET listed=CASE WHEN id IN ('chatgpt','codex-sms') THEN 1 ELSE 0 END,
  category_id=CASE WHEN id='codex-sms' THEN 'ai' ELSE category_id END,
  version=version+1,updated_at=unixepoch()*1000;
UPDATE catalog_plans SET
  price_cents=CASE id WHEN 'plus' THEN 12900 WHEN 'pro-5x' THEN 68900 WHEN 'pro-20x' THEN 111900 WHEN 'pro-25x' THEN 299900 WHEN 'codex-sms-once' THEN 500 END,
  display_label=CASE id WHEN 'plus' THEN '新手必备' WHEN 'pro-5x' THEN '进阶之选' WHEN 'pro-20x' THEN '大师玩家' ELSE '' END,
  enabled=CASE WHEN id='pro-25x' THEN 0 ELSE 1 END,
  gb_cents=CASE WHEN id='codex-sms-once' THEN 500 END,
  mx_cents=CASE WHEN id='codex-sms-once' THEN 600 END,
  version=version+1,updated_at=unixepoch()*1000
WHERE id IN ('plus','pro-5x','pro-20x','pro-25x','codex-sms-once');
INSERT INTO admin_audit(id,action,target_id,note,created_at)
VALUES(lower(hex(randomblob(16))),'catalog-init','store','按展示版初始化商品与售价',unixepoch()*1000);
