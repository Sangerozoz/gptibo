import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readSnapshot, lookupSubscription } from '../public/account-status/read.js'

test('only returns snapshot fields, without credentials', () => {
  const input = JSON.stringify({user:{email:'alex@example.com'},account:{planType:'plus'},expires:'2026-01-01T00:00:00Z',sessionToken:'private',accessToken:'secret'})
  const result = readSnapshot(input, 0)
  assert.deepEqual(result, {email:'alex@example.com',plan:'plus',expiry:result.expiry,status:'active'})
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
