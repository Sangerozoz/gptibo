import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { commerce } from '../worker/commerce.ts'
import { hash, type Env } from '../worker/platform.ts'
import { DC_PLANS, dcPayment, dcPlanRoute } from '../worker/dc-cards.ts'
import { reconcileDc } from '../worker/dc.ts'
import { PRODUCTION_BASE, SANDBOX_BASE, balance, zovoAuth } from '../worker/zovocard/client.ts'
import { generateTotpSecret } from '../worker/totp.ts'

const CARD_KEY = '1'.repeat(64)
const MASTER_KEY = '2'.repeat(64)

async function sealSecret(masterHex: string, plaintext: string, aad: string) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(masterHex.match(/../g)!, x => parseInt(x, 16)),
    'AES-GCM',
    false,
    ['encrypt'],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(plaintext)),
  )
  return Buffer.concat([Buffer.from(iv), Buffer.from(cipher)]).toString('base64')
}

async function setup(options: { zovoEnv?: 'sandbox' | 'production'; smsCardOnly?: boolean } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = OFF')
  for (const file of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync('migrations/' + file, 'utf8'))
  }
  db.exec('PRAGMA foreign_keys = ON')

  const sandboxCipher = await sealSecret(MASTER_KEY, 'sk_sandbox_secret_999', JSON.stringify(['zovo-sbx', SANDBOX_BASE]))
  const prodCipher = await sealSecret(MASTER_KEY, 'sk_prod_secret_888', JSON.stringify(['zovo-prod', PRODUCTION_BASE]))
  db.prepare('INSERT INTO api_channels(id,name,base,ciphertext) VALUES(?,?,?,?)').run('zovo-sbx', 'ZovoCard 沙盒', SANDBOX_BASE, sandboxCipher)
  db.prepare('INSERT INTO api_channels(id,name,base,ciphertext) VALUES(?,?,?,?)').run('zovo-prod', 'ZovoCard 生产', PRODUCTION_BASE, prodCipher)

  const totpSecret = generateTotpSecret()
  const env = {
    SMS_CARD_ONLY: options.smsCardOnly === false ? 'false' : 'true',
    SMS_MAX_PRICE: '20',
    SMS_DAILY_LIMIT: '5',
    SMS_CARD_KEY: CARD_KEY,
    CHANNEL_MASTER_KEY: MASTER_KEY,
    ZOVO_ENV: options.zovoEnv ?? 'sandbox',
    ZOVO_CARD_ID: '1001',
    ZOVO_RELAY_URL: 'https://zovo-relay.opensun.store',
    ZOVO_RELAY_TOKEN: 'relay-secret-token-1234567890',
    CHANNEL_BASES: `${SANDBOX_BASE},${PRODUCTION_BASE}`,
    ADMIN_USERNAME: 'admin',
    ADMIN_EMAIL: 'admin@opensun.store',
    ADMIN_TOTP_SECRET: totpSecret,
    PUBLIC_SITE_ORIGIN: 'https://shop.opensun.store',
    INTEREST_LIMITER: { limit: async () => ({ success: true }) },
    INTEREST_DB: {
      prepare(sql: string) {
        const st = db.prepare(sql)
        function bind(...args: any[]) {
          return {
            bind,
            first: async () => st.get(...args),
            run: async () => st.run(...args),
            all: async () => ({ results: st.all(...args) }),
          }
        }
        return bind()
      },
      batch: async (items: any[]) => { for (const i of items) await i.run() },
    },
  } as unknown as Env

  async function req(
    path: string,
    opts: { method?: 'GET' | 'POST'; data?: object; user?: string; ip?: string; origin?: string } = {},
  ) {
    const origin = opts.origin ?? 'https://shop.opensun.store'
    const method = opts.method ?? (opts.data ? 'POST' : 'GET')
    const r = await commerce(new Request(`${origin}/api/${path}`, {
      method,
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': opts.ip ?? '198.51.100.10',
        Cookie: '__Host-ymx_buyer=' + (opts.user ?? 'a').repeat(64),
      },
      body: opts.data ? JSON.stringify(opts.data) : undefined,
    }), env)
    return { status: r.status, body: (await r.json()) as any }
  }

  async function insertCard(code: string, plan: string, overrides: { expiresAt?: number; state?: string; status?: string } = {}) {
    const id = crypto.randomUUID()
    const ciphertext = await sealSecret(CARD_KEY, code, id)
    db.prepare(
      'INSERT INTO dc_cards(id,digest,suffix,prefix,plan,ciphertext,created_at,expires_at,state,status) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      await hash(code),
      code.slice(-6),
      code.slice(0, 4),
      plan,
      ciphertext,
      Date.now(),
      overrides.expiresAt ?? Date.now() + 86400000,
      overrides.state ?? 'enabled',
      overrides.status ?? 'available',
    )
    return { id, code }
  }

  return { db, env, req, insertCard, totpSecret }
}

