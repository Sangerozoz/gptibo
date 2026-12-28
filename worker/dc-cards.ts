// Direct-recharge card issuing and verification.
//
// Parallel to sms-cards.ts but binds a fixed catalog plan instead of a country.
// The plaintext is AES-GCM encrypted at rest with SMS_CARD_KEY (AAD = card id)
// and only its SHA-256 digest is used for lookup, so a database leak cannot
// reveal redeemable codes. Admin reveal re-derives the plaintext and checks it
// against the stored digest before returning it.
import { ApiError, body, hash, json, type Env, type Value } from './platform.ts'
import { confirmRiskChange } from './admin-auth.ts'

const encode = new TextEncoder()
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size))
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const randomPrefix = () => Array.from(random(4), v => alphabet[v % 32]).join('')

// Plans that can be issued as direct-recharge cards. Keeping this list explicit
// prevents an admin form from accidentally minting a card for a 5SIM or legacy
// recharge plan, which would break the routing assumptions in dc.ts.
export const DC_PLANS = [
  { id: 'zc-gpt-plus', product: 'gpt' as const, tier: 'plus', label: 'ChatGPT Plus', minCardUsd: 20 },
  { id: 'zc-gpt-pro5x', product: 'gpt' as const, tier: 'pro_5x', label: 'ChatGPT Pro 5×', minCardUsd: 100 },
  { id: 'zc-gpt-pro20x', product: 'gpt' as const, tier: 'pro_20x', label: 'ChatGPT Pro 20×', minCardUsd: 200 },
  { id: 'zc-gpt-pro50x', product: 'gpt' as const, tier: 'pro_50x', label: 'ChatGPT Pro 50×', minCardUsd: 500 },
  { id: 'zc-gpt-go', product: 'gpt' as const, tier: 'go', label: 'ChatGPT Go（隐藏套餐）', minCardUsd: 6 },
  { id: 'zc-gpt-credit250', product: 'gpt' as const, tier: 'credit250', label: 'GPT 积分 · 250', minCardUsd: 10 },
  { id: 'zc-gpt-credit500', product: 'gpt' as const, tier: 'credit500', label: 'GPT 积分 · 500', minCardUsd: 20 },
  { id: 'zc-gpt-credit1000', product: 'gpt' as const, tier: 'credit1000', label: 'GPT 积分 · 1000', minCardUsd: 40 },
  { id: 'zc-gpt-credit2500', product: 'gpt' as const, tier: 'credit2500', label: 'GPT 积分 · 2500', minCardUsd: 100 },
  { id: 'zc-gpt-credit5000', product: 'gpt' as const, tier: 'credit5000', label: 'GPT 积分 · 5000', minCardUsd: 200 },
  { id: 'zc-gpt-credit25000', product: 'gpt' as const, tier: 'credit25000', label: 'GPT 积分 · 25000', minCardUsd: 1000 },
  { id: 'zc-grok-plus', product: 'grok' as const, tier: 'plus_monthly', label: 'Grok Plus 月付', minCardUsd: 8 },
  { id: 'zc-grok-premium', product: 'grok' as const, tier: 'premium_monthly', label: 'Grok Premium 月付', minCardUsd: 30 },
  { id: 'zc-grok-super', product: 'grok' as const, tier: 'super_monthly', label: 'Grok Super 月付', minCardUsd: 100 },
  { id: 'zc-grok-ultra', product: 'grok' as const, tier: 'ultra_monthly', label: 'Grok Ultra 月付', minCardUsd: 200 },
] as const
export type DcPlanId = (typeof DC_PLANS)[number]['id']
export const isDcPlan = (value: unknown): value is DcPlanId =>
  typeof value === 'string' && DC_PLANS.some(p => p.id === value)
