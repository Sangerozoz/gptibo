import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { commerce } from '../worker/commerce.ts'
import { hash, type Env } from '../worker/platform.ts'
import { reconcileCards } from '../worker/redeem.ts'

async function setup() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations')
    .filter((f) => f.endsWith('.sql'))
    .sort())
    db.exec(readFileSync('migrations/' + file, 'utf8'))
  const cdk = 'SMS-MX-' + 'A'.repeat(32)
  db.prepare(
    "INSERT INTO sms_cards(id,digest,suffix,country,created_at) VALUES('card',?,'AAAAAA','MX',?)",
  ).run(await hash(cdk), Date.now())
  const env = {
    SMS_CARD_ONLY: 'true',
    SMS_MAX_PRICE: '20',
    SMS_DAILY_LIMIT: '5',
    FIVESIM_API_TOKEN: 'test',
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
      batch: async (items: any[]) => Promise.all(items.map((i) => i.run())),
    },
  } as unknown as Env
  async function call(path: string, data?: object, user = 'a') {
    const r = await commerce(
      new Request('https://test.invalid/api/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          Origin: 'https://test.invalid',
          'Content-Type': 'application/json',
          Cookie: '__Host-ymx_buyer=' + user.repeat(64),
        },
        body: JSON.stringify(data),
      }),
      env,
    )
    return (await r.json()) as any
  }
  const create = (extra = {}, user = 'a') =>
    call(
      'orders',
      {
        plan: 'codex-sms-once',
        email: 'test@example.org',
        key: crypto.randomUUID(),
        cdk,
        ...extra,
      },
      user,
    )
  const action = (id: string, action: string) =>
    call('orders/' + id + '/card-actions', { action })
  return { db, env, call, create, action }
}
const order = {
  id: 123,
  phone: '+521234567890',
  product: 'openai',
  price: 10,
  status: 'PENDING',
  expires: '2027-01-01T00:00:00Z',
  sms: null,
  country: 'mexico',
}
const received = {
  ...order,
  status: 'RECEIVED',
  sms: [{ code: '765432', text: 'test', date: 'today', sender: 'test' }],
}
test('store card checkout: no payment, no auto-buy, owner isolation, single purchase and delivery', async (t) => {
  const { env, call, create, action, db } = await setup()
  let buys = 0
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.includes('/buy/') ? (buys++, order) : received),
  )
  const catalog = await call('catalog')
  assert.deepEqual(
    catalog.plans.filter((p: any) => p.enabled).map((p: any) => p.id),
    ['codex-sms-once', 'zc-gpt-plus', 'zc-gpt-pro5x', 'zc-gpt-pro20x', 'zc-grok-premium', 'zc-grok-super', 'zc-grok-ultra'],
  )
  assert.ok((await create({ plan: 'plus' })).error)
  const result = await create()
  assert.equal(result.order?.cardPhase, 'ready', JSON.stringify(result))
  const id = result.order.id
  assert.equal((await create()).order.id, id)
  assert.ok((await create({}, 'b')).error)
  assert.ok((await create({ email: 'another@example.org' })).error)
  assert.ok((await call('orders/' + id + '/payment', {})).error)
  assert.equal(buys, 0)
  await Promise.all([action(id, 'acquire-phone'), action(id, 'acquire-phone')])
  assert.equal((await create()).order.smsPhone, order.phone)
  assert.equal(buys, 1)
  db.exec('UPDATE orders SET card_checked=0')
  await reconcileCards(env)
  assert.equal((await call('orders')).orders[0].cardCode, '765432')
  assert.equal(db.prepare('SELECT status FROM sms_cards').get()?.status, 'used')
  assert.equal((await create()).order.paymentStatus, 'unpaid')
  db.exec('UPDATE orders SET updated_at=0')
  await reconcileCards(env)
  assert.equal((await create()).order.cardCode, undefined)
})
test('cancel before and after allocation releases card only after confirmation', async (t) => {
  const { create, action, db } = await setup()
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json({
      ...order,
      status: url.includes('/cancel/') ? 'CANCELED' : 'PENDING',
    }),
  )
  const first = (await create()).order
  assert.equal(
    (await action(first.id, 'cancel-sms')).order.cardPhase,
    'returned',
  )
  const second = (await create()).order
  assert.notEqual(second.id, first.id)
  await action(second.id, 'acquire-phone')
  db.exec('UPDATE orders SET card_checked=0')
  assert.equal(
    (await action(second.id, 'cancel-sms')).order.cardPhase,
    'returned',
  )
  assert.equal(
    db.prepare('SELECT status FROM sms_cards').get()?.status,
    'available',
  )
})
test('uncertain purchase stays locked across retries', async (t) => {
  const { create, action } = await setup()
  const request = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('timeout')
  })
  const { id } = (await create()).order
  assert.equal((await action(id, 'acquire-phone')).order.cardPhase, 'review')
  await action(id, 'acquire-phone')
  assert.equal(request.mock.callCount(), 1)
})

