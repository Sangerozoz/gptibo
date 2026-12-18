"""Build the independent production baseline without local simulation migrations."""
from pathlib import Path
import sqlite3

target = Path('.wrangler/admin-schema')
target.mkdir(parents=True, exist_ok=True)
files = sorted(Path('migrations').glob('*.sql'))[:48]
assert [int(p.name[:4]) for p in files] == list(range(1,49))
files += sorted(Path('production-migrations').glob('*.sql'))
db = sqlite3.connect(':memory:')
for p in files:
    db.executescript(p.read_text())
allowed = set('admin_audit catalog_plans support_contacts partner_default_price_settings partner_default_prices accounting_state accounting_costs direct_site direct_categories direct_products direct_order_state'.split())
for table, in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
    assert not table.startswith('sms_demo')
    if table not in allowed:
        assert not db.execute('SELECT 1 FROM "' + table + '" LIMIT 1').fetchone(), table
assert not db.execute('PRAGMA foreign_key_check').fetchall()
assert not set(target.glob('*.sql')) - {target / p.name for p in files}
for p in files:
    (target / p.name).write_bytes(p.read_bytes())
print('Verified', len(files),' schema migrations, no transaction or simulation data')
