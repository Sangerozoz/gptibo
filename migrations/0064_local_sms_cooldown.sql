-- Local simulation only. Keep the original issue time and both expiry deadlines.
UPDATE sms_demo_rules SET cooldown=3, version=version+1 WHERE id=1 AND cooldown IN (10,30);
UPDATE orders SET demo_next=demo_next-1000*(demo_cooldown-3), demo_cooldown=3
WHERE mode='demo' AND plan='codex-sms-once' AND status='session'
  AND demo_cooldown IN (10,30) AND demo_until>unixepoch()*1000;