test('expired reservation returns without purchase and a late SMS wins over cancel', async (t) => {
  const { create, action, env, db } = await setup()
  const upstream = t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.includes('/buy/') ? order : received),
  )
  await create()
  db.exec('UPDATE orders SET created_at=0')
  await reconcileCards(env)
  assert.equal(upstream.mock.callCount(), 0)
  const { id } = (await create()).order
  await action(id, 'acquire-phone')
  db.exec('UPDATE orders SET card_checked=0')
  assert.equal((await action(id, 'cancel-sms')).order.cardPhase, 'used')
  assert.equal(upstream.mock.callCount(), 3)
  assert.ok(String(upstream.mock.calls[2].arguments[0]).includes('/finish/123'))
})

test('disabled, expired and unavailable cards never reach supplier', async (t) => {
  const { create, action, db, env } = await setup()
  const upstream = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('must not buy')
  })
  db.exec("UPDATE sms_cards SET state='disabled'")
  assert.ok((await create()).error)
  db.exec("UPDATE sms_cards SET state='enabled',expires_at=1")
  assert.ok((await create()).error)
  db.exec('UPDATE sms_cards SET expires_at=NULL')
  env.SMS_MAX_PRICE = '0'
  const { id } = (await create()).order
  assert.ok((await action(id, 'acquire-phone')).error)
  assert.equal(upstream.mock.callCount(), 0)
})

test('preserve original channel, ready legacy card and configured price through checkout', async (t) => {
  const { channels } = await import('../worker/channels.ts')
  const { create, action, db, env } = await setup()
  env.CHANNEL_MASTER_KEY = 'ab'.repeat(32)
  const added = await channels(
    new Request('https://test.invalid/api/admin/channels', {
      method: 'POST',
      headers: {
        Origin: 'https://test.invalid',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'add',
        name: 'fixture',
        base: 'https://5sim.net/v1',
        key: 'fixture-key',
      }),
    }),
    env,
  )
  assert.equal(added.status, 200)
  db.exec(
    "UPDATE catalog_plans SET price_cents=500 WHERE id='codex-sms-once'; INSERT INTO local_single_test(slot,card_id,channel_id,updated) SELECT 1,'card',id,0 FROM api_channels",
  )
  const existing = db.prepare('SELECT * FROM api_channels').get()
  const upstream = t.mock.method(
    globalThis,
    'fetch',
    async (url: string, init: RequestInit) => {
      assert.equal(
        new Headers(init.headers).get('Authorization'),
        'Bearer fixture-key',
      )
      return Response.json(url.includes('/buy/') ? order : received)
    },
  )
  const { order: active } = await create()
  assert.equal(active.price, 5)
  assert.equal(
    (await action(active.id, 'acquire-phone')).order.cardPhase,
    'waiting',
  )
  db.exec('UPDATE orders SET card_checked=0')
  assert.equal((await action(active.id, 'check')).order.cardPhase, 'used')
  assert.equal(upstream.mock.callCount(), 3)
  assert.ok(String(upstream.mock.calls[2].arguments[0]).includes('/finish/123'))
  assert.deepEqual(db.prepare('SELECT * FROM api_channels').get(), existing)
})

