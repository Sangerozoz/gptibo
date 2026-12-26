import { ApiError, body, json } from './platform.ts'

const BASE = 'https://chatgpt.com'
const ME_ROUTE = '/backend-api/me'
const CHECK_ROUTE = '/backend-api/accounts/check/v4-2023-04-27'
const SUBSCRIPTIONS_ROUTE = '/backend-api/subscriptions'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

type JsonObject = Record<string, unknown>
type PlanCode = 'free' | 'plus' | 'pro' | 'go' | 'team' | 'business' | 'enterprise' | 'edu' | 'unknown'
type PlanKind = 'free' | 'paid' | 'workspace' | 'unknown'
type Source = 'web' | 'ios' | 'android' | 'none' | 'unknown'
export type AccountStatusAnswer = 'open' | 'subscribed' | 'blocked' | 'unknown'
export type AccountStatusWay = 'open' | null
export type BillingPeriod = 'monthly' | 'yearly' | null

export interface AccountStatusInput {
  me: unknown
  check: unknown
  subscriptions?: unknown
  accountId?: string | null
  now?: number
}

export interface AccountStatusResult {
  ok: true
  checkedAt: number
  account: { email: string | null; name: string | null; createdAt: string | null }
  plan: { kind: PlanKind; code: PlanCode; raw: string | null }
  source: Source
  billing: { currency: string | null; region: string | null; period: BillingPeriod; until: string | null; willRenew: boolean | null }
  previous: { source: Source | null; currency: string | null; region: string | null; until: string | null } | null
  answer: AccountStatusAnswer
  way: AccountStatusWay
}

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)
const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null)

function toIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e11 ? value * 1000 : value
    return new Date(ms).toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim()
    if (/^\d{10}(?:\d{3})?$/.test(raw)) return toIso(Number(raw))
    const time = Date.parse(raw)
    return Number.isFinite(time) ? new Date(time).toISOString() : null
  }
  return null
}

/** Reads the personal account id from the accessToken JWT payload (unsigned hint only). */
export function tokenAccountId(token: string): string | null {
  try {
    const payload = token.split('.')[1] ?? ''
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (!isObject(parsed)) return null
    const auth = isObject(parsed['https://api.openai.com/auth']) ? parsed['https://api.openai.com/auth'] : null
    const id = text(auth?.chatgpt_account_id) ?? text(auth?.account_id) ?? text(parsed.chatgpt_account_id)
    return id && /^[A-Za-z0-9_-]{1,96}$/.test(id) ? id : null
  } catch {
    return null
  }
}

function mapSource(raw: string | null): Source {
  if (!raw) return 'unknown'
  const value = raw.toLowerCase()
  if (value.includes('ios') || value.includes('apple')) return 'ios'
  if (value.includes('android') || value.includes('google')) return 'android'
  if (value.includes('web') || value.includes('stripe')) return 'web'
  if (value.includes('not_purchased') || value === 'none' || value.includes('never')) return 'none'
  return 'unknown'
}

function planCode(raw: string | null): PlanCode {
  if (!raw) return 'unknown'
  const value = raw.toLowerCase()
  if (/enterprise/.test(value)) return 'enterprise'
  if (/business/.test(value)) return 'business'
  if (/team/.test(value)) return 'team'
  if (/edu/.test(value)) return 'edu'
  if (/pro/.test(value)) return 'pro'
  if (/plus/.test(value)) return 'plus'
  if (/(^|[^a-z])go([^a-z]|$)|goplan/.test(value)) return 'go'
  if (/free/.test(value)) return 'free'
  return 'unknown'
}

function planKind(code: PlanCode): PlanKind {
  if (code === 'free') return 'free'
  if (code === 'plus' || code === 'pro' || code === 'go') return 'paid'
  if (code === 'team' || code === 'business' || code === 'enterprise' || code === 'edu') return 'workspace'
  return 'unknown'
}

function subscriptionRecords(data: unknown): JsonObject[] {
  if (Array.isArray(data)) return data.filter(isObject)
  if (!isObject(data)) return []
  if (Array.isArray(data.data)) return data.data.filter(isObject)
  if (Array.isArray(data.subscriptions)) return data.subscriptions.filter(isObject)
  if (isObject(data.subscription)) return [data.subscription]
  return [data]
}

function periodOf(value: string | null): BillingPeriod {
  const v = (value ?? '').toLowerCase()
  if (/year|annual/.test(v)) return 'yearly'
  if (/month/.test(v)) return 'monthly'
  return null
}

function subscriptionUntil(rec: JsonObject): string | null {
  const plan = isObject(rec.plan) ? rec.plan : {}
  const entitlement = isObject(rec.entitlement) ? rec.entitlement : {}
  return toIso(rec.active_until) ?? toIso(entitlement.expires_at) ?? toIso(rec.expires_at)
    ?? toIso(rec.current_period_end) ?? toIso(rec.renews_at) ?? toIso(rec.next_renewal_at) ?? toIso(plan.active_until)
}

