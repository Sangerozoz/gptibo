// ZovoCard direct-recharge API client.
//
// Scope: read plans, preflight a credential, create a direct order, query its
// status, cancel a queued order and read the account balance. Deliberately
// minimal — the CDK / card / proxy APIs are not used by this product line.
//
// Two rules from the vendor docs drive the design:
//   1. HTTP 202 from /orders means "accepted/queued", never "recharged". We
//      always poll to a terminal status before marking an order successful.
//   2. Idempotency is keyed by client_request_id (and optionally the standard
//      Idempotency-Key). Retries must reuse the exact same values.
import { boundedResponseText } from '../bounded-response.ts'
import { ApiError, type Env } from '../platform.ts'
import { channelSecret } from '../channels.ts'

export const ZOVO_BASES = [
  'https://sandbox.zovocard.com/openapi/v1',
  'https://zovocard.com/openapi/v1',
] as const
export const SANDBOX_BASE = ZOVO_BASES[0]
export const PRODUCTION_BASE = ZOVO_BASES[1]

// Optional fixed-IP relay for ZovoCard API calls. ZovoCard enforces an IP
// allowlist on API keys; Cloudflare Worker egress IPs are neither fixed nor
// published, so calls can be sent through a tiny relay with a static public
// IP (see docs/直充中转部署.md). The relay only changes the transport target;
// the channel base (and therefore the encrypted-secret AAD) stays the official
// ZovoCard URL.
export type Relay = { origin: string; token: string }

function relayConfig(env: Env): Relay | undefined {
  const raw = env.ZOVO_RELAY_URL?.trim()
  if (!raw) return undefined
  let url: URL
  try { url = new URL(raw) } catch { throw new ApiError('直充中转地址配置无效。', 503) }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/'))
    throw new ApiError('直充中转地址配置无效。', 503)
  const token = env.ZOVO_RELAY_TOKEN ?? ''
  if (!/^[!-~]{16,256}$/.test(token)) throw new ApiError('直充中转令牌未配置。', 503)
  return { origin: url.origin, token }
}

function relayUrl(relay: Relay, base: string) {
  const url = new URL(base)
  const prefix = url.hostname === 'sandbox.zovocard.com' ? '/sandbox' : url.hostname === 'zovocard.com' ? '/prod' : null
  if (!prefix) throw new ApiError('直充中转不支持该渠道地址。', 503)
  return relay.origin + prefix + url.pathname
}

export type Credential = { mode: 'session'; session: string }

type Envelope = { code?: number; msg?: string; data?: unknown; error_code?: string }

export type Plan = {
  key: string
  checkout_amount_minor?: number
  purchasable?: boolean
  acc_plan_key?: string
}
export type Preflight = {
  email?: string
  currentPlan?: string
  eligible?: boolean
  blocking_reason?: string | null
  promotions?: Record<string, { eligible?: boolean; amount_minor?: number; list_amount_minor?: number; discount_percent?: number; kind?: string }>
  preflight_token?: string
  pricing_version?: number
  warnings?: Array<{ code?: string; missing?: string[] }>
}
export type SupplierOrder = {
  id?: number
  plan?: string
  source?: string
  status?: string
  service_fee_minor?: number
  quoted_amount_minor?: number
  currency?: string
  client_request_id?: string
  fallback_tier_usd?: number
  completed_at?: string | null
}
export type OrderDetail = { order?: SupplierOrder; events?: Array<{ status?: string; created_at?: string }> }

const TERMINAL_OK = 'completed'
const TERMINAL_FAIL = new Set(['declined', 'failed_precharge', 'cancelled', 'failed'])
export const isTerminal = (status: string | undefined) =>
  status === TERMINAL_OK || TERMINAL_FAIL.has(status ?? '')
export const isSuccess = (status: string | undefined) => status === TERMINAL_OK

export function isZovoBase(base: unknown): base is (typeof ZOVO_BASES)[number] {
  return typeof base === 'string' && (ZOVO_BASES as readonly string[]).includes(base)
}

export type Auth = { base: string; key: string; relay?: Relay }