export function dcPlanRoute(plan: DcPlanId) {
  return DC_PLANS.find(p => p.id === plan)!
}
export type DcRegion = { country: string; currency: string; label: string }
export const DC_PAYMENT_REGIONS: Record<'gpt' | 'grok', readonly DcRegion[]> = {
  gpt: [
    { country: 'PH', currency: 'PHP', label: '菲律宾 (PH · PHP)' },
    { country: 'EG', currency: 'EGP', label: '埃及 (EG · EGP)' },
    { country: 'CL', currency: 'CLP', label: '智利 (CL · CLP)' },
    { country: 'MX', currency: 'MXN', label: '墨西哥 (MX · MXN)' },
    { country: 'JP', currency: 'JPY', label: '日本 (JP · JPY)' },
    { country: 'SE', currency: 'SEK', label: '瑞典 (SE · SEK)' },
    { country: 'DE', currency: 'EUR', label: '德国 (DE · EUR)' },
    { country: 'US', currency: 'USD', label: '美国 (US · USD)' },
  ],
  grok: [
    { country: 'US', currency: 'USD', label: '美国 (US · USD)' },
    { country: 'HK', currency: 'USD', label: '中国香港 (HK · USD)' },
    { country: 'NG', currency: 'USD', label: '尼日利亚 (NG · USD)' },
    { country: 'MX', currency: 'USD', label: '墨西哥 (MX · USD)' },
    { country: 'BR', currency: 'USD', label: '巴西 (BR · USD)' },
    { country: 'IL', currency: 'USD', label: '以色列 (IL · USD)' },
  ],
} as const

// GPT uses PH/PHP by vendor default; Grok is a USD fixed-price product and must
// be sent as US/USD by default or the vendor rejects the PHP default.
export function dcPayment(plan: DcPlanId) {
  const product = dcPlanRoute(plan).product
  const def = DC_PAYMENT_REGIONS[product][0]
  return { country: def.country, currency: def.currency }
}

export function resolveDcPayment(plan: DcPlanId, country?: string | null) {
  const product = dcPlanRoute(plan).product
  const list = DC_PAYMENT_REGIONS[product]
  if (typeof country === 'string' && country.trim()) {
    const upper = country.trim().toUpperCase()
    const hit = list.find(r => r.country === upper)
    if (hit) return { country: hit.country, currency: hit.currency }
  }
  return { country: list[0].country, currency: list[0].currency }
}

// Region-aware zero-decline card balance floor (USD).
// Calibrated to actual regional checkout costs (e.g. PH Plus ~₱982 ≈ $17,
// PH Pro 20x ~₱8,920 ≈ $152) so cards with sufficient funds for low-price
// regions are not falsely blocked while clearly underfunded cards never hit
// ZovoCard createOrder.
const PH_GPT_MIN_USD: Partial<Record<DcPlanId, number>> = {
  'zc-gpt-go': 5,
  'zc-gpt-plus': 17,
  'zc-gpt-pro5x': 95,
  'zc-gpt-pro20x': 150,
  'zc-gpt-pro50x': 480,
}
const LOW_FX_GPT_MIN_USD: Partial<Record<DcPlanId, number>> = {
  'zc-gpt-go': 4,
  'zc-gpt-plus': 15,
  'zc-gpt-pro5x': 80,
  'zc-gpt-pro20x': 140,
  'zc-gpt-pro50x': 420,
}
const LOW_FX_GPT_COUNTRIES = new Set(['EG', 'CL', 'MX', 'JP'])

export function dcMinCardUsd(plan: DcPlanId, payment: { country: string; currency: string }) {
  const route = dcPlanRoute(plan)
  if (route.product === 'gpt') {
    const upper = payment.country.toUpperCase()
    if (upper === 'PH' && PH_GPT_MIN_USD[plan] !== undefined) return PH_GPT_MIN_USD[plan]!
    if (LOW_FX_GPT_COUNTRIES.has(upper) && LOW_FX_GPT_MIN_USD[plan] !== undefined) return LOW_FX_GPT_MIN_USD[plan]!
  }
  return route.minCardUsd
}