function subscriptionCurrency(rec: JsonObject): string | null {
  const plan = isObject(rec.plan) ? rec.plan : {}
  const entitlement = isObject(rec.entitlement) ? rec.entitlement : {}
  const currency = text(entitlement.billing_currency) ?? text(rec.billing_currency) ?? text(rec.currency) ?? text(plan.currency)
  return currency && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : null
}

function subscriptionPeriod(rec: JsonObject): BillingPeriod {
  const plan = isObject(rec.plan) ? rec.plan : {}
  const entitlement = isObject(rec.entitlement) ? rec.entitlement : {}
  return periodOf(text(entitlement.billing_period) ?? text(rec.billing_period) ?? text(plan.interval) ?? text(rec.period) ?? text(rec.interval))
}

function subscriptionWillRenew(rec: JsonObject): boolean | null {
  const direct = bool(rec.will_renew)
  if (direct !== null) return direct
  const last = isObject(rec.last_active_subscription) ? rec.last_active_subscription : null
  const nested = last ? bool(last.will_renew) : null
  if (nested !== null) return nested
  const cancel = bool(rec.cancel_at_period_end)
  return cancel === null ? null : !cancel
}

function recordSource(rec: JsonObject): Source {
  return mapSource(text(rec.purchase_origin_platform) ?? text(rec.origin) ?? text(rec.platform) ?? text(rec.source))
}

function pickAccountEntry(check: JsonObject | null, preferredId: string | null) {
  const accounts = check && isObject(check.accounts) ? check.accounts : null
  if (!accounts) return null
  // The response can list the same account twice (a `default` alias plus the real
  // id); keep the entry that actually carries entitlement/subscription data.
  const byId = new Map<string, ReturnType<typeof toEntry>>()
  const entries = Object.entries(accounts).filter(([, value]) => isObject(value)).map(([key, value]) => {
    const entry = toEntry(key, value as JsonObject)
    if (entry.id) {
      const current = byId.get(entry.id)
      if (!current || entryWeight(entry) > entryWeight(current)) byId.set(entry.id, entry)
    }
    return entry
  })
  const unique = Array.from(byId.values())
  if (!unique.length) return entries[0] ?? null
  return (preferredId ? unique.find(entry => entry.id === preferredId) : undefined)
    ?? unique.find(entry => text(entry.account.structure) === 'personal' && entry.account.is_deactivated !== true)
    ?? unique.find(entry => entry.account.is_deactivated !== true)
    ?? unique[0]
}

function toEntry(key: string, value: JsonObject) {
  const account = isObject(value.account) ? value.account : {}
  return {
    key,
    id: text(account.account_id),
    account,
    entitlement: isObject(value.entitlement) ? value.entitlement : {},
    last: isObject(value.last_active_subscription) ? value.last_active_subscription : {},
  }
}

function entryWeight(entry: { key: string; entitlement: JsonObject; last: JsonObject }) {
  return (Object.keys(entry.entitlement).length ? 2 : 0) + (Object.keys(entry.last).length ? 1 : 0)
}

function pickSubscription(records: JsonObject[]) {
  let best: { rec: JsonObject; until: string | null; end: number } | null = null
  for (const rec of records) {
    const until = subscriptionUntil(rec)
    const end = until ? Date.parse(until) : 0
    if (!best || end > best.end) best = { rec, until, end: Number.isFinite(end) ? end : 0 }
  }
  return best
}

