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
test('subscription form only connects to the same-origin lookup endpoint', () => {
  const read = (name: string) => readFileSync('public/account-status/'+name,'utf8')
  assert.match(readFileSync('src/components/subscription-form.html','utf8'), /connect-src 'self'.*form-action 'none'/)
  assert.doesNotMatch(read('page.js')+read('read.js')+read('report.js'), /XMLHttpRequest|sendBeacon|Storage|indexedDB|cookie|console\.|innerHTML/)
  assert.doesNotMatch(read('read.js')+read('report.js'), /fetch/)
  const calls = read('page.js').match(/fetch\(/g) ?? []
  assert.equal(calls.length, 1)
  assert.match(read('page.js'), /fetch\('\/api\/account-status'/)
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

import { accountStatus, summarizeAccountStatus, tokenAccountId } from '../worker/account-status.ts'
import { extractAccessToken, buildReport } from '../public/account-status/report.js'

const NOW = Date.parse('2026-12-22T02:27:00Z')
const tokenFor = (accountId: string) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }) + '.sig'
}

test('extractAccessToken only accepts a JWT-shaped accessToken from the Session JSON', () => {
  const token = tokenFor('acc-1')
  assert.equal(extractAccessToken(JSON.stringify({ user: { email: 'a@example.com' }, accessToken: token })), token)
  for (const raw of ['bad', '{}', JSON.stringify({ accessToken: 'short' }), JSON.stringify({ accessToken: 'a.b.c' }), JSON.stringify({ accessToken: token.replaceAll('.', '') })]) {
    assert.equal(extractAccessToken(raw), null)
  }
})

test('free account with an expired PHP subscription matches the full lookup report', () => {
  const payload = summarizeAccountStatus({
    me: { email: '1151841924@qq.com', name: 'Yanlaijin', created: Math.floor(Date.parse('2026-05-29T00:00:00Z') / 1000) },
    check: {
      accounts: {
        default: { account: { account_id: 'acc-1', plan_type: 'chatgptfreeplan', structure: 'personal' } },
        'acc-1': {
          account: { account_id: 'acc-1', plan_type: 'chatgptfreeplan', structure: 'personal', has_previously_paid_subscription: true },
          entitlement: { has_active_subscription: false, subscription_plan: 'chatgptfreeplan', expires_at: null },
          last_active_subscription: { subscription_id: 'sub_old', will_renew: false, purchase_origin_platform: 'chatgpt_web' },
        },
      },
    },
    subscriptions: {
      object: 'list',
      data: [{
        id: 'sub_old', status: 'canceled',
        plan: { title: 'ChatGPT Plus', currency: 'php', interval: 'month' },
        current_period_end: Math.floor(Date.parse('2026-12-21T14:00:00Z') / 1000),
        cancel_at_period_end: true,
      }],
    },
    accountId: 'acc-1',
    now: NOW,
  })
  assert.equal(payload.plan.kind, 'free')
  assert.equal(payload.plan.code, 'free')
  assert.equal(payload.answer, 'open')
  assert.equal(payload.way, 'open')
  assert.equal(payload.source, 'web')
  assert.deepEqual(payload.billing, { currency: null, region: null, period: null, until: null, willRenew: null })
  assert.deepEqual(payload.previous, { source: 'web', currency: 'PHP', region: 'PH', until: '2026-12-21T14:00:00.000Z' })

  const report = buildReport(payload, NOW)
  assert.ok(report)
  assert.equal(report.verdict, '可以开通')
  assert.equal(report.email, '1151841924@qq.com')
  assert.equal(report.rows[0].value, '免费版')
  const created = report.rows.find(row => row.label === '账号创建时间')
  assert.equal(created?.value, '2026/05/29')
  assert.equal(created?.hint, '6 个月前')
  assert.deepEqual(report.previous?.map(row => row.label), ['订阅渠道', '账单地区', '到期'])
  assert.equal(report.previous?.[0].value, '网页订阅')
  assert.match(report.previous?.[1].value ?? '', /PHP$/)
  assert.equal(report.previous?.[2].value, '2026/12/21')
  assert.match(report.previous?.[2].hint ?? '', /^已过期 \d+ 小时$/)
  assert.equal(report.way?.value, '直接开通 Plus、Pro')
})

test('active paid subscription reports plan, channel, billing and renewal', () => {
  const payload = summarizeAccountStatus({
    me: { email: 'paid@example.com', name: 'Paid User', created: Math.floor(Date.parse('2025-01-02T00:00:00Z') / 1000) },
    check: {
      accounts: {
        'acc-2': {
          account: { account_id: 'acc-2', plan_type: 'chatgptplusplan', structure: 'personal' },
          entitlement: { has_active_subscription: true, subscription_plan: 'chatgptplusplan', expires_at: '2027-01-15T00:00:00Z' },
          last_active_subscription: { subscription_id: 'sub_now', will_renew: false, purchase_origin_platform: 'chatgpt_mobile_ios' },
        },
      },
    },
    subscriptions: {
      id: 'sub_now', status: 'active',
      plan: { currency: 'USD', interval: 'month' },
      active_until: '2027-01-15T00:00:00Z',
      cancel_at_period_end: true,
    },
    accountId: null,
    now: NOW,
  })
  assert.equal(payload.plan.kind, 'paid')
  assert.equal(payload.plan.code, 'plus')
  assert.equal(payload.answer, 'subscribed')
  assert.equal(payload.way, null)
  assert.equal(payload.source, 'ios')
  assert.deepEqual(payload.billing, { currency: 'USD', region: 'US', period: 'monthly', until: '2027-01-15T00:00:00.000Z', willRenew: false })
  assert.equal(payload.previous, null)

  const report = buildReport(payload, NOW, true)
  assert.ok(report)
  assert.equal(report.verdict, 'Subscribed')
  const values = Object.fromEntries(report.rows.map(row => [row.label, row.value]))
  assert.equal(values['Current plan'], 'Plus')
  assert.equal(values['Purchase channel'], 'iOS in-app')
  assert.equal(values['Renewal'], 'Auto-renew off')
  assert.match(values['Billing region'], /USD$/)
  assert.equal(report.way, null)
})

test('team workspace is blocked and never offered as openable', () => {
  const payload = summarizeAccountStatus({
    me: { email: 'team@example.com', name: 'Team', created: null },
    check: { accounts: { a: { account: { account_id: 'a', plan_type: 'chatgptteamplan', structure: 'workspace' }, entitlement: {} } } },
    subscriptions: null,
    accountId: null,
    now: NOW,
  })
  assert.equal(payload.plan.kind, 'workspace')
  assert.equal(payload.answer, 'blocked')
  assert.equal(payload.way, null)
  assert.equal(buildReport(payload, NOW)?.verdict, '暂时开不了')
})

test('token account id is decoded only as an unsigned lookup hint', () => {
  assert.equal(tokenAccountId(tokenFor('acc-9')), 'acc-9')
  assert.equal(tokenAccountId('not-a-jwt'), null)
  assert.equal(tokenAccountId('x.' + Buffer.from('{"https://api.openai.com/auth":{"chatgpt_account_id":"bad id"}}').toString('base64url') + '.y'), null)
})

async function withFetch(stub: (url: string, init: RequestInit) => Response | Promise<Response>, run: () => Promise<void>) {
  const original = globalThis.fetch
  const calls: { url: string; headers: Headers }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers) })
    return stub(url, init ?? {})
  }) as typeof fetch
  try { await run() } finally { globalThis.fetch = original }
  return calls
}

