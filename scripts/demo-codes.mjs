// Only local D1. Print each test code once and persist only the digest.
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const rows = ['plus','pro-5x','pro-20x','codex-sms-once:GB','codex-sms-once:MX'].map(item => {
  const [plan,country=''] = item.split(':')
  const code = 'TEST-' + randomBytes(10).toString('hex').toUpperCase()
  const digest = createHash('sha256').update(code).digest('hex')
  return {item,code,sql:"('"+digest+"','"+plan+"','"+country+"')"}
})
execFileSync('node_modules/.bin/wrangler',['d1','execute','gptibo-local','--local','--command',
  'INSERT INTO demo_codes(digest,plan,country) VALUES '+rows.map(r=>r.sql).join(',')])
for (const {item,code} of rows) console.log(item,code)