test('security: card ciphertext AAD tamper & hash-only replay are rejected', async () => {
  const { db, req, insertCard } = await setup()
  const c1 = await insertCard('SEC1-GPTPLUS-' + 'A'.repeat(32), 'zc-gpt-plus')
  const c2 = await insertCard('SEC2-GPTPLUS-' + 'B'.repeat(32), 'zc-gpt-plus')

  // Swap ciphertext from c2 into c1 (AAD mismatch on card.id must fail decryption).
  const c2Cipher = (db.prepare('SELECT ciphertext FROM dc_cards WHERE id=?').get(c2.id) as any).ciphertext
  db.prepare('UPDATE dc_cards SET ciphertext=? WHERE id=?').run(c2Cipher, c1.id)
  const tampered = await req('dc-cards/verify', { data: { code: c1.code } })
  assert.equal(tampered.status, 409)
  assert.ok(tampered.body.error)

  // Wiped ciphertext (null) cannot be verified even if digest matches.
  db.prepare('UPDATE dc_cards SET ciphertext=NULL WHERE id=?').run(c2.id)
  const wiped = await req('dc-cards/verify', { data: { code: c2.code } })
  assert.equal(wiped.status, 409)
})

test('security: anti-enumeration, burst limit (10/5m), and production admin auth cannot be bypassed', async () => {
  const { db, env, req, insertCard } = await setup()
  const active = await insertCard('ENUM-GPTPLUS-' + '1'.repeat(32), 'zc-gpt-plus')
  const disabled = await insertCard('ENUM-GPTPLUS-' + '2'.repeat(32), 'zc-gpt-plus', { state: 'disabled' })
  const banned = await insertCard('ENUM-GPTPLUS-' + '3'.repeat(32), 'zc-gpt-plus', { state: 'banned' })
  const expired = await insertCard('ENUM-GPTPLUS-' + '4'.repeat(32), 'zc-gpt-plus', { expiresAt: Date.now() - 1000 })
  const used = await insertCard('ENUM-GPTPLUS-' + '5'.repeat(32), 'zc-gpt-plus')
  const usedOrder = await req('orders', { data: { plan: 'zc-gpt-plus', email: 'used@example.test', key: crypto.randomUUID(), cdk: used.code }, ip: '198.51.100.40' })
  assert.equal(usedOrder.status, 200)
  db.prepare("UPDATE dc_cards SET status='used' WHERE id=?").run(used.id)

  // Every unusable card state must return the exact same error (no enumeration).
  const errors = new Set<string>()
  for (const [idx, code] of [disabled.code, banned.code, expired.code, used.code, 'NONEXISTENT-CODE-0000'].entries()) {
    const r = await req('dc-cards/verify', { data: { code }, ip: `198.51.100.${50 + idx}` })
    assert.equal(r.status, 409)
    errors.add(r.body.error)
  }
  assert.equal(errors.size, 1, `Expected uniform error, got: ${[...errors].join(' | ')}`)

  // Burst limit: >10 verify calls in 5 min from same IP triggers 429 even for valid codes.
  for (let i = 0; i < 10; i++) {
    const ok = await req('dc-cards/verify', { data: { code: active.code }, ip: '198.51.100.88' })
    assert.equal(ok.status, 200)
  }
  const burstBlocked = await req('dc-cards/verify', { data: { code: active.code }, ip: '198.51.100.88' })
  assert.equal(burstBlocked.status, 429)

  // Production host MUST ignore ADMIN_DEV_BYPASS even if accidentally set!
  ;(env as any).ADMIN_DEV_BYPASS = 'true'
  ;(env as any).ORDER_TESTING_ENABLED = 'true'
  const unauthCards = await req('admin/dc-cards', { method: 'GET', origin: 'https://shop.opensun.store' })
  assert.equal(unauthCards.status, 401)
  const unauthZovo = await req('admin/zovocard/status', { data: { action: 'status' }, origin: 'https://shop.opensun.store' })
  assert.equal(unauthZovo.status, 401)

  // Partner checkout is rejected for direct-recharge card redemption.
  const partnerAttempt = await req('orders', {
    data: { plan: 'zc-gpt-plus', email: 'buyer@example.test', key: crypto.randomUUID(), cdk: active.code, partner: 'demo-shop' },
  })
  assert.equal(partnerAttempt.status, 409)
})