async function cardKey(env: Env) {
  const secret = env.SMS_CARD_KEY
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new ApiError('卡密加密密钥未配置。', 503)
  const raw = Uint8Array.from(secret.match(/../g)!, part => parseInt(part, 16))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function seal(key: CryptoKey, plan: string, prefix: string) {
  const id = crypto.randomUUID()
  const code = (prefix || randomPrefix()) + '-' + plan.replace(/^zc-/, '').toUpperCase() + '-' + hex(random(16)).toUpperCase()
  const iv = random(12)
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encode.encode(id) },
    key,
    encode.encode(code),
  )
  return {
    code,
    record: {
      id,
      prefix: code.slice(0, 4),
      suffix: code.slice(-6),
      digest: await hash(code),
      plan,
      ciphertext: btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted))),
    },
  }
}

async function reveal(env: Env, row: { id: string; ciphertext: string; digest: string }) {
  const key = await cardKey(env)
  const bytes = Uint8Array.from(atob(row.ciphertext), c => c.charCodeAt(0))
  let code: string
  try {
    code = new TextDecoder().decode(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encode.encode(row.id) },
      key,
      bytes.slice(12),
    ))
  } catch { throw new ApiError('无法读取卡密内容。', 409) }
  if (await hash(code) !== row.digest) throw new ApiError('卡密校验失败。', 409)
  return code
}

// Verify a submitted code and return just the bound plan + card id. Never
// reveals the plaintext to the buyer; the order insert locks the card by id.
export async function availableCard(env: Env, input: unknown) {
  if (typeof input !== 'string') throw new ApiError('卡密格式无效。', 409)
  const code = input.trim().toUpperCase()
  if (!code || code.length > 128) throw new ApiError('卡密格式无效。', 409)
  const digest = await hash(code)
  const now = Date.now()
  const row = await env.INTEREST_DB.prepare(
    `SELECT id,plan,ciphertext,digest,suffix FROM dc_cards
     WHERE digest=? AND status='available' AND state='enabled'
       AND (expires_at IS NULL OR expires_at>?)
       AND NOT EXISTS(SELECT 1 FROM orders WHERE dc_card_id=dc_cards.id AND sms_card_state='banned')`,
  ).bind(digest, now).first<{ id: string; plan: string; ciphertext: string; digest: string; suffix: string }>()
  if (!row) throw new ApiError('卡密不可用，请核对后重试。', 409)
  // Confirm the submitted plaintext actually matches the stored ciphertext, so
  // a stolen digest cannot be replayed as a card.
  const original = await reveal(env, row)
  if (original.toUpperCase() !== code) throw new ApiError('卡密不可用，请核对后重试。', 409)
  return { id: row.id, plan: row.plan, suffix: row.suffix }
}

function listCards(request: Request, env: Env) {
  const p = new URL(request.url).searchParams
  const page = Math.max(1, Math.min(1000000, Math.trunc(Number(p.get('page')) || 1)))
  const pageSize = 20
  const filters: string[] = []
  const args: Value[] = []
  const now = Date.now()
  const expired = "(status!='used' AND expires_at IS NOT NULL AND expires_at<=?)"
  const tab = p.get('status')
  if (tab === 'banned') {
    filters.push(`(state='banned' OR ${expired})`)
    args.push(now)
  } else if (tab === 'disabled') {
    filters.push(`state='disabled' AND status!='used' AND NOT ${expired}`)
    args.push(now)
  } else if (tab === 'used') {
    filters.push("status='used'")
  } else if (tab === 'available' || tab === 'locked') {
    filters.push(`state='enabled' AND status=? AND NOT ${expired}`)
    args.push(tab, now)
  }
  const plan = p.get('plan')
  if (plan && isDcPlan(plan)) { filters.push('plan=?'); args.push(plan) }
  const query = p.get('q')?.trim().toUpperCase()
  if (query) {
    filters.push('(instr(prefix,?)>0 OR instr(suffix,?)>0)')
    args.push(query, query)
  }
  const where = filters.length ? ' WHERE ' + filters.join(' AND ') : ''
  const db = env.INTEREST_DB
  return (async () => {
    const count = await db.prepare('SELECT COUNT(*) AS n FROM dc_cards' + where).bind(...args).first<{ n: number }>()
    const rows = await db.prepare(
      `SELECT id,prefix,suffix,plan,payment_country AS paymentCountry,payment_currency AS paymentCurrency,
        status,state,expires_at AS expiresAt,created_at AS createdAt,order_id AS orderId,
        ciphertext IS NOT NULL AS copyable FROM dc_cards${where}
       ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`,
    ).bind(...args, pageSize, (page - 1) * pageSize).all<{
      plan: string
      paymentCountry: string | null
      paymentCurrency: string | null
      copyable: number
      expiresAt: number | null
      status: string
      state: string
    }>()
    return json({
      cards: rows.results.map(r => {
        const resolved = isDcPlan(r.plan) ? resolveDcPayment(r.plan, r.paymentCountry) : { country: r.paymentCountry ?? '', currency: r.paymentCurrency ?? '' }
        return {
          ...r,
          paymentCountry: resolved.country,
          paymentCurrency: resolved.currency,
          copyable: !!r.copyable && r.status === 'available' && r.state !== 'banned' && (r.expiresAt === null || r.expiresAt > now),
        }
      }),
      total: count?.n ?? 0, page, pageSize, plans: DC_PLANS, regions: DC_PAYMENT_REGIONS,
    })
  })()
}

