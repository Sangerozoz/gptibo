-- Remove only the retired local test codes. Retain orders and their event history.
DROP INDEX demo_code_once;
ALTER TABLE orders DROP COLUMN demo_digest;
DROP TABLE demo_codes;
