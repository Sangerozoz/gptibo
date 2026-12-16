CREATE TABLE demo_codes (
  digest TEXT PRIMARY KEY NOT NULL,
  plan TEXT NOT NULL REFERENCES catalog_plans(id),
  country TEXT NOT NULL DEFAULT '' CHECK(country IN ('','GB','MX'))
);
ALTER TABLE orders ADD COLUMN demo_digest TEXT REFERENCES demo_codes(digest);
CREATE UNIQUE INDEX demo_code_once ON orders(demo_digest) WHERE demo_digest IS NOT NULL;