// Resolve the API key for a channel row that points at a ZovoCard base.
export async function zovoAuth(env: Env, channelId: string, expectedBase?: (typeof ZOVO_BASES)[number]) {
  const row = await env.INTEREST_DB.prepare('SELECT id,base FROM api_channels WHERE id=?')
    .bind(channelId).first<{ id: string; base: string }>()
  if (!row) throw new ApiError('直充渠道不存在。', 409)
  if (!isZovoBase(row.base)) throw new ApiError('直充渠道地址不是 ZovoCard。', 409)
  if (expectedBase && row.base !== expectedBase) throw new ApiError('直充渠道环境与当前配置不一致。', 409)
  const key = await channelSecret(env, row.id, row.base)
  if (!/^[!-~]{1,4096}$/.test(key)) throw new ApiError('直充渠道密钥无效。', 409)
  const relay = relayConfig(env)
  return relay ? { base: row.base, key, relay } : { base: row.base, key }
}

export function zovoAuthWithKey(env: Env, base: (typeof ZOVO_BASES)[number], key: string): Auth {
  const relay = relayConfig(env)
  return relay ? { base, key, relay } : { base, key }
}

async function call<T>(
  auth: Auth,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; idempotency?: string } = {},
): Promise<T> {
  const method = init.method ?? 'GET'
  const rawBody = init.body === undefined ? undefined : JSON.stringify(init.body)
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-API-Key': auth.key,
  }
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json'
  if (init.idempotency) headers['Idempotency-Key'] = init.idempotency
  const target = auth.relay ? relayUrl(auth.relay, auth.base) + path : auth.base + path
  if (auth.relay) headers['X-Relay-Token'] = auth.relay.token
  let res: Response
  try {
    res = await fetch(target, {
      method,
      headers,
      body: rawBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(method === 'POST' && path.includes('/orders') ? 90000 : 20000),
    })
  } catch (e) {
    throw new ApiError(
      e instanceof Error && /timeout/i.test(e.message)
        ? '直充渠道响应超时，请稍后刷新订单。'
        : '直充渠道连接失败，请稍后重试。',
      502,
    )
  }
  const text = await boundedResponseText(res, 1000000)
  if (text.includes(auth.key)) throw new ApiError('渠道返回内容异常。', 502)
  let envRes: Envelope
  try { envRes = JSON.parse(text) as Envelope } catch { throw new ApiError('直充渠道未返回有效数据。', 502) }
  // error_code is authoritative when present.
  const errorCode = typeof envRes.error_code === 'string' ? envRes.error_code : undefined
  if (!res.ok || (typeof envRes.code === 'number' && envRes.code !== 0) || errorCode) {
    const isUpstream5xx = res.status >= 500
    const status =
      errorCode === 'DIRECT_PRODUCT_DISABLED' ||
      errorCode === 'GPT_PRICE_UNCONFIRMED' ||
      (!isUpstream5xx && Boolean(errorCode || (typeof envRes.code === 'number' && envRes.code !== 0)))
        ? 409
        : 502
    const detail = errorCode && envRes.msg && envRes.msg !== errorCode ? `${errorCode}: ${envRes.msg}` : (errorCode || envRes.msg || '直充渠道返回错误。')
    throw new ApiError(detail, status)
  }
  return (envRes.data ?? {}) as T
}

export async function plans(auth: Auth, product: 'gpt' | 'grok' | 'claude') {
  const data = await call<{ registry?: Plan[] }>(auth, `/gpt-direct/plans?product=${product}`)
  const registry = Array.isArray(data.registry) ? data.registry : []
  return registry.filter(p => p && typeof p.key === 'string')
}

export async function preflight(
  auth: Auth,
  credential: Credential,
  payment: { country: string; currency: string },
  options: { product?: 'gpt' | 'grok' | 'claude'; plan?: string } = {},
) {
  const body: Record<string, unknown> = {
    credential,
    payment_country: payment.country,
    payment_currency: payment.currency,
  }
  if (options.product) body.product = options.product
  if (options.plan) body.plan = options.plan
  return call<Preflight>(auth, '/gpt-direct/preflight', { method: 'POST', body })
}

export async function createOrder(
  auth: Auth,
  input: {
    cardId: number
    product: 'gpt' | 'grok' | 'claude'
    plan: string
    credential: Credential
    clientRequestId: string
    payment: { country: string; currency: string }
    preflightToken?: string
    pricingVersion?: number
    priceOverrideUsd?: number
  },
) {
  const body: Record<string, unknown> = {
    card_id: input.cardId,
    product: input.product,
    plan: input.plan,
    payment_country: input.payment.country,
    payment_currency: input.payment.currency,
    credential: input.credential,
    client_request_id: input.clientRequestId,
  }
  if (input.preflightToken) body.preflight_token = input.preflightToken
  if (input.pricingVersion !== undefined) body.pricing_version = input.pricingVersion
  if (input.priceOverrideUsd !== undefined) body.price_override_usd = input.priceOverrideUsd
  return call<SupplierOrder>(auth, '/gpt-direct/orders', {
    method: 'POST',
    body,
    idempotency: input.clientRequestId,
  })
}

