UPDATE catalog_plans
SET purchase_note = '自有 ChatGPT 账号直充订阅。',
    updated_at = strftime('%s', 'now') * 1000
WHERE id = 'zc-gpt-plus';

-- Rollback:
-- UPDATE catalog_plans SET purchase_note = '自有 ChatGPT 账号直充 Plus 订阅。' WHERE id = 'zc-gpt-plus';
