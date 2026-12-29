import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { commerce } from '../worker/commerce.ts'
import { hash, type Env } from '../worker/platform.ts'
import { balance, createOrder, plans, preflight, resolveCardId, zovoAuth, type SupplierOrder } from '../worker/zovocard/client.ts'
import { generateTotpSecret, totpCode } from '../worker/totp.ts'
import { seedAdminEmailCode } from './admin-email-fixture.ts'

const CARD_KEY = 'a'.repeat(64)
const MASTER_KEY = 'b'.repeat(64)
const SANDBOX = 'https://sandbox.zovocard.com/openapi/v1'
const DC_CDK = 'TEST-GPTPLUS-' + 'A'.repeat(32)

async function setup() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = OFF')
  for (const file of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort())
    db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec('PRAGMA foreign_keys = ON')
  // One ZovoCard sandbox channel with a known encrypted key.
  const channelId = 'zovo-test-channel'
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(MASTER_KEY.match(/../g)!, x => parseInt(x, 16)), 'AES-GCM', false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aad = enc.encode(JSON.stringify([channelId, SANDBOX]))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, enc.encode('sk_test')))
  const ciphertext = Buffer.concat([Buffer.from(iv), Buffer.from(cipher)]).toString('base64')
  db.prepare('INSERT INTO api_channels(id,name,base,ciphertext) VALUES(?,?,?,?)').run(channelId, 'ZovoCard 沙盒', SANDBOX, ciphertext)

  const env = {
    SMS_CARD_ONLY: 'true', SMS_MAX_PRICE: '20', SMS_DAILY_LIMIT: '5',
    SMS_CARD_KEY: CARD_KEY, CHANNEL_MASTER_KEY: MASTER_KEY,
    ZOVO_ENV: 'sandbox', ZOVO_CARD_ID: '123',
    CHANNEL_BASES: SANDBOX,
    INTEREST_LIMITER: { limit: async () => ({ success: true }) },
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

  async function call(path: string, data?: object, user = 'a') {
    const r = await commerce(new Request('https://test.invalid/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { Origin: 'https://test.invalid', 'Content-Type': 'application/json', Cookie: '__Host-ymx_buyer=' + user.repeat(64) },
      body: JSON.stringify(data),
    }), env)
    return (await r.json()) as any
  }
  return { db, env, call, channelId }
}

// The admin generation path is covered by commerce tests. Here we insert a
// card directly with the same digest/ciphertext scheme so this test focuses on
// the redemption and lock lifecycle.
async function insertCard(db: DatabaseSync, code: string, plan: string) {
  const id = crypto.randomUUID()
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(CARD_KEY.match(/../g)!, x => parseInt(x, 16)), 'AES-GCM', false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(id) }, key, enc.encode(code)))
  const ciphertext = Buffer.concat([Buffer.from(iv), Buffer.from(cipher)]).toString('base64')
  db.prepare('INSERT INTO dc_cards(id,digest,suffix,prefix,plan,ciphertext,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, await hash(code), code.slice(-6), code.slice(0, 4), plan, ciphertext, Date.now(), Date.now() + 86400000)
  return code
}

test('direct recharge: generate fixed-plan card, redeem locks card, duplicate reuse is rejected', async t => {
  const { db, env, call } = await setup()
  const code = await insertCard(db, DC_CDK, 'zc-gpt-plus')
  assert.match(code, /^TEST-GPTPLUS-/)

  const key = crypto.randomUUID()
  const first = await call('orders', { plan: 'zc-gpt-plus', email: 'buyer@example.test', key, cdk: code })
  assert.equal(first.order?.plan, 'zc-gpt-plus', JSON.stringify(first))
  assert.equal(first.order?.paymentStatus, 'unpaid')
  assert.equal(first.order?.status, 'session')
  const card = db.prepare('SELECT status,order_id,plan FROM dc_cards').get() as any
  assert.equal(card.status, 'locked')
  assert.equal(card.order_id, first.order.id)
  assert.equal(card.plan, 'zc-gpt-plus')

  const dc = db.prepare('SELECT phase FROM dc_orders WHERE order_id=?').get(first.order.id) as any
  assert.equal(dc.phase, 'ready')

  // Same card again by a different buyer/key must be rejected.
  const second = await call('orders', { plan: 'zc-gpt-plus', email: 'other@example.test', key: crypto.randomUUID(), cdk: code }, 'b')
  assert.ok(second.error, JSON.stringify(second))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get()!.n, 1)

  // Idempotent retry with same key returns the same order, no new card consumed.
  const retry = await call('orders', { plan: 'zc-gpt-plus', email: 'buyer@example.test', key, cdk: code })
  assert.equal(retry.order?.id, first.order.id)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get()!.n, 1)
})

test('direct recharge: the card fixes the tier regardless of the requested plan', async t => {
  const { db, env, call } = await setup()
  const code = await insertCard(db, DC_CDK, 'zc-gpt-plus') // a Plus card
  // The buyer cannot escalate to a pricier tier by tampering with the request.
  const res = await call('orders', { plan: 'zc-grok-ultra', email: 'buyer@example.test', key: crypto.randomUUID(), cdk: code })
  assert.equal(res.order?.plan, 'zc-gpt-plus', JSON.stringify(res))
  const card = db.prepare('SELECT plan,status FROM dc_cards').get() as any
  assert.equal(card.plan, 'zc-gpt-plus')
  assert.equal(card.status, 'locked')
})