test('security: public APIs never leak prices, secrets, tokens, or supplier card_id', async () => {
  const { env, req, insertCard } = await setup({ smsCardOnly: false })
  const catalog = await req('catalog', { method: 'GET' })
  assert.equal(catalog.status, 200)
  for (const p of (catalog.body.plans as Array<{ id: string; price_cents: number }>)) {
    assert.notEqual(p.id, 'zc-gpt-go', 'Hidden Go plan must never appear in public catalog')
    if (p.id.startsWith('zc-')) {
      assert.equal(p.price_cents, 0, `Public catalog leaked price_cents for ${p.id}`)
    }
  }

  const card = await insertCard('LEAK-GPTPLUS-' + 'C'.repeat(32), 'zc-gpt-plus')
  const created = await req('orders', {
    data: { plan: 'zc-gpt-plus', email: 'buyer@example.test', key: crypto.randomUUID(), cdk: card.code },
  })
  assert.equal(created.status, 200)
  assert.equal(created.body.order.price, 0)
  const serialized = JSON.stringify(created.body)
  assert.equal(serialized.includes('1001'), false)
  assert.equal(serialized.includes('sk_sandbox_secret_999'), false)
  assert.equal(serialized.includes('relay-secret-token'), false)

  // Upstream response echoing API key must be scrubbed.
  const auth = await zovoAuth(env, 'zovo-sbx', SANDBOX_BASE)
  const original = globalThis.fetch
  ;(globalThis as any).fetch = async () => new Response(`error with ${auth.key} leaked`, { status: 500 })
  try {
    await assert.rejects(() => balance(auth), /渠道返回内容异常/)
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('business logic: all 15 DC_PLANS route to exact ZovoCard product/tier and PH/PHP vs US/USD payment', () => {
  assert.equal(DC_PLANS.length, 15)
  for (const p of DC_PLANS) {
    const route = dcPlanRoute(p.id)
    const pay = dcPayment(p.id)
    if (p.id.startsWith('zc-grok-')) {
      assert.equal(route.product, 'grok')
      assert.deepEqual(pay, { country: 'US', currency: 'USD' })
    } else {
      assert.equal(route.product, 'gpt')
      assert.deepEqual(pay, { country: 'PH', currency: 'PHP' })
    }
  }
  assert.equal(dcPlanRoute('zc-gpt-go').tier, 'go')
  assert.equal(dcPlanRoute('zc-gpt-pro50x').tier, 'pro_50x')
  assert.equal(dcPlanRoute('zc-gpt-credit25000').tier, 'credit25000')
  assert.equal(dcPlanRoute('zc-grok-ultra').tier, 'ultra_monthly')
})

test('business logic: disabled plan or unlisted product blocks both /verify and /orders', async () => {
  const { db, req, insertCard } = await setup()
  const card = await insertCard('DIS1-GPTPLUS-' + 'D'.repeat(32), 'zc-gpt-plus')

  db.prepare("UPDATE catalog_plans SET enabled=0 WHERE id='zc-gpt-plus'").run()
  assert.equal((await req('dc-cards/verify', { data: { code: card.code } })).status, 409)
  assert.equal((await req('orders', { data: { plan: 'zc-gpt-plus', email: 'a@b.c', key: crypto.randomUUID(), cdk: card.code } })).status, 409)

  // Re-enable plan, unlist parent product -> still blocked.
  db.prepare("UPDATE catalog_plans SET enabled=1 WHERE id='zc-gpt-plus'").run()
  db.prepare("UPDATE direct_products SET listed=0 WHERE id='chatgpt'").run()
  assert.equal((await req('dc-cards/verify', { data: { code: card.code } })).status, 409)
  assert.equal((await req('orders', { data: { plan: 'zc-gpt-plus', email: 'a@b.c', key: crypto.randomUUID(), cdk: card.code } })).status, 409)
})

test('production switch: production env routes via /prod relay prefix, isolates prod key, and fails closed on missing config', async () => {
  const { db, env, req, insertCard } = await setup({ zovoEnv: 'production' })
  // Cross-environment channel mismatch must fail closed.
  await assert.rejects(() => zovoAuth(env, 'zovo-sbx', PRODUCTION_BASE), /环境与当前配置不一致/)

  // Non-HTTPS relay must fail closed.
  env.ZOVO_RELAY_URL = 'http://zovo-relay.opensun.store'
  await assert.rejects(() => zovoAuth(env, 'zovo-prod', PRODUCTION_BASE), /中转地址配置无效/)
  env.ZOVO_RELAY_URL = 'https://zovo-relay.opensun.store'

  const card = await insertCard('PROD-GROKULT-' + 'E'.repeat(32), 'zc-grok-ultra')
  const created = await req('orders', {
    data: { plan: 'zc-grok-ultra', email: 'vip@example.test', key: crypto.randomUUID(), cdk: card.code },
  })
  const orderId = created.body.order.id as string

  const seen: Array<{ url: string; key: string | null; relayToken: string | null; body: any }> = []
  const original = globalThis.fetch
  ;(globalThis as any).fetch = async (url: any, init: any) => {
    const h = new Headers(init?.headers)
    seen.push({
      url: String(url),
      key: h.get('X-API-Key'),
      relayToken: h.get('X-Relay-Token'),
      body: init?.body ? JSON.parse(init.body) : null,
    })
    if (String(url).includes('/cards?')) {
      return new Response(JSON.stringify({ code: 0, data: { list: [{ id: 1001, status: 'active', available_amount: 500 }] } }), { status: 200 })
    }
    if (String(url).endsWith('/gpt-direct/orders')) {
      return new Response(JSON.stringify({ code: 0, data: { id: 60001, status: 'completed' } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 0, data: { eligible: true, preflight_token: 'pf_prod_1', pricing_version: 2 } }), { status: 200 })
  }
  try {
    const pre = await req(`orders/${orderId}/dc-precheck`, {
      data: { credential: { mode: 'session', session: 'grok_sso_cookie_value' } },
    })
    assert.equal(pre.status, 200)
    const sub = await req(`orders/${orderId}/dc-actions`, {
      data: {
        action: 'submit',
        customerConfirmedEmail: true,
        credential: { mode: 'session', session: 'grok_sso_cookie_value' },
        precheckReceipt: pre.body.precheck.receipt,
        pricingVersion: pre.body.precheck.pricingVersion,
      },
    })
    assert.equal(sub.status, 200)
    assert.equal(sub.body.order.status, 'success')
    assert.equal((db.prepare('SELECT status FROM dc_cards WHERE order_id=?').get(orderId) as any).status, 'used')

    // Verify BOTH calls went through /prod/ prefix with production API key & US/USD for Grok!
    assert.equal(seen[0].url, 'https://zovo-relay.opensun.store/prod/openapi/v1/gpt-direct/preflight')
    assert.equal(seen[0].key, 'sk_prod_secret_888')
    assert.equal(seen[0].relayToken, 'relay-secret-token-1234567890')
    assert.equal(seen[0].body.product, 'grok')
    assert.equal(seen[0].body.plan, 'ultra_monthly')
    assert.equal(seen[0].body.payment_country, 'US')
    assert.equal(seen[0].body.payment_currency, 'USD')

    assert.equal(seen[1].url, 'https://zovo-relay.opensun.store/prod/openapi/v1/cards?page=1&page_size=100')
    assert.equal(seen[1].key, 'sk_prod_secret_888')

    assert.equal(seen[2].url, 'https://zovo-relay.opensun.store/prod/openapi/v1/gpt-direct/orders')
    assert.equal(seen[2].key, 'sk_prod_secret_888')
    assert.equal(seen[2].body.card_id, 1001)
    assert.equal(seen[2].body.preflight_token, 'pf_prod_1')
    assert.equal(seen[2].body.pricing_version, 2)
  } finally {
    ;(globalThis as any).fetch = original
  }
})

test('reconciliation: cron recovers crashed submitting row to ready and finalizes running order + marks card used', async () => {
  const { db, env, req, insertCard } = await setup({ zovoEnv: 'production' })
  // Order 1: crashed mid-submit (submitting with no supplier_order_id and expired lease).
  const c1 = await insertCard('REC1-GPTPLUS-' + 'F'.repeat(32), 'zc-gpt-plus')
  const o1 = (await req('orders', { data: { plan: 'zc-gpt-plus', email: 'r1@example.test', key: crypto.randomUUID(), cdk: c1.code } })).body.order.id as string
  db.prepare("UPDATE dc_orders SET phase='submitting',supplier_order_id=NULL,lease_until=? WHERE order_id=?").run(Date.now() - 1000, o1)

  // Order 2: running order whose supplier order completed asynchronously.
  const c2 = await insertCard('REC2-GPTPLUS-' + '9'.repeat(32), 'zc-gpt-plus')
  const o2 = (await req('orders', { data: { plan: 'zc-gpt-plus', email: 'r2@example.test', key: crypto.randomUUID(), cdk: c2.code } })).body.order.id as string
  db.prepare("UPDATE dc_orders SET phase='running',supplier_order_id='70002',supplier_status='queued',lease_until=? WHERE order_id=?").run(Date.now() - 1000, o2)
  db.prepare("UPDATE orders SET status='processing' WHERE id=?").run(o2)

  const original = globalThis.fetch
  ;(globalThis as any).fetch = async (url: any) => {
    assert.equal(String(url), 'https://zovo-relay.opensun.store/prod/openapi/v1/gpt-direct/orders/70002')
    return new Response(JSON.stringify({ code: 0, data: { order: { id: 70002, status: 'completed' } } }), { status: 200 })
  }
  try {
    await reconcileDc(env)
    assert.equal((db.prepare('SELECT phase FROM dc_orders WHERE order_id=?').get(o1) as any).phase, 'ready')
    assert.equal((db.prepare('SELECT phase FROM dc_orders WHERE order_id=?').get(o2) as any).phase, 'used')
    assert.equal((db.prepare('SELECT status FROM orders WHERE id=?').get(o2) as any).status, 'success')
    assert.equal((db.prepare('SELECT status FROM dc_cards WHERE order_id=?').get(o2) as any).status, 'used')
  } finally {
    ;(globalThis as any).fetch = original
  }
})
