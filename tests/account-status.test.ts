import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readSnapshot, lookupSubscription } from '../public/account-status/read.js'

test('only returns snapshot fields, without credentials', () => {
  const input = JSON.stringify({user:{email:'alex@example.com'},account:{planType:'plus'},expires:'2026-01-01T00:00:00Z',sessionToken:'private',accessToken:'secret'})
  const result = readSnapshot(input, 0)
  assert.deepEqual(result, {username:'未提供',created:'未提供',age:'',email:'alex@example.com',plan:'plus',expiry:result.expiry,status:'active'})
  assert.doesNotMatch(result.expiry, /到期|过期/)
  assert.equal(readSnapshot(input, Date.UTC(2026,0,1)).status, 'expired')
})
test('does not infer free or expiry from missing fields', () => {
  assert.equal(readSnapshot('{"user":{"email":"alex@example.com"}}').plan, '未提供')
  for (const raw of ['null','bad','{}','{"accessToken":"private"}','{"expires":"0"}','{"account":{"planType":"<script>"}}']) assert.equal(readSnapshot(raw), null)
})
test('subscription form blocks connections and has no storage or network calls', () => {
  const read = (name: string) => readFileSync('public/account-status/'+name,'utf8')
  assert.match(readFileSync('src/components/subscription-form.html','utf8'), /connect-src 'none'.*form-action 'none'/)
  assert.doesNotMatch(read('page.js')+read('read.js'), /fetch|XMLHttpRequest|sendBeacon|Storage|indexedDB|cookie|console\.|innerHTML/)
})

test('only the exact test code selects the simulated subscription', () => {
  const sample = lookupSubscription('8390321', 0)
  assert.equal(sample.demo, true)
  assert.equal(sample.snapshot.email, '8390321@gmail.com')
  assert.equal(sample.snapshot.plan, 'ChatGPT Plus')
  assert.equal(sample.snapshot.status, 'active')
  for (const raw of ['8390320', '83903210', ' 8390321', '8390321\n', '"8390321"', '{"user":{"email":"8390321@gmail.com"},"account":{"planType":"free"}}']) {
    assert.deepEqual(lookupSubscription(raw, 0), { demo: false, snapshot: readSnapshot(raw, 0) })
  }
})

test('missing or invalid expiry has an unknown status', () => {
  for (const expires of [undefined, 'bad']) {
    assert.equal(readSnapshot(JSON.stringify({account:{planType:'free'}, expires})).status, 'unknown')
  }
})

test('registration uses explicit user dates and completed calendar months', () => {
  const now = Date.UTC(2026, 11, 8)
  const sample = lookupSubscription('8390321', now).snapshot
  assert.equal(sample.username, 'Demo')
  assert.equal(sample.created, '2023/02/08')
  assert.equal(sample.age, '3 年 10 个月前')
  const input = JSON.stringify({user:{created_at: Date.UTC(2026,10,9)/1000}})
  assert.equal(readSnapshot(input, now, true).age, '29 days ago')
  assert.equal(readSnapshot('{"user":{"createdAt":"2024-01-31"}}', Date.UTC(2024,1,29)).age, '1 个月前')
})
test('invalid or unrelated dates cannot become registration dates', () => {
  for (const createdAt of [undefined, '2025-02-30', '2099-01-01']) {
    const result = readSnapshot(JSON.stringify({user:{name:'Alex',createdAt},account:{createdAt:'2023-01-01'},expires:'2024-01-01T00:00:00Z'}), Date.UTC(2026,0,1))
    assert.equal(result.created,'未提供')
    assert.equal(result.age,'')
  }
})