test('one confirmation buys once, swap checks then cancels then buys, code completes original order', async (t) => {
  const { create, call, db, action } = await setup()
  db.exec('UPDATE sms_demo_rules SET cooldown=0,swaps=1')
  const next = { ...order, id: 124, phone: '+521234567891' }
  const steps: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const op = url.split('/user/')[1].split('/')[0]
    steps.push(op)
    if (op === 'buy') return Response.json(steps.length === 1 ? order : next)
    if (op === 'cancel') return Response.json({ ...order, status: 'CANCELED' })
    return Response.json(
      url.endsWith('/124')
        ? { ...received, ...next, sms: received.sms }
        : order,
    )
  })
  const first = (await create({ takeNumber: true })).order
  assert.equal(first.smsPhone, order.phone)
  assert.equal((await create({ takeNumber: true })).order.id, first.id)
  const swap = () =>
    call('orders/' + first.id + '/card-actions', {
      action: 'replace-phone',
      version: first.version,
    })
  const results = await Promise.all([swap(), swap()])
  const current = results.find((r) => r.order)?.order
  assert.equal(current.smsPhone, next.phone)
  assert.equal(current.swapsLeft, 0)
  assert.equal(current.id, first.id)
  assert.ok((await swap()).error)
  assert.deepEqual(steps, ['buy', 'check', 'cancel', 'buy'])
  db.exec('UPDATE orders SET card_checked=0')
  const final = (await action(first.id, 'check')).order
  assert.equal(final.cardCode, '765432')
  assert.equal(final.status, 'success')
  assert.deepEqual(steps, ['buy', 'check', 'cancel', 'buy', 'check', 'finish'])
  assert.deepEqual(
    db
      .prepare('SELECT outcome FROM card_allocations ORDER BY supplier')
      .all()
      .map((r) => r.outcome),
    ['returned', 'used'],
  )
  assert.equal(db.prepare('SELECT status FROM sms_cards').get()?.status, 'used')
})
test('late SMS or unconfirmed cancellation never triggers a second purchase', async (t) => {
  const { create, call, db } = await setup()
  db.exec('UPDATE sms_demo_rules SET cooldown=0,swaps=2')
  let sms = false
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(sms ? received : order),
  )
  const first = (await create({ takeNumber: true })).order
  const swap = () =>
    call('orders/' + first.id + '/card-actions', {
      action: 'replace-phone',
      version: first.version,
    })
  assert.ok((await swap()).error)
  assert.equal(requests.mock.callCount(), 3)
  sms = true
  assert.equal((await swap()).order.cardPhase, 'used')
  assert.equal(requests.mock.callCount(), 5)
  assert.ok(String(requests.mock.calls[4].arguments[0]).includes('/finish/123'))
})
test('zero price ceiling leaves original card available and daily cap protects old number', async (t) => {
  const { create, call, db, env } = await setup()
  env.SMS_MAX_PRICE = '0'
  assert.ok((await create({ takeNumber: true })).error)
  assert.equal(
    db.prepare('SELECT status FROM sms_cards').get()?.status,
    'available',
  )
  env.SMS_MAX_PRICE = '20'
  env.SMS_DAILY_LIMIT = '1'
  db.exec('UPDATE sms_demo_rules SET cooldown=0,swaps=2')
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(order),
  )
  const first = (await create({ takeNumber: true })).order
  assert.ok(
    (
      await call('orders/' + first.id + '/card-actions', {
        action: 'replace-phone',
        version: first.version,
      })
    ).error,
  )
  assert.equal(requests.mock.callCount(), 1)
})

test('finishes 5SIM order when SMS arrives, still delivers code if finish fails, and skips finish when already FINISHED', async (t) => {
  const { create, action, db } = await setup()
  let finishCalls = 0
  let failFinish = true
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/buy/')) return Response.json(order)
    if (url.includes('/finish/')) {
      finishCalls++
      if (failFinish) return new Response('', { status: 503 })
      return Response.json({ ...received, status: 'FINISHED' })
    }
    return Response.json(received)
  })
  const first = (await create({ takeNumber: true })).order
  db.exec('UPDATE orders SET card_checked=0')
  const done = (await action(first.id, 'check')).order
  assert.equal(done.cardPhase, 'used')
  assert.equal(done.cardCode, '765432')
  assert.equal(finishCalls, 1)

  const secondSetup = await setup()
  let secondFinish = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/buy/')) return Response.json(order)
    if (url.includes('/finish/')) {
      secondFinish++
      return Response.json({ ...received, status: 'FINISHED' })
    }
    return Response.json({ ...received, status: 'FINISHED' })
  })
  const second = (await secondSetup.create({ takeNumber: true })).order
  secondSetup.db.exec('UPDATE orders SET card_checked=0')
  const secondDone = (await secondSetup.action(second.id, 'check')).order
  assert.equal(secondDone.cardPhase, 'used')
  assert.equal(secondDone.cardCode, '765432')
  assert.equal(secondFinish, 0)
})