/** Normalises the three upstream responses into the storefront lookup report. */
export function summarizeAccountStatus(input: AccountStatusInput): AccountStatusResult {
  const now = input.now ?? Date.now()
  const me = isObject(input.me) ? input.me : {}
  const check = isObject(input.check) ? input.check : null
  const entry = pickAccountEntry(check, input.accountId ?? null)
  const account = entry?.account ?? {}
  const entitlement = entry?.entitlement ?? {}
  const last = entry?.last ?? {}
  const latest = pickSubscription(subscriptionRecords(input.subscriptions))

  // account.plan_type is the effective current plan; entitlement.subscription_plan
  // keeps the previous paid plan after it expires, so it is only a fallback.
  const accountPlanRaw = text(account.plan_type)
  const subscriptionPlanRaw = text(entitlement.subscription_plan) ?? (latest ? text(latest.rec.plan_type) : null)
  const latestEnd = latest?.until ? Date.parse(latest.until) : NaN
  const active = bool(entitlement.has_active_subscription) === true
    || (latest ? bool(latest.rec.is_active) === true : false)
    || (Number.isFinite(latestEnd) && latestEnd > now && accountPlanRaw === null)
  let rawPlan = accountPlanRaw ?? subscriptionPlanRaw
  let code = planCode(rawPlan)
  if ((code === 'free' && active) || code === 'unknown') {
    const paidCode = planCode(subscriptionPlanRaw)
    if (paidCode !== 'unknown' && paidCode !== 'free') code = paidCode
  }
  if (code === 'unknown' && active && latest && isObject(latest.rec.plan)) code = planCode(text(latest.rec.plan.title))
  const kind = planKind(code)

  let source: Source = recordSource(last)
  if (source === 'unknown' && latest) source = recordSource(latest.rec)
  const hadPaid = account.has_previously_paid_subscription === true
    || text(last.subscription_id) !== null
    || (source !== 'unknown' && source !== 'none')
    || Boolean(latest)
  if (source === 'unknown' && !hadPaid) source = 'none'

  const currency = (latest ? subscriptionCurrency(latest.rec) : null)
    ?? (() => {
      const raw = text(entitlement.billing_currency) ?? text(last.billing_currency) ?? text(last.currency)
      return raw && /^[A-Za-z]{3}$/.test(raw) ? raw.toUpperCase() : null
    })()
  const region = currency ? currency.slice(0, 2) : null
  const period = (latest ? subscriptionPeriod(latest.rec) : null) ?? periodOf(text(entitlement.billing_period))
  const until = latest?.until ?? toIso(entitlement.expires_at) ?? toIso(last.expires_at)
  const willRenew = (latest ? subscriptionWillRenew(latest.rec) : null) ?? bool(last.will_renew)

  let answer: AccountStatusAnswer = 'unknown'
  let way: AccountStatusWay = null
  if (kind === 'workspace') answer = 'blocked'
  else if (kind === 'free') { answer = 'open'; way = 'open' }
  else if (kind === 'paid') answer = 'subscribed'

  const previous = kind === 'free' && hadPaid
    ? { source: source === 'unknown' ? null : source, currency, region, until }
    : null
  const billing = kind === 'paid'
    ? { currency, region, period, until, willRenew }
    : { currency: null, region: null, period: null, until: null, willRenew: null }

  return {
    ok: true,
    checkedAt: now,
    account: { email: text(me.email), name: text(me.name), createdAt: toIso(me.created) },
    plan: { kind, code, raw: rawPlan },
    source,
    billing,
    previous,
    answer,
    way,
  }
}

async function upstream(token: string, path: string, options: { query?: string; accountId?: string } = {}): Promise<{ status: number; data: JsonObject | null }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: '*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Content-Type': 'application/json',
    'User-Agent': UA,
    Origin: BASE,
    Referer: BASE + '/',
    'sec-ch-ua': '"Chromium";v="131", "Google Chrome";v="131", "Not_A Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
    'OAI-Device-Id': crypto.randomUUID(),
    'OAI-Language': 'zh-CN',
    'x-openai-target-path': path,
    'x-openai-target-route': path,
  }
  if (options.accountId) headers['ChatGPT-Account-Id'] = options.accountId
  let response: Response
  try {
    response = await fetch(BASE + path + (options.query ? '?' + options.query : ''), {
      method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
    })
  } catch {
    return { status: 0, data: null }
  }
  const raw = await response.text().catch(() => '')
  if (raw.length > 512 * 1024) return { status: response.status, data: null }
  let data: JsonObject | null = null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isObject(parsed)) data = parsed
  } catch {
    // HTML challenge page or empty body.
  }
  return { status: response.status, data }
}

async function handle(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: '请使用 POST 提交。' }, 405, { Allow: 'POST' })
  const data = await body(request, 16384)
  const token = typeof data.accessToken === 'string' ? data.accessToken : ''
  if (token.length < 40 || token.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
    return json({ error: '请粘贴完整的 Session JSON（包含 accessToken）。', code: 'missing_token' }, 400)

  const [me, check] = await Promise.all([
    upstream(token, ME_ROUTE),
    upstream(token, CHECK_ROUTE, { query: 'timezone_offset_min=-480' }),
  ])
  if (me.status === 401 || check.status === 401)
    return json({ error: 'Session 已过期，请重新登录 ChatGPT 后复制新的 Session。', code: 'session_expired' }, 401)
  if (me.status === 429 || check.status === 429)
    return json({ error: '查询过于频繁，请稍后重试。', code: 'upstream_busy' }, 429)
  if (me.status !== 200 || !me.data)
    return json({ error: 'ChatGPT 暂时没有响应，请稍后重试。', code: me.status === 403 ? 'upstream_blocked' : 'upstream_unavailable' }, 502)

  const accountId = tokenAccountId(token) ?? pickAccountEntry(check.data, null)?.id ?? null
  let subscriptions: unknown = null
  if (accountId) {
    const sub = await upstream(token, SUBSCRIPTIONS_ROUTE, {
      query: 'account_id=' + encodeURIComponent(accountId),
      accountId,
    })
    if (sub.status === 200 && sub.data) subscriptions = sub.data
  }

  return json(summarizeAccountStatus({
    me: me.data,
    check: check.status === 200 ? check.data : null,
    subscriptions,
    accountId,
    now: Date.now(),
  }))
}

export async function accountStatus(request: Request): Promise<Response> {
  try {
    return await handle(request)
  } catch (caught) {
    if (caught instanceof ApiError) return json({ error: caught.message }, caught.status)
    return json({ error: '订阅查询暂时不可用，请稍后重试。', code: 'upstream_unavailable' }, 502)
  }
}
