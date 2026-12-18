import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { channels } from '../worker/channels.ts'
import type { Env } from '../worker/platform.ts'

test('encrypted read-only channels, key rotation and approved endpoints', async (t) => {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync('migrations/0068_api_channels.sql', 'utf8'))
  const base = 'https://vendor.example/v1'
  const env = {
    CHANNEL_MASTER_KEY: 'ab'.repeat(32),
    CHANNEL_BASES: base,
    INTEREST_DB: {
      prepare(sql: string) {
        const stmt = db.prepare(sql)
        return {
          all: () => ({ results: stmt.all() }),
          bind: (...args: string[]) => ({
            first: () => stmt.get(...args),
            run: () => stmt.run(...args),
          }),
        }
      },
    },
  } as unknown as Env
  const origin = 'http://localhost'
  const call = async (data?: object) =>
    (
      await channels(
        new Request(
          origin + '/api/admin/channels',
          data
            ? {
                method: 'POST',
                headers: { Origin: origin, 'Content-Type': 'application/json' },
                body: JSON.stringify(data),
              }
            : {},
        ),
        env,
      )
    ).json()
  const key = 'fake-test-token'
  const add = { action: 'add', base, name: 'shop', key }
  await assert.rejects(call({ ...add, base: 'https://unlisted.example' }))
  await call(add)
  const list = await call()
  assert.deepEqual(Object.keys(list.channels[0]).sort(), ['base', 'id', 'name'])
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM api_channels').all()).includes(
      key,
    ),
  )
  const id = list.channels[0].id
  await assert.rejects(call({ action: 'order', id }))
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(opts.method, 'GET')
    assert.equal(opts.redirect, 'manual')
    calls.push(url)
    const headers = new Headers(opts.headers)
    if (url === base + '/me') return Response.json({ wallet_balance: 0 })
    if (url === base + '/products') {
      assert.equal(headers.get('X-API-Key'), 'replacement')
      return Response.json({
        services: [{ name: 'Test', service_id: 'p', price: 2, stock: 0 }],
      })
    }
    if (url.endsWith('/user/profile')) {
      assert.equal(headers.get('Authorization'), 'Bearer ' + key)
      return Response.json({ balance: 12 })
    }
    assert.equal(headers.has('Authorization'), false)
    return Response.json({
      england: { google: { any: { cost: 2, count: 5 } } },
    })
  })
  assert.deepEqual(await call({ action: 'test', id }), { connected: true })
  assert.equal((await call({ action: 'balance', id })).balance, 0)
  await call({ action: 'rotate', id, key: 'replacement' })
  assert.equal((await call({ action: 'products', id })).products[0].stock, 0)
  await call({ action: 'remove', id })
  await assert.rejects(call({ action: 'balance', id }))
  await call({ ...add, base: 'https://5sim.net/v1' })
  const sim = (await call()).channels[0].id
  assert.equal((await call({ action: 'balance', id: sim })).balance, 12)
  assert.equal(
    (await call({ action: 'products', id: sim, country: 'england' }))
      .products[0].stock,
    5,
  )
  assert.deepEqual(calls, [
    base + '/me',
    base + '/me',
    base + '/products',
    'https://5sim.net/v1/user/profile',
    'https://5sim.net/v1/guest/prices?country=england',
  ])
  db.close()
})
