-- Preserve custom limits and existing order snapshots. Count the initial issue separately from swaps.
ALTER TABLE sms_demo_rules ADD COLUMN issue_hourly INTEGER NOT NULL DEFAULT 6 CHECK(issue_hourly BETWEEN 1 AND 100);
UPDATE sms_demo_rules SET
  issue_hourly=CASE WHEN hourly=5 AND swaps=2 THEN 6 ELSE hourly END,
  swaps=CASE WHEN swaps=2 THEN 5 ELSE swaps END,
  cooldown=CASE WHEN cooldown=60 THEN 30 ELSE cooldown END,
  version=version+1;