test('accountStatus queries the three read-only endpoints and never echoes the token', async () => {
  const token = tokenFor('acc-1')
  const calls = await withFetch(url => {
    if (url.endsWith('/backend-api/me')) return Response.json({ email: '1151841924@qq.com', name: 'Yanlaijin', created: Math.floor(Date.parse('2026-05-29T00:00:00Z') / 1000) })
    if (url.includes('/backend-api/accounts/check/v4-2023-04-27')) return Response.json({ accounts: { 'acc-1': { account: { account_id: 'acc-1', plan_type: 'chatgptfreeplan', structure: 'personal' }, entitlement: { has_active_subscription: false, subscription_plan: 'chatgptfreeplan' }, last_active_subscription: { purchase_origin_platform: 'chatgpt_web', subscription_id: 'sub_old' } } } })
    if (url.includes('/backend-api/subscriptions?account_id=acc-1')) return Response.json({ data: [{ plan: { currency: 'PHP' }, current_period_end: Math.floor(Date.parse('2026-12-21T14:00:00Z') / 1000) }] })
    return Response.json({ error: 'unexpected' }, { status: 404 })
  }, async () => {
    const request = new Request('https://shop.test/api/account-status', {
      method: 'POST',
      headers: { Origin: 'https://shop.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: token }),
    })
    const response = await accountStatus(request)
    assert.equal(response.status, 200)
    const raw = await response.text()
    assert.doesNotMatch(raw, new RegExp(token.slice(0, 24)))
    const payload = JSON.parse(raw)
    assert.equal(payload.plan.kind, 'free')
    assert.equal(payload.answer, 'open')
    assert.equal(payload.previous.currency, 'PHP')
  })
  assert.equal(calls.length, 3)
  assert.ok(calls.every(call => call.headers.get('Authorization') === 'Bearer ' + token))
  assert.ok(calls.every(call => call.headers.get('x-openai-target-path')?.startsWith('/backend-api/')))
  assert.equal(calls.find(call => call.url.includes('/subscriptions'))?.headers.get('ChatGPT-Account-Id'), 'acc-1')
})

test('accountStatus reports expired sessions and blocked upstreams separately', async () => {
  const token = tokenFor('acc-1')
  const post = () => new Request('https://shop.test/api/account-status', {
    method: 'POST', headers: { Origin: 'https://shop.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken: token }),
  })
  await withFetch(() => Response.json({ detail: 'unauthorized' }, { status: 401 }), async () => {
    const response = await accountStatus(post())
    assert.equal(response.status, 401)
    assert.equal((await response.json() as any).code, 'session_expired')
  })
  await withFetch(() => new Response('<html>Just a moment...</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }), async () => {
    const response = await accountStatus(post())
    assert.equal(response.status, 502)
    assert.equal((await response.json() as any).code, 'upstream_blocked')
  })
  await withFetch(() => Response.json({}), async () => {
    const invalid = await accountStatus(new Request('https://shop.test/api/account-status', {
      method: 'POST', headers: { Origin: 'https://shop.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken: 'nope' }),
    }))
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json() as any).code, 'missing_token')
    const wrongOrigin = await accountStatus(new Request('https://shop.test/api/account-status', {
      method: 'POST', headers: { Origin: 'https://evil.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken: token }),
    }))
    assert.equal(wrongOrigin.status, 403)
  })
})

test('real expired Plus shape: account plan stays free, previous details come from entitlement', () => {
  const entitlement = {
    subscription_id: 'sub_old', has_active_subscription: false, subscription_plan: 'chatgptplusplan',
    expires_at: '2026-11-22T15:56:32+00:00', billing_period: 'monthly', billing_currency: 'PHP',
  }
  const last = { subscription_id: 'sub_old', purchase_origin_platform: 'chatgpt_web', will_renew: false }
  const payload = summarizeAccountStatus({
    me: { email: 'sangerxo@gmail.com', name: 'Sanger XO', created: 1731987714 },
    check: {
      accounts: {
        'acc-1': { account: { account_id: 'acc-1', plan_type: 'free', structure: 'personal', has_previously_paid_subscription: true }, entitlement, last_active_subscription: last },
        default: { account: { account_id: 'acc-1', plan_type: 'free', structure: 'personal', has_previously_paid_subscription: true }, entitlement, last_active_subscription: last },
      },
    },
    subscriptions: {
      id: 'sub_old', plan_type: 'plus', is_active: false, active_until: null,
      billing_period: 'monthly', billing_currency: 'PHP', will_renew: false,
      entitlement, last_active_subscription: last,
    },
    accountId: 'acc-1',
    now: Date.parse('2026-12-22T02:55:00Z'),
  })
  assert.equal(payload.plan.kind, 'free')
  assert.equal(payload.plan.raw, 'free')
  assert.equal(payload.answer, 'open')
  assert.equal(payload.way, 'open')
  assert.equal(payload.source, 'web')
  assert.equal(payload.account.createdAt, '2024-11-19T03:41:54.000Z')
  assert.deepEqual(payload.previous, { source: 'web', currency: 'PHP', region: 'PH', until: '2026-11-22T15:56:32.000Z' })
  const report = buildReport(payload, Date.parse('2026-12-22T02:55:00Z'))
  assert.equal(report?.verdict, '可以开通')
  assert.equal(report?.previous?.[2].value, '2026/11/22')
  assert.match(report?.previous?.[2].hint ?? '', /^已过期 \d+ 天$/)
  assert.equal(report?.way?.value, '直接开通 Plus、Pro')
})

test('real free-account payload renders every frontend field like the reference report', () => {
  const payload = {
    ok: true, checkedAt: Date.parse('2026-12-22T02:53:52Z'),
    account: { email: 'sangerxo@gmail.com', name: 'Sanger XO', createdAt: '2024-11-19T03:41:54.000Z' },
    plan: { kind: 'free', code: 'free', raw: 'free' },
    source: 'web',
    billing: { currency: null, region: null, period: null, until: null, willRenew: null },
    previous: { source: 'web', currency: 'PHP', region: 'PH', until: '2026-11-22T15:56:32.000Z' },
    answer: 'open', way: 'open',
  }
  const report = buildReport(payload, payload.checkedAt)
  assert.ok(report)
  assert.equal(report.verdict, '可以开通')
  assert.equal(report.verdictNote, '')
  assert.equal(report.email, 'sangerxo@gmail.com')
  assert.deepEqual(report.rows.map(row => [row.label, row.value]), [
    ['当前套餐', '免费版'],
    ['用户名', 'Sanger XO'],
    ['账号创建时间', '2024/11/19'],
  ])
  assert.match(report.rows[2].hint, /^2 年 1 个月前$/)
  assert.deepEqual(report.previous?.map(row => [row.label, row.value]), [
    ['订阅渠道', '网页订阅'],
    ['账单地区', '菲律宾 PHP'],
    ['到期', '2026/11/22'],
  ])
  assert.match(report.previous?.[2].hint ?? '', /^已过期 \d+ 天$/)
  assert.deepEqual(report.way, { label: '开通方式', value: '直接开通 Plus、Pro', hint: '' })
})

test('subscription form renders input errors directly below textarea with invalid state styling', () => {
  const html = readFileSync('src/components/subscription-form.html', 'utf8')
  const page = readFileSync('public/account-status/page.js', 'utf8')
  assert.match(html, /<textarea id="raw"[^>]*aria-describedby="input-error"[^>]*><\/textarea>\s*<p id="input-error" role="alert"><\/p>\s*<div class="actions">/)
  assert.match(html, /textarea\[aria-invalid="true"\]/)
  assert.match(html, /#input-error:not\(:empty\)\+\.actions/)
  assert.match(page, /raw\.setAttribute\('aria-invalid',\s*'true'\)/)
  assert.match(page, /raw\.removeAttribute\('aria-invalid'\)/)
})