test('zovocard client parses 202 accepted and sends idempotency + key headers', async () => {
  const auth = { base: SANDBOX, key: 'sk_test' }
  const original = globalThis.fetch
  let seenHeaders: Headers | undefined
  ;(globalThis as any).fetch = async (_url: string, init: any) => {
    seenHeaders = new Headers(init.headers)
    return new Response(JSON.stringify({ code: 0, msg: 'accepted', data: { id: 981, status: 'queued', client_request_id: 'order-1' } }), { status: 202, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const order: SupplierOrder = await createOrder(auth, {
      cardId: 123, product: 'gpt', plan: 'plus', credential: { mode: 'session', session: '{}' },
      clientRequestId: 'order-1', payment: { country: 'PH', currency: 'PHP' },
    })
    assert.equal(order.id, 981)
    assert.equal(order.status, 'queued')
    assert.equal(seenHeaders?.get('Idempotency-Key'), 'order-1')
    assert.equal(seenHeaders?.get('X-API-Key'), 'sk_test')
  } finally { (globalThis as any).fetch = original }
})

test('zovocard relay: configured relay routes calls through sandbox/prod prefix with relay token', async () => {
  const { env } = await setup()
  env.ZOVO_RELAY_URL = 'https://relay.example.test'
  env.ZOVO_RELAY_TOKEN = 'relay-token-1234567890'
  const auth = await zovoAuth(env, 'zovo-test-channel', SANDBOX)
  assert.equal(auth.relay?.origin, 'https://relay.example.test')
  const original = globalThis.fetch
  let seenUrl = ''
  let seenToken: string | null = null
  let seenKey: string | null = null
  ;(globalThis as any).fetch = async (url: any, init: any) => {
    seenUrl = String(url)
    const headers = new Headers(init.headers)
    seenToken = headers.get('X-Relay-Token')
    seenKey = headers.get('X-API-Key')
    return new Response(JSON.stringify({ code: 0, data: { registry: [] } }), { status: 200 })
  }
  try {
    await plans(auth, 'gpt')
    assert.equal(seenUrl, 'https://relay.example.test/sandbox/openapi/v1/gpt-direct/plans?product=gpt')
    assert.equal(seenToken, 'relay-token-1234567890')
    assert.equal(seenKey, 'sk_test')
    // Relay URL configured without a token must fail closed.
    env.ZOVO_RELAY_TOKEN = ''
    await assert.rejects(() => zovoAuth(env, 'zovo-test-channel', SANDBOX), /中转令牌/)
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('zovocard client preflight sends product/plan and balance reads GET /balance spendable_balance', async () => {
  const auth = { base: SANDBOX, key: 'sk_test' }
  const original = globalThis.fetch
  const seen: Array<{ url: string; body?: Record<string, unknown> }> = []
  ;(globalThis as any).fetch = async (url: any, init: any) => {
    seen.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined })
    if (String(url).endsWith('/gpt-direct/preflight')) {
      return new Response(JSON.stringify({ code: 0, msg: 'ok', data: { email: 'g@example.test', eligible: true } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 0, msg: 'ok', data: { balance: 150, spendable_balance: 128.5, account_reserve_amount: 21.5 } }), { status: 200 })
  }
  try {
    const pre = await preflight(auth, { mode: 'session', session: 'eyJ.grok.sso' }, { country: 'US', currency: 'USD' }, { product: 'grok', plan: 'premium_monthly' })
    assert.equal(pre.email, 'g@example.test')
    assert.equal(seen[0].url, SANDBOX + '/gpt-direct/preflight')
    assert.equal(seen[0].body?.product, 'grok')
    assert.equal(seen[0].body?.plan, 'premium_monthly')
    assert.equal(seen[0].body?.payment_country, 'US')
    assert.equal(seen[0].body?.payment_currency, 'USD')

    const spendable = await balance(auth)
    assert.equal(spendable, 128.5)
    assert.equal(seen[1].url, SANDBOX + '/balance')
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('zovocard client resolves numeric card_id directly and vm_card_id via GET /cards', async () => {
  const auth = { base: SANDBOX, key: 'sk_test' }
  assert.equal(await resolveCardId(auth, '123'), 123)
  const original = globalThis.fetch
  let seenUrl = ''
  ;(globalThis as any).fetch = async (url: any) => {
    seenUrl = String(url)
    return new Response(JSON.stringify({ code: 0, msg: 'ok', data: { total: 1, list: [{ id: 456, vm_card_id: 'mockcard1797915673769075198' }] } }), { status: 200 })
  }
  try {
    assert.equal(await resolveCardId(auth, 'mockcard1797915673769075198'), 456)
    assert.equal(seenUrl, SANDBOX + '/cards?page=1&page_size=100')
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('direct recharge: /api/dc-cards/verify validates without locking and enforces anti-brute-force lockout across verify + orders', async () => {
  const { db, env } = await setup()
  const validCode = await insertCard(db, DC_CDK, 'zc-gpt-plus')

  async function req(path: string, data: object, ip = '203.0.113.10', user = 'a') {
    const res = await commerce(new Request('https://test.invalid/api/' + path, {
      method: 'POST',
      headers: {
        Origin: 'https://test.invalid',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': ip,
        Cookie: '__Host-ymx_buyer=' + user.repeat(64),
      },
      body: JSON.stringify(data),
    }), env)
    return { status: res.status, body: (await res.json()) as any }
  }

  // Valid card passes verify without locking the card.
  const ok = await req('dc-cards/verify', { code: validCode })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.plan, 'zc-gpt-plus')
  assert.equal((db.prepare('SELECT status FROM dc_cards').get() as any).status, 'available')

  // 5 consecutive invalid guesses from the same IP trigger 15-minute lockout.
  for (let i = 0; i < 5; i++) {
    const bad = await req('dc-cards/verify', { code: `WRONG-CODE-000${i}` }, '203.0.113.99')
    assert.equal(bad.status, 409)
    assert.equal(bad.body.error, '卡密不可用，请核对后重试。')
  }
  // 6th attempt from locked IP is blocked with 429 even with a valid code.
  const blockedVerify = await req('dc-cards/verify', { code: validCode }, '203.0.113.99')
  assert.equal(blockedVerify.status, 429)
  // Attacker cannot bypass lockout by hitting POST /api/orders directly.
  const blockedOrder = await req('orders', { plan: 'zc-gpt-plus', email: 'a@example.test', key: crypto.randomUUID(), cdk: validCode }, '203.0.113.99')
  assert.equal(blockedOrder.status, 429)

  // Another IP is unaffected and can still verify.
  const otherIp = await req('dc-cards/verify', { code: validCode }, '203.0.113.11')
  assert.equal(otherIp.status, 200)
})

test('direct recharge e2e: large >4KB Session preflight -> submit passes preflight_token & pricing_version -> poll transitions card to used', async () => {
  const { db, call } = await setup()
  const code = await insertCard(db, DC_CDK, 'zc-gpt-plus')
  const created = await call('orders', { plan: 'zc-gpt-plus', email: 'buyer@example.test', key: crypto.randomUUID(), cdk: code })
  const orderId = created.order.id as string

  const largeSession = JSON.stringify({
    user: { email: 'real@example.test' },
    accessToken: 'eyJ.' + 'x'.repeat(10000) + '.sig',
    expires: '2099-01-01T00:00:00.000Z',
  })
  assert.ok(largeSession.length > 8192)

  const original = globalThis.fetch
  let createBody: Record<string, unknown> | undefined
  let pollCount = 0
  ;(globalThis as any).fetch = async (url: any, init: any) => {
    const u = String(url)
    if (u.endsWith('/gpt-direct/preflight')) {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          email: 'real@example.test',
          currentPlan: 'free',
          eligible: true,
          preflight_token: 'pf_tok_123',
          pricing_version: 7,
        },
      }), { status: 200 })
    }
    if (u.includes('/cards?')) {
      return new Response(JSON.stringify({
        code: 0,
        data: { list: [{ id: 123, status: 'active', available_amount: 500 }] },
      }), { status: 200 })
    }
    if (u.endsWith('/gpt-direct/orders') && init?.method === 'POST') {
      createBody = JSON.parse(init.body)
      return new Response(JSON.stringify({
        code: 0,
        data: { id: 77889, status: 'queued', client_request_id: orderId },
      }), { status: 202 })
    }
    if (u.endsWith('/gpt-direct/orders/77889')) {
      pollCount++
      return new Response(JSON.stringify({
        code: 0,
        data: { order: { id: 77889, status: pollCount === 1 ? 'running' : 'completed' } },
      }), { status: 200 })
    }
    throw new Error('Unexpected URL: ' + u)
  }
  try {
    // Cross-user isolation: buyer 'b' cannot precheck buyer 'a's order.
    const hijack = await call(`orders/${orderId}/dc-precheck`, { credential: { mode: 'session', session: largeSession } }, 'b')
    assert.ok(hijack.error)

    // Preflight accepts >4KB Session and returns receipt + pricingVersion + currentPlan.
    const pre = await call(`orders/${orderId}/dc-precheck`, { credential: { mode: 'session', session: largeSession } })
    assert.equal(pre.precheck?.receipt, 'pf_tok_123')
    assert.equal(pre.precheck?.pricingVersion, 7)
    assert.equal(pre.precheck?.currentPlan, 'free')

    // Submit passes preflight_token & pricing_version to ZovoCard.
    const sub = await call(`orders/${orderId}/dc-actions`, {
      action: 'submit',
      customerConfirmedEmail: true,
      credential: { mode: 'session', session: largeSession },
      precheckReceipt: pre.precheck.receipt,
      pricingVersion: pre.precheck.pricingVersion,
    })
    assert.equal(sub.order?.status, 'processing')
    assert.equal(createBody?.preflight_token, 'pf_tok_123')
    assert.equal(createBody?.pricing_version, 7)
    assert.equal(createBody?.client_request_id, orderId)

    // Duplicate submit while running is rejected.
    const dup = await call(`orders/${orderId}/dc-actions`, {
      action: 'submit',
      customerConfirmedEmail: true,
      credential: { mode: 'session', session: largeSession },
    })
    assert.ok(dup.error)

    // First poll: still running; card remains locked.
    const check1 = await call(`orders/${orderId}/dc-actions`, { action: 'check' })
    assert.equal(check1.order?.status, 'processing')
    assert.equal((db.prepare('SELECT status FROM dc_cards').get() as any).status, 'locked')

    // Second poll: completed -> order success, dc_orders used, dc_cards used!
    const check2 = await call(`orders/${orderId}/dc-actions`, { action: 'check' })
    assert.equal(check2.order?.status, 'success')
    assert.equal((db.prepare('SELECT phase FROM dc_orders WHERE order_id=?').get(orderId) as any).phase, 'used')
    assert.equal((db.prepare('SELECT status FROM dc_cards WHERE order_id=?').get(orderId) as any).status, 'used')

    // Order timeline (order_events) must record the complete lifecycle: reserve -> precheck -> submit -> success!
    const timeline = (db.prepare('SELECT action, to_status FROM order_events WHERE order_id=? ORDER BY created_at ASC, rowid ASC').all(orderId) as Array<{ action: string; to_status: string }>)
    assert.deepEqual(
      timeline.map(e => `${e.action}:${e.to_status}`),
      ['dc-card-lock:session', 'dc-precheck:session', 'dc-submit:processing', 'dc-success:success'],
    )
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('direct recharge: transient submit error rolls back to ready for retry; synchronous terminal failure marks order failed (not stuck processing)', async () => {
  const { db, call } = await setup()
  const code = await insertCard(db, DC_CDK, 'zc-gpt-plus')
  const created = await call('orders', { plan: 'zc-gpt-plus', email: 'buyer@example.test', key: crypto.randomUUID(), cdk: code })
  const orderId = created.order.id as string

  const original = globalThis.fetch
  let attempt = 0
  ;(globalThis as any).fetch = async (url: any) => {
    if (String(url).includes('/cards?')) {
      return new Response(JSON.stringify({
        code: 0,
        data: { list: [{ id: 123, status: 'active', available_amount: 500 }] },
      }), { status: 200 })
    }
    attempt++
    if (attempt === 1) {
      return new Response(JSON.stringify({ code: 400, error_code: 'GPT_DIRECT_ORDER_REJECTED', msg: 'card busy' }), { status: 400 })
    }
    return new Response(JSON.stringify({ code: 0, data: { id: 99001, status: 'failed_precharge' } }), { status: 200 })
  }
  try {
    // 1st attempt: upstream error -> error surfaced with msg, phase rolled back to ready.
    const errRes = await call(`orders/${orderId}/dc-actions`, {
      action: 'submit',
      customerConfirmedEmail: true,
      credential: { mode: 'session', session: '{"user":{"email":"a@b.c"},"accessToken":"t"}' },
    })
    assert.match(String(errRes.error), /GPT_DIRECT_ORDER_REJECTED: card busy/)
    assert.equal((db.prepare('SELECT phase FROM dc_orders WHERE order_id=?').get(orderId) as any).phase, 'ready')

    // 2nd attempt: synchronous terminal failure -> order must be 'failed', NOT stuck in 'processing'.
    const failRes = await call(`orders/${orderId}/dc-actions`, {
      action: 'submit',
      customerConfirmedEmail: true,
      credential: { mode: 'session', session: '{"user":{"email":"a@b.c"},"accessToken":"t"}' },
    })
    assert.equal(failRes.order?.status, 'failed')
    assert.equal((db.prepare('SELECT phase FROM dc_orders WHERE order_id=?').get(orderId) as any).phase, 'returned')
    assert.equal((db.prepare('SELECT status FROM dc_cards WHERE order_id=?').get(orderId) as any).status, 'locked')
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('direct recharge: admin banning a locked card cancels its session order and blocks precheck/submit', async () => {
  const { db, env, call } = await setup()
  const code = await insertCard(db, DC_CDK, 'zc-gpt-plus')
  const created = await call('orders', { plan: 'zc-gpt-plus', email: 'buyer@example.test', key: crypto.randomUUID(), cdk: code })
  const orderId = created.order.id as string
  const cardRow = db.prepare('SELECT id FROM dc_cards WHERE order_id=?').get(orderId) as { id: string }

  // Enable admin dev bypass + real TOTP secret to invoke the real admin ban handler.
  const totpSecret = generateTotpSecret()
  ;(env as any).ADMIN_DEV_BYPASS = 'true'
  ;(env as any).ORDER_TESTING_ENABLED = 'true'
  ;(env as any).PUBLIC_SITE_ORIGIN = 'http://127.0.0.1:8796'
  ;(env as any).ADMIN_USERNAME = 'admin'
  ;(env as any).ADMIN_EMAIL = 'admin@example.test'
  ;(env as any).ADMIN_TOTP_SECRET = totpSecret
  const totp = await totpCode(totpSecret, Math.floor(Date.now() / 30000))
  const banRes = await commerce(new Request('http://127.0.0.1:8796/api/admin/dc-cards', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1:8796', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'set-state', state: 'banned', id: cardRow.id, totp }),
  }), env)
  assert.equal(banRes.status, 200)

  assert.equal((db.prepare('SELECT state FROM dc_cards WHERE id=?').get(cardRow.id) as any).state, 'banned')
  assert.equal((db.prepare('SELECT status,redemption_blocked,sms_card_state FROM orders WHERE id=?').get(orderId) as any).status, 'cancelled')
  assert.equal((db.prepare('SELECT phase,error_code FROM dc_orders WHERE order_id=?').get(orderId) as any).phase, 'returned')

  // Buyer can no longer precheck or submit on the voided card's order.
  const pre = await call(`orders/${orderId}/dc-precheck`, { credential: { mode: 'session', session: '{}' } })
  assert.match(String(pre.error), /作废/)
  const sub = await call(`orders/${orderId}/dc-actions`, {
    action: 'submit',
    customerConfirmedEmail: true,
    credential: { mode: 'session', session: '{}' },
  })
  assert.ok(sub.error)
  // Ciphertext is permanently wiped and a voided card can never be re-enabled.
  assert.equal((db.prepare('SELECT ciphertext FROM dc_cards WHERE id=?').get(cardRow.id) as any).ciphertext, null)
  const reenable = await commerce(new Request('http://127.0.0.1:8796/api/admin/dc-cards', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1:8796', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'set-state', state: 'enabled', id: cardRow.id, totp }),
  }), env)
  assert.equal(reenable.status, 409)
})

test('direct recharge: disable/enable syncs in real time to verify, redeem, and in-progress orders', async () => {
  const { db, env, call } = await setup()
  const code = await insertCard(db, DC_CDK, 'zc-gpt-plus')
  const cardRow = db.prepare('SELECT id FROM dc_cards').get() as { id: string }

  const totpSecret = generateTotpSecret()
  ;(env as any).ADMIN_DEV_BYPASS = 'true'
  ;(env as any).ORDER_TESTING_ENABLED = 'true'
  ;(env as any).PUBLIC_SITE_ORIGIN = 'http://127.0.0.1:8796'
  ;(env as any).ADMIN_USERNAME = 'admin'
  ;(env as any).ADMIN_EMAIL = 'admin@example.test'
  ;(env as any).ADMIN_TOTP_SECRET = totpSecret
  const adminSet = async (state: 'disabled' | 'enabled' | 'banned') => {
    db.prepare('DELETE FROM admin_totp_usage').run()
    const totp = await totpCode(totpSecret, Math.floor(Date.now() / 30000))
    return commerce(new Request('http://127.0.0.1:8796/api/admin/dc-cards', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:8796', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set-state', state, id: cardRow.id, totp }),
    }), env)
  }

  // 1. Disable unused card -> immediately blocked on verify & redeem.
  assert.equal((await adminSet('disabled')).status, 200)
  assert.ok((await call('dc-cards/verify', { code })).error)
  assert.ok((await call('orders', { plan: 'zc-gpt-plus', email: 'a@b.c', key: crypto.randomUUID(), cdk: code })).error)

  // 2. Re-enable card -> immediately usable again.
  assert.equal((await adminSet('enabled')).status, 200)
  assert.equal((await call('dc-cards/verify', { code })).ok, true)
  const created = await call('orders', { plan: 'zc-gpt-plus', email: 'a@b.c', key: crypto.randomUUID(), cdk: code })
  const orderId = created.order.id as string

  // 3. Disable while in-progress (locked) -> canSubmit becomes false, precheck/submit blocked.
  assert.equal((await adminSet('disabled')).status, 200)
  const pausedOrder = await call(`orders/${orderId}`)
  assert.equal(pausedOrder.order?.fulfillment?.canSubmit, false)
  assert.match(String((await call(`orders/${orderId}/dc-precheck`, { credential: { mode: 'session', session: '{}' } })).error), /暂停使用/)

  // 4. Re-enable while locked -> canSubmit returns to true!
  assert.equal((await adminSet('enabled')).status, 200)
  const resumedOrder = await call(`orders/${orderId}`)
  assert.equal(resumedOrder.order?.fulfillment?.canSubmit, true)
})

test('direct recharge: unlisted Go plan is hidden from public /api/catalog yet verifiable and redeemable via card', async () => {
  const { db, call } = await setup()
  const catalog = await call('catalog')
  assert.equal((catalog.plans as Array<{ id: string }>).some(p => p.id === 'zc-gpt-go'), false)
  // Public catalog must never leak real prices for direct-recharge or card-only plans.
  for (const p of (catalog.plans as Array<{ id: string; price_cents: number }>).filter(x => x.id.startsWith('zc-') || x.id === 'codex-sms-once')) {
    assert.equal(p.price_cents, 0, `leaked price_cents for ${p.id}`)
  }

  const goCode = await insertCard(db, 'GO01-GPTGO-' + 'B'.repeat(32), 'zc-gpt-go')
  const verified = await call('dc-cards/verify', { code: goCode })
  assert.equal(verified.ok, true)
  assert.equal(verified.plan, 'zc-gpt-go')
  assert.equal(verified.planName, 'Go')

  // Even when redeemed from the ChatGPT Plus storefront page, the card binds to Go.
  const orderRes = await call('orders', { plan: 'zc-gpt-plus', email: 'go@example.test', key: crypto.randomUUID(), cdk: goCode })
  assert.equal(orderRes.order?.plan, 'zc-gpt-go')
  assert.equal(orderRes.order?.planName, 'Go')
  // Public order response must also mask the retail price (while DB retains it for admin accounting).
  assert.equal(orderRes.order?.price, 0)
  assert.equal((db.prepare('SELECT price_cents FROM orders WHERE id=?').get(orderRes.order.id) as any).price_cents, 5900)
})

test('direct recharge: zero-decline guard blocks underfunded/blocked cards pre-order, rotates eligible cards, and never cascades retries on decline', async () => {
  const { db, env, call } = await setup()
  db.prepare(
    `INSERT INTO zovocard_settings(id,env,sandbox_card_id,production_card_id,updated_at)
     VALUES(1,'sandbox','101,102,103,104,105',NULL,?)
     ON CONFLICT(id) DO UPDATE SET sandbox_card_id=excluded.sandbox_card_id,updated_at=excluded.updated_at`,
  ).run(Date.now())

  const seenCardIds: number[] = []
  let mockCards = [
    { id: 101, vm_card_id: 'vc_101', status: 'active', available_amount: 50, currency: 'USD', last4: '1111' },
    { id: 102, vm_card_id: 'vc_102', status: 'active', available_amount: 25, currency: 'USD', last4: '2222' },
    { id: 103, vm_card_id: 'vc_103', status: 'frozen', available_amount: 100, currency: 'USD', last4: '3333' },
    { id: 104, vm_card_id: 'vc_104', status: 'active', available_amount: 12, currency: 'USD', last4: '4444' }, // < $20 for Plus!
    { id: 105, vm_card_id: 'vc_105', status: 'active', available_amount: 80, google_chatgpt_blocked: true, currency: 'USD', last4: '5555' },
  ]
  let failCard102Declined = false

  const orig = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/cards?')) {
      return new Response(JSON.stringify({
        code: 0,
        data: { list: mockCards, total: mockCards.length },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.endsWith('/gpt-direct/orders') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body)) as { card_id: number }
      seenCardIds.push(payload.card_id)
      if (failCard102Declined && payload.card_id === 102) {
        return new Response(JSON.stringify({ code: 400, error_code: 'CARD_DECLINED', msg: '卡片拒付' }), { status: 400 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: { id: 90000 + seenCardIds.length, status: 'processing' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
  }) as typeof fetch

  try {
    const submitNewOrder = async (suffix: string) => {
      const code = await insertCard(db, `RR${suffix}-GPTP-` + suffix.repeat(16), 'zc-gpt-plus')
      const created = await call('orders', { plan: 'zc-gpt-plus', email: `rr${suffix}@example.test`, key: crypto.randomUUID(), cdk: code })
      const orderId = created.order.id as string
      return {
        orderId,
        res: await call(`orders/${orderId}/dc-actions`, {
          action: 'submit',
          customerConfirmedEmail: true,
          credential: { mode: 'session', session: '{"accessToken":"tok"}' },
        }),
      }
    }

    // Order 1 -> cursor 0 -> card 101
    assert.equal((await submitNewOrder('A1')).res.order?.status, 'processing')
    // Order 2 -> cursor 1 -> card 102
    assert.equal((await submitNewOrder('B2')).res.order?.status, 'processing')
    // Order 3 -> cursor 2 -> skips 103 (frozen), 104 ($12 < $20), 105 (ChatGPT blocked) -> lands on 101!
    assert.equal((await submitNewOrder('C3')).res.order?.status, 'processing')
    assert.deepEqual(seenCardIds, [101, 102, 101])

    // Zero-decline guarantee #1: when selected card has insufficient balance ($12 < $17 for PH/PHP Plus),
    // block BEFORE ever calling POST /gpt-direct/orders (0 declines!).
    db.prepare("UPDATE zovocard_settings SET sandbox_card_id='104' WHERE id=1").run()
    seenCardIds.length = 0
    const blockedLow = await submitNewOrder('D4')
    assert.match(String(blockedLow.res.error), /余额不足.*PH\/PHP.*\$17.*避免拒付/)
    assert.equal(seenCardIds.length, 0)

    // Zero-decline guarantee #2: ChatGPT-blocked card is intercepted pre-order (0 declines!).
    db.prepare("UPDATE zovocard_settings SET sandbox_card_id='105' WHERE id=1").run()
    const blockedGpt = await submitNewOrder('E5')
    assert.match(String(blockedGpt.res.error), /限制用于 ChatGPT.*避免拒付/)
    assert.equal(seenCardIds.length, 0)

    // Zero-decline guarantee #3: if a card still fails on POST /gpt-direct/orders,
    // NEVER cascade a retry to a second card!
    db.prepare("UPDATE zovocard_settings SET sandbox_card_id='102,101', sandbox_card_cursor=0 WHERE id=1").run()
    failCard102Declined = true
    const declined = await submitNewOrder('F6')
    assert.match(String(declined.res.error), /CARD_DECLINED/)
    assert.deepEqual(seenCardIds, [102])
  } finally {
    globalThis.fetch = orig
  }
})

test('admin zovocard API: saves multiple card IDs and lists cards via action=cards', async () => {
  const { env } = await setup()
  ;(env as any).ADMIN_DEV_BYPASS = 'true'
  ;(env as any).ORDER_TESTING_ENABLED = 'true'
  ;(env as any).PUBLIC_SITE_ORIGIN = 'http://127.0.0.1:8796'

  const saveRes = await commerce(new Request('http://127.0.0.1:8796/api/admin/zovocard/status', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1:8796', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save-card', env: 'sandbox', cardId: '101, vc_two，101 103' }),
  }), env)
  assert.equal(saveRes.status, 200)
  const saved = await saveRes.json() as any
  assert.equal(saved.sandboxCardId, '101,vc_two,103')
  assert.deepEqual(saved.sandboxCardIds, ['101', 'vc_two', '103'])

  const orig = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    assert.ok(url.includes('/cards?page=1&page_size=100'))
    return new Response(JSON.stringify({
      code: 0,
      data: {
        list: [
          { id: 101, vm_card_id: 'vc_one', status: 'active', available_amount: 88.5, currency: 'USD', card_number: '4111****1234', remark: '主卡' },
          { id: 102, vm_card_id: 'vc_two', status: 'frozen', available_amount: 10, currency: 'USD', last4: '5678' },
        ],
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  try {
    const cardsRes = await commerce(new Request('http://127.0.0.1:8796/api/admin/zovocard/status', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:8796', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cards', env: 'sandbox' }),
    }), env)
    assert.equal(cardsRes.status, 200)
    const body = await cardsRes.json() as any
    assert.equal(body.cards.length, 2)
    assert.deepEqual(body.cards[0], {
      id: 101, vmCardId: 'vc_one', label: '主卡', last4: '1234', currency: 'USD', balance: 88.5, status: 'active', active: true,
    })
    assert.equal(body.cards[1].active, false)
  } finally {
    globalThis.fetch = orig
  }
})

test('direct recharge: per-card payment region binds at mint time, routes preflight/orders, and uses region-aware zero-decline threshold', async () => {
  const { db, env, call } = await setup()
  const totpSecret = generateTotpSecret()
  ;(env as any).ADMIN_DEV_BYPASS = 'true'
  ;(env as any).ORDER_TESTING_ENABLED = 'true'
  ;(env as any).PUBLIC_SITE_ORIGIN = 'http://127.0.0.1:8796'
  ;(env as any).ADMIN_USERNAME = 'admin'
  ;(env as any).ADMIN_EMAIL = 'admin@example.test'
  ;(env as any).ADMIN_TOTP_SECRET = totpSecret

  const mint = async (plan: string, paymentCountry: string) => {
    db.prepare('DELETE FROM admin_totp_usage').run()
    const totp = await totpCode(totpSecret, Math.floor(Date.now() / 30000))
    const res = await commerce(new Request('http://127.0.0.1:8796/api/admin/dc-cards', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:8796', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate', plan, paymentCountry, count: 1, days: 30, prefix: '', totp }),
    }), env)
    assert.equal(res.status, 200)
    return ((await res.json()) as { codes: string[] }).codes[0]
  }

  // 1. Mint a PH Plus card and a US Plus card; verify list returns their bound regions.
  const phCode = await mint('zc-gpt-plus', 'PH')
  const usCode = await mint('zc-gpt-plus', 'US')
  const egCode = await mint('zc-gpt-plus', 'EG')
  const listRes = await commerce(new Request('http://127.0.0.1:8796/api/admin/dc-cards?status=available', {
    headers: { Origin: 'http://127.0.0.1:8796' },
  }), env)
  const listed = (await listRes.json()) as any
  assert.ok(Array.isArray(listed.regions?.gpt) && listed.regions.gpt.some((r: any) => r.country === 'EG' && r.currency === 'EGP'))
  assert.ok(Array.isArray(listed.regions?.grok) && listed.regions.grok.some((r: any) => r.country === 'HK' && r.currency === 'USD'))
  const countries = listed.cards.map((c: any) => `${c.paymentCountry}/${c.paymentCurrency}`)
  assert.ok(countries.includes('PH/PHP') && countries.includes('US/USD') && countries.includes('EG/EGP'))

  // 2. With a $18 card: PH/PHP Plus ($17 floor) & EG/EGP Plus ($15 floor) succeed and forward exact country/currency;
  //    US/USD Plus ($20 floor) is blocked BEFORE calling POST /gpt-direct/orders!
  const seenPayments: Array<{ path: string; country: string; currency: string }> = []
  const orig = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/cards?')) {
      return new Response(JSON.stringify({ code: 0, data: { list: [{ id: 123, status: 'active', available_amount: 18 }] } }), { status: 200 })
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {}
    if (url.endsWith('/gpt-direct/preflight')) {
      seenPayments.push({ path: 'preflight', country: payload.payment_country, currency: payload.payment_currency })
      return new Response(JSON.stringify({ code: 0, data: { eligible: true, preflight_token: 'pf_r', pricing_version: 1 } }), { status: 200 })
    }
    if (url.endsWith('/gpt-direct/orders')) {
      seenPayments.push({ path: 'orders', country: payload.payment_country, currency: payload.payment_currency })
      return new Response(JSON.stringify({ code: 0, data: { id: 88000 + seenPayments.length, status: 'processing' } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
  }) as typeof fetch

  try {
    // PH card ($18 >= $17) -> succeeds with PH/PHP
    const phOrder = (await call('orders', { plan: 'zc-gpt-plus', email: 'ph@test.local', key: crypto.randomUUID(), cdk: phCode })).order.id as string
    await call(`orders/${phOrder}/dc-precheck`, { credential: { mode: 'session', session: '{"accessToken":"t"}' } })
    const phSub = await call(`orders/${phOrder}/dc-actions`, { action: 'submit', customerConfirmedEmail: true, credential: { mode: 'session', session: '{"accessToken":"t"}' } })
    assert.equal(phSub.order?.status, 'processing')

    // EG card ($18 >= $15) -> succeeds with EG/EGP
    const egOrder = (await call('orders', { plan: 'zc-gpt-plus', email: 'eg@test.local', key: crypto.randomUUID(), cdk: egCode })).order.id as string
    await call(`orders/${egOrder}/dc-precheck`, { credential: { mode: 'session', session: '{"accessToken":"t"}' } })
    const egSub = await call(`orders/${egOrder}/dc-actions`, { action: 'submit', customerConfirmedEmail: true, credential: { mode: 'session', session: '{"accessToken":"t"}' } })
    assert.equal(egSub.order?.status, 'processing')

    // US card ($18 < $20) -> blocked BEFORE calling /gpt-direct/orders!
    const usOrder = (await call('orders', { plan: 'zc-gpt-plus', email: 'us@test.local', key: crypto.randomUUID(), cdk: usCode })).order.id as string
    const usSub = await call(`orders/${usOrder}/dc-actions`, { action: 'submit', customerConfirmedEmail: true, credential: { mode: 'session', session: '{"accessToken":"t"}' } })
    assert.match(String(usSub.error), /余额不足.*US\/USD.*\$20.*避免拒付/)

    assert.deepEqual(seenPayments, [
      { path: 'preflight', country: 'PH', currency: 'PHP' },
      { path: 'orders', country: 'PH', currency: 'PHP' },
      { path: 'preflight', country: 'EG', currency: 'EGP' },
      { path: 'orders', country: 'EG', currency: 'EGP' },
    ])
  } finally {
    globalThis.fetch = orig
  }
})

test('admin dc-cards: generate, reveal, disable/enable, and ban work without TOTP for authenticated admin, log audit, and reject unauthenticated/non-admin callers', async () => {
  const { db, env } = await setup()
  const totpSecret = generateTotpSecret()
  ;(env as any).ADMIN_DEV_BYPASS = 'false'
  ;(env as any).ORDER_TESTING_ENABLED = 'false'
  ;(env as any).PUBLIC_SITE_ORIGIN = 'https://admin.example.test'
  ;(env as any).ADMIN_USERNAME = 'admin'
  ;(env as any).ADMIN_EMAIL = 'admin@example.test'
  ;(env as any).ADMIN_TOTP_SECRET = totpSecret

  // Perform a real admin login (with email code + TOTP) to verify admin login
  // STILL requires TOTP and to obtain a genuine session cookie.
  const loginRes = await commerce(new Request('https://admin.example.test/api/admin/login', {
    method: 'POST',
    headers: { Origin: 'https://admin.example.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'admin',
      code: await totpCode(totpSecret, Math.floor(Date.now() / 30000)),
      ...(await seedAdminEmailCode(db, env)),
    }),
  }), env)
  assert.equal(loginRes.status, 200)
  const adminCookie = loginRes.headers.get('Set-Cookie')!.split(';')[0]
  const nonAdminCookie = '__Host-buyer=' + 'a'.repeat(64)

  const post = (body: unknown, cookie?: string) => commerce(new Request('https://admin.example.test/api/admin/dc-cards', {
    method: 'POST',
    headers: {
      Origin: 'https://admin.example.test',
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  }), env)

  // 1. Unauthenticated and non-admin callers must be rejected with 401.
  assert.equal((await post({ action: 'generate', plan: 'zc-gpt-plus', count: 1, days: 30, prefix: '' })).status, 401)
  assert.equal((await post({ action: 'generate', plan: 'zc-gpt-plus', count: 1, days: 30, prefix: '' }, nonAdminCookie)).status, 401)

  // 2. Authenticated admin: generate WITHOUT totp succeeds.
  const genRes = await post({ action: 'generate', plan: 'zc-gpt-plus', paymentCountry: 'PH', count: 1, days: 30, prefix: 'NOTP' }, adminCookie)
  assert.equal(genRes.status, 200)
  const { codes } = (await genRes.json()) as { codes: string[] }
  assert.equal(codes.length, 1)
  const cardRow = db.prepare('SELECT id FROM dc_cards').get() as { id: string }

  // 3. Reveal WITHOUT totp succeeds (and unauthenticated reveal is still rejected).
  assert.equal((await post({ action: 'reveal', id: cardRow.id })).status, 401)
  const revRes = await post({ action: 'reveal', id: cardRow.id }, adminCookie)
  assert.equal(revRes.status, 200)
  assert.equal(((await revRes.json()) as { code: string }).code, codes[0])

  // 4. Disable, re-enable, and permanently ban WITHOUT totp all succeed (unauthenticated rejected).
  assert.equal((await post({ action: 'set-state', state: 'disabled', id: cardRow.id }, nonAdminCookie)).status, 401)
  assert.equal((await post({ action: 'set-state', state: 'disabled', id: cardRow.id }, adminCookie)).status, 200)
  assert.equal((await post({ action: 'set-state', state: 'enabled', id: cardRow.id }, adminCookie)).status, 200)
  assert.equal((await post({ action: 'set-state', state: 'banned', id: cardRow.id }, adminCookie)).status, 200)

  // 5. All 5 operations must be recorded in admin_audit.
  const auditActions = (db.prepare("SELECT action FROM admin_audit WHERE action LIKE 'dc-card-%' ORDER BY rowid ASC").all() as Array<{ action: string }>).map(r => r.action)
  assert.deepEqual(auditActions, ['dc-card-generate', 'dc-card-reveal', 'dc-card-disable', 'dc-card-enable', 'dc-card-ban'])
})
