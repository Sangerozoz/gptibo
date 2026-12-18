CREATE TABLE IF NOT EXISTS local_sms_reconciliation (
  supplier_id INTEGER PRIMARY KEY REFERENCES local_activation_receipt(supplier_id),
  cost_units INTEGER NOT NULL CHECK(cost_units >= 0),
  refund_units INTEGER CHECK(refund_units BETWEEN 0 AND cost_units),
  recorded_at INTEGER NOT NULL
);
