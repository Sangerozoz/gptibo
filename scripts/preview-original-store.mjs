// Fail closed if Wrangler's local data path or the configured shop changes.
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
const dbConfig = config.d1_databases.find(
  (row) => row.binding === 'INTEREST_DB',
)
const root = '.wrangler/state'
const file =
  root +
  '/v3/d1/miniflare-D1DatabaseObject/9ba2b04bf514d9facfd57ed57d849e77241a7adc99d1c1545d06688b43d84248.sqlite'
if (
  !existsSync(file) ||
  dbConfig?.database_id !== '00000000-0000-0000-0000-000000000000' ||
  !existsSync('.dev.vars')
)
  throw Error('未定位到原商城库或原环境文件，已停止，未初始化新库。')
const db = new DatabaseSync(file, { readOnly: true })
for (const table of [
  'direct_site',
  'catalog_plans',
  'sms_cards',
  'api_channels',
]) {
  if (!db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get())
    throw Error('缺少原商城配置 ' + table)
}
db.prepare('SELECT card_channel,card_phase FROM orders LIMIT 0').all()
db.close()
// CLI overrides affect this process only. Never replace the original .dev.vars.
const child = spawn(
  'node_modules/.bin/wrangler',
  [
    'dev',
    '--local',
    '--persist-to',
    root,
    '--port',
    '8798',
    '--var',
    'SMS_CARD_ONLY:true',
    '--var',
    'ORDER_TESTING_ENABLED:false',
    '--var',
    'SMS_MAX_PRICE:0',
  ],
  { stdio: 'inherit' },
)
child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