export async function dcCards(request: Request, env: Env) {
  if (request.method === 'GET') return listCards(request, env)
  if (request.method !== 'POST') throw new ApiError('请求方式不支持。', 405)
  const db = env.INTEREST_DB, now = Date.now()
  const data = await body(request)
  const audit = (action: string, target: string, note: string) => db.prepare(
    'INSERT INTO admin_audit(id,action,target_id,note,created_at) VALUES (?,?,?,?,?)',
  ).bind(crypto.randomUUID(), 'dc-card-' + action, target, note, now)

  if (data.action === 'generate') {
    const plan = data.plan
    if (!isDcPlan(plan)) throw new ApiError('请选择有效的直充商品与档位。')
    const product = dcPlanRoute(plan).product
    const rawCountry = typeof data.paymentCountry === 'string' ? data.paymentCountry.trim().toUpperCase() : ''
    if (rawCountry && !DC_PAYMENT_REGIONS[product].some(r => r.country === rawCountry)) {
      throw new ApiError('请选择当前商品支持的付款地区。')
    }
    const payment = resolveDcPayment(plan, rawCountry || undefined)
    const count = data.count, days = data.days
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100 ||
        typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 3650)
      throw new ApiError('数量限 1 至 100 张，有效期限 1 至 3650 天。')
    if (typeof data.prefix !== 'string' || (data.prefix !== '' && !/^[A-Za-z0-9]{4}$/.test(data.prefix)))
      throw new ApiError('前缀请留空或输入 4 位字母、数字。')
    await confirmRiskChange(env, data.totp)
    const key = await cardKey(env), prefix = data.prefix.toUpperCase()
    const cards = await Promise.all(Array.from({ length: count }, () => seal(key, plan, prefix)))
    await db.batch([
      db.prepare(`INSERT INTO dc_cards(id,digest,suffix,prefix,plan,payment_country,payment_currency,ciphertext,expires_at,created_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.digest'),json_extract(value,'$.suffix'),
          json_extract(value,'$.prefix'),?,?,?,json_extract(value,'$.ciphertext'),?,? FROM json_each(?)`)
        .bind(plan, payment.country, payment.currency, now + days * 86400000, now, JSON.stringify(cards.map(c => c.record))),
      audit('generate', cards[0].record.id, JSON.stringify({ count, plan, days, paymentCountry: payment.country, paymentCurrency: payment.currency })),
    ])
    return json({ codes: cards.map(c => c.code) })
  }

  const id = data.id
  if (typeof id !== 'string') throw new ApiError('卡密编号无效。')
  if (data.action === 'reveal') {
    const row = await db.prepare('SELECT id,ciphertext,digest,status,state FROM dc_cards WHERE id=?')
      .bind(id).first<{ id: string; ciphertext: string; digest: string; status: string; state: string }>()
    if (!row) throw new ApiError('卡密不存在。', 404)
    if (row.status !== 'available' || row.state === 'banned') throw new ApiError('仅可查看未使用的卡密。', 409)
    await confirmRiskChange(env, data.totp)
    await audit('reveal', id, '管理员查看卡密').run()
    return json({ code: await reveal(env, row) })
  }
  if (data.action === 'set-state' && (data.state === 'disabled' || data.state === 'enabled' || data.state === 'banned')) {
    const row = await db.prepare('SELECT id,status,state,order_id,expires_at FROM dc_cards WHERE id=?')
      .bind(id).first<{ id: string; status: string; state: string; order_id: string | null; expires_at: number | null }>()
    if (!row) throw new ApiError('卡密不存在。', 404)
    if (row.status === 'used') throw new ApiError('已使用的卡密不可修改状态。', 409)
    if (row.state === 'banned') throw new ApiError('已作废的卡密永久失效，无法再次修改。', 409)
    if (row.expires_at !== null && row.expires_at <= now && data.state !== 'banned')
      throw new ApiError('已过期的卡密无法停用或启用。', 409)

    if (data.state === 'disabled') {
      if (row.state !== 'enabled') throw new ApiError('该卡密当前已是停用状态。', 409)
      await confirmRiskChange(env, data.totp)
      const statements = [
        db.prepare("UPDATE dc_cards SET state='disabled' WHERE id=?").bind(id),
        audit('disable', id, row.status === 'locked' ? '管理员临时停用使用中卡密' : '管理员临时停用卡密'),
      ]
      if (row.status === 'locked' && row.order_id) {
        statements.push(
          db.prepare("UPDATE orders SET sms_card_state='disabled',updated_at=? WHERE id=?").bind(now, row.order_id),
        )
      }
      await db.batch(statements)
      return json({ ok: true, state: 'disabled' })
    }

    if (data.state === 'enabled') {
      if (row.state !== 'disabled') throw new ApiError('仅可重新启用处于停用状态的卡密。', 409)
      await confirmRiskChange(env, data.totp)
      const statements = [
        db.prepare("UPDATE dc_cards SET state='enabled' WHERE id=?").bind(id),
        audit('enable', id, row.status === 'locked' ? '管理员重新启用使用中卡密' : '管理员重新启用卡密'),
      ]
      if (row.status === 'locked' && row.order_id) {
        statements.push(
          db.prepare("UPDATE orders SET sms_card_state=NULL,updated_at=? WHERE id=? AND sms_card_state='disabled'").bind(now, row.order_id),
        )
      }
      await db.batch(statements)
      return json({ ok: true, state: 'enabled' })
    }

    // Permanent void (banned): wipes ciphertext and closes any unsubmitted order.
    await confirmRiskChange(env, data.totp)
    const statements = [
      db.prepare("UPDATE dc_cards SET state='banned',ciphertext=NULL WHERE id=?").bind(id),
      audit('ban', id, row.status === 'locked' ? '管理员永久作废使用中卡密' : '管理员永久作废卡密'),
    ]
    if (row.status === 'locked' && row.order_id) {
      statements.push(
        db.prepare("UPDATE orders SET sms_card_state='banned',redemption_blocked=1,updated_at=? WHERE id=?").bind(now, row.order_id),
        db.prepare("UPDATE dc_orders SET phase='returned',error_code='card_banned',updated_at=? WHERE order_id=? AND phase='ready'").bind(now, row.order_id),
        db.prepare("UPDATE orders SET status='cancelled',version=version+1,updated_at=? WHERE id=? AND status IN ('session','paid','pending')").bind(now, row.order_id),
      )
    }
    await db.batch(statements)
    return json({ ok: true, state: 'banned' })
  }
  throw new ApiError('未找到卡密操作。', 404)
}
