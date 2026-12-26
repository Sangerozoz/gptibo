import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { zovoWebhook } from '../worker/zovocard/webhook.ts'
import type { Env } from '../worker/platform.ts'

const SECRET = 'whsec_test_secret_1234567890'
const enc = new TextEncoder()

async function sign(secret: string, raw: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(raw)))
  return Array.from(sig, b => b.toString(16).padStart(2, '0')).join('')
}

async function setup() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = OFF')
  for (const file of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort())
    db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec('PRAGMA foreign_keys = ON')

  const env = {
    ZOVO_WEBHOOK_SECRET: SECRET,
    INTEREST_DB: {
      prepare(sql: string) {
        const st = db.prepare(sql)
        function bind(...args: any[]) {
          return { bind, first: async () => st.get(...args), run: async () => st.run(...args), all: async () => ({ results: st.all(...args) }) }
        }
        return bind()
      },
      batch: async (items: any[]) => { for (const i of items) await i.run() },
    },
  } as unknown as Env

  // A submitted direct order sitting in 'running' with a supplier id.
  db.prepare(`INSERT INTO orders(id,owner_hash,customer_email,idempotency_key,plan,plan_name,price_cents,mode,payment_status,status,created_at,updated_at,last_event_id,version)
    VALUES('ZDC-WEBHOOK-1',?,'b@example.test','idem-1','zc-gpt-plus','ChatGPT Plus · 30 天',13900,'live','unpaid','processing',?,?,?,0)`)
    .run('o'.repeat(64), Date.now(), Date.now(), 'evt-1')
  db.prepare(`INSERT INTO dc_orders(order_id,channel_id,phase,supplier_order_id,supplier_status,attempt,created_at,updated_at)
    VALUES('ZDC-WEBHOOK-1',NULL,'running','981','running',1,?,?)`).run(Date.now(), Date.now())

  function req(payload: object, signature?: string) {
    const raw = JSON.stringify(payload)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    headers['X-Signature'] = signature ?? '' // filled by caller via send()
    return { raw, headers }
  }
  async function send(payload: object, opts: { secret?: string; sig?: string; omitSig?: boolean } = {}) {
    const raw = JSON.stringify(payload)
    const sig = opts.sig ?? await sign(opts.secret ?? SECRET, raw)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (!opts.omitSig) headers['X-Signature'] = sig
    const response = await zovoWebhook(new Request('https://test.invalid/api/zovocard/webhook', {
      method: 'POST', headers, body: raw,
    }), env)
    return { status: response.status, body: await response.json() as any }
  }
  return { db, env, send, req, sign }
}

test('zovocard webhook: valid terminal event records idempotency and flags the order for re-check', async () => {
  const { db, send } = await setup()
  const payload = {
    type: 'gpt_direct.completed', event_id: 'gpt_direct.completed:981', order_id: 981,
    client_request_id: 'ZDC-WEBHOOK-1', source: 'api', product: 'gpt', status: 'completed',
  }
  // Simulate the re-check having just run: non-zero updated_at.
  db.prepare("UPDATE dc_orders SET updated_at=?,lease_until=? WHERE order_id='ZDC-WEBHOOK-1'").run(Date.now(), Date.now())
  const res = await send(payload)
  assert.equal(res.status, 200, JSON.stringify(res))
  assert.equal(res.body.ok, true)
  const hook = db.prepare('SELECT event_type,order_id FROM dc_webhooks WHERE event_id=?').get('gpt_direct.completed:981') as any
  assert.equal(hook.event_type, 'gpt_direct.completed')
  assert.equal(hook.order_id, 'ZDC-WEBHOOK-1')
  const dc = db.prepare("SELECT updated_at,lease_until,phase FROM dc_orders WHERE order_id='ZDC-WEBHOOK-1'").get() as any
  assert.equal(dc.updated_at, 0, 'updated_at reset so cron re-checks first')
  assert.equal(dc.lease_until, 0, 'lease released so re-check can proceed')
  assert.equal(dc.phase, 'running', 'webhook never mutates phase directly')
})

test('zovocard webhook: replay by event_id is idempotent and does not re-apply', async () => {
  const { db, send } = await setup()
  const payload = { type: 'gpt_direct.failed', event_id: 'gpt_direct.failed:982', order_id: 981, client_request_id: 'ZDC-WEBHOOK-1', status: 'declined' }
  const first = await send(payload)
  assert.equal(first.status, 200)
  const second = await send(payload) // same event id + same body
  assert.equal(second.status, 200)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM dc_webhooks').get() as any).n, 1)
  // Same id with a different body is rejected (body_hash mismatch).
  const tampered = await send({ ...payload, status: 'completed' })
  assert.equal(tampered.status, 409)
})

test('zovocard webhook: bad signature, missing signature, unknown event and unconfigured secret are rejected/ignored', async () => {
  const { send, env } = await setup()
  const payload = { type: 'gpt_direct.completed', event_id: 'gpt_direct.completed:983', client_request_id: 'ZDC-WEBHOOK-1' }
  assert.equal((await send(payload, { sig: '0'.repeat(64) })).status, 401)
  assert.equal((await send(payload, { omitSig: true })).status, 401)
  assert.equal((await send(payload, { secret: 'wrong-secret' })).status, 401)
  // Card events are acknowledged but ignored (not our product line).
  const card = await send({ event: 'card_transaction', auth_id: 'A1', type: 'Settlement' })
  assert.equal(card.status, 200)
  assert.equal(card.body.ignored, true)
  // With no secret configured the endpoint refuses to serve.
  const before = env.ZOVO_WEBHOOK_SECRET
  delete env.ZOVO_WEBHOOK_SECRET
  const off = await zovoWebhook(new Request('https://test.invalid/api/zovocard/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': await sign(SECRET, JSON.stringify(payload)) },
    body: JSON.stringify(payload),
  }), env)
  assert.equal(off.status, 503)
  env.ZOVO_WEBHOOK_SECRET = before
})