export async function getOrder(auth: Auth, id: number) {
  return call<OrderDetail>(auth, `/gpt-direct/orders/${id}`)
}

export async function cancelOrder(auth: Auth, id: number) {
  return call<{ pending?: boolean }>(auth, `/gpt-direct/orders/${id}/cancel`, { method: 'POST', body: {} })
}

export async function balance(auth: Auth) {
  const data = await call<{ spendable_balance?: number; balance?: number; wallet_balance?: number }>(auth, '/balance')
  const value = data.spendable_balance ?? data.balance ?? data.wallet_balance
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ApiError('无法读取直充账户余额。', 502)
  return value
}

export type ZovoCardInfo = {
  id: number
  vmCardId?: string
  label?: string
  last4?: string
  currency?: string
  balance?: number
  status?: string
  active: boolean
  googleChatgptBlocked?: boolean
}

const INACTIVE_CARD_STATUSES = new Set([
  'frozen',
  'frozen_by_admin',
  'freeze',
  'suspended',
  'disabled',
  'closed',
  'cancelled',
  'canceled',
  'terminated',
  'expired',
  'inactive',
  'locked',
  'banned',
  'deleted',
  '0',
])

function readNumberField(raw: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = raw[key]
    if (typeof val === 'number' && Number.isFinite(val)) return val
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return undefined
}

function readStringField(raw: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = raw[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function normalizeCardInfo(raw: unknown): ZovoCardInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const item = raw as Record<string, unknown>
  const id = typeof item.id === 'number' ? item.id : typeof item.id === 'string' && /^[1-9]\d*$/.test(item.id.trim()) ? Number(item.id.trim()) : NaN
  if (!Number.isSafeInteger(id) || id <= 0) return null

  const vmCardId = readStringField(item, ['vm_card_id', 'card_id'])
  const label = readStringField(item, ['label', 'remark', 'card_name', 'alias', 'nickname', 'name'])
  const rawPan = readStringField(item, ['last4', 'card_last4', 'card_number', 'masked_pan', 'pan'])
  const last4 = rawPan ? rawPan.replace(/\D/g, '').slice(-4) || undefined : undefined
  const currency = readStringField(item, ['currency', 'card_currency'])?.toUpperCase()
  const balance = readNumberField(item, ['available_amount', 'available_balance', 'balance', 'remaining_balance', 'card_balance', 'spendable_balance'])
  const rawStatus = item.status ?? item.card_status ?? item.state
  const status = typeof rawStatus === 'string'
    ? rawStatus.trim()
    : typeof rawStatus === 'number'
      ? String(rawStatus)
      : undefined
  const active = typeof rawStatus === 'boolean'
    ? rawStatus
    : status
      ? !INACTIVE_CARD_STATUSES.has(status.toLowerCase())
      : true

  const googleChatgptBlocked = item.google_chatgpt_blocked === true

  return { id, vmCardId, label, last4, currency, balance, status, active, ...(googleChatgptBlocked ? { googleChatgptBlocked: true } : {}) }
}

export async function listCards(auth: Auth): Promise<ZovoCardInfo[]> {
  const out: ZovoCardInfo[] = []
  const seen = new Set<number>()
  for (let page = 1; page <= 5; page++) {
    const data = await call<{ list?: unknown[]; cards?: unknown[]; items?: unknown[]; total?: number }>(
      auth,
      `/cards?page=${page}&page_size=100`,
    )
    const list = Array.isArray(data.list)
      ? data.list
      : Array.isArray(data.cards)
        ? data.cards
        : Array.isArray(data.items)
          ? data.items
          : []
    for (const raw of list) {
      const card = normalizeCardInfo(raw)
      if (card && !seen.has(card.id)) {
        seen.add(card.id)
        out.push(card)
      }
    }
    if (list.length < 100) break
  }
  return out
}

export async function resolveCardId(auth: Auth, raw: string): Promise<number> {
  const trimmed = raw.trim()
  if (/^[1-9]\d*$/.test(trimmed)) return Number(trimmed)
  const cards = await listCards(auth)
  const hit = cards.find(item => item.vmCardId === trimmed)
  if (hit?.id) return hit.id
  throw new ApiError('未在直充账户中找到配置的卡片 ID。', 409)
}
