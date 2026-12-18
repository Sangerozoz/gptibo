import test from 'node:test'
import assert from 'node:assert/strict'
import { smsQuote } from '../worker/sms-quote.ts'
import type { Env } from '../worker/platform.ts'
import type { Order } from '../worker/order-state.ts'

test('only an active card can query its own public OpenAI quotes, without credentials', async (t) => {
  let enabled = 0
  const env = {
    INTEREST_DB: { prepare: () => ({ first: () => ({ enabled }) }) },
  } as unknown as Env
  const order = {
    mode: 'demo',
    plan: 'codex-sms-once',
    status: 'session',
    payment_status: 'simulated',
    sms_card_id: 'demo',
    demo_country: 'MX',
    demo_claim_until: Date.now() + 60000,
  } as Order
  let calls = 0
  t.mock.method(
    globalThis,
    'fetch',
    async (url: string, options: RequestInit) => {
      calls++
      assert.equal(
        url,
        'https://5sim.net/v1/guest/prices?country=mexico&product=openai',
      )
      assert.equal(options.method, 'GET')
      assert.equal(new Headers(options.headers).has('Authorization'), false)
      return Response.json({
        mexico: {
          openai: {
            a: { count: 0, cost: 1 },
            b: { count: 2, cost: 3 },
            c: { count: 5, cost: 4 },
          },
        },
      })
    },
  )
  assert.deepEqual(await (await smsQuote(env, order)).json(), {
    enabled: false,
  })
  enabled = 1
  for (const patch of [
    { sms_card_id: null },
    { sms_card_state: 'disabled' },
    { sms_card_state: 'banned' },
    { demo_claim_until: 1 },
    { sms_phone: 'test' },
    { status: 'pending' },
  ]) {
    await assert.rejects(smsQuote(env, { ...order, ...patch } as Order))
  }
  assert.equal(calls, 0)
  assert.deepEqual(await (await smsQuote(env, order)).json(), {
    enabled: true,
    stock: 7,
    price: 3,
  })
  assert.equal(calls, 1)
})
