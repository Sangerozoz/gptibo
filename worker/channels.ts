import { ApiError, body, json, type Env } from './platform.ts'
import { boundedResponseText } from './bounded-response.ts'
import {
  fivesimCheck,
  fivesimCancel,
  fivesimProfile,
} from './fivesim/client.ts'

const five = 'https://5sim.net/v1'
const enc = new TextEncoder()
type Channel = { id: string; name: string; base: string; ciphertext: string }

function bases(env: Env) {
  const extra = (env.CHANNEL_BASES || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
  return [
    ...new Set([
      five,
      ...extra.filter((s) =>
        /^https:\/\/[\w.-]+\.[a-z]{2,}(\/[\w-]+)*$/.test(s),
      ),
    ]),
  ]
}

async function vault(env: Env, id: string, base: string) {
  const secret = env.CHANNEL_MASTER_KEY
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret))
    throw new ApiError('请配置 CHANNEL_MASTER_KEY。', 503)
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(secret.match(/../g)!, (x) => parseInt(x, 16)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  )
  const additionalData = enc.encode(JSON.stringify([id, base]))
  return {
    async seal(value: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const bytes = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData },
        key,
        enc.encode(value),
      )
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)))
    },
    async open(value: string) {
      try {
        const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
        return new TextDecoder().decode(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData },
            key,
            bytes.slice(12),
          ),
        )
      } catch {
        throw new ApiError('无法读取密钥，请重新填写。', 409)
      }
    },
  }
}

function invalid(): never {
  throw new ApiError('渠道返回的数据格式不匹配。', 502)
}
function record(x: unknown) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) invalid()
  return x as Record<string, unknown>
}
function amount(x: unknown) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) invalid()
  return x
}
function product(name: unknown, code: unknown, price: unknown, stock: unknown) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof code !== 'string' ||
    !Number.isSafeInteger(stock)
  )
    invalid()
  return { name, code, price: amount(price), stock: amount(stock) }
}

async function read(base: string, path: string, key?: string) {
  try {
    const res = await fetch(base + path, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: {
        Accept: 'application/json',
        ...(key ? { 'X-API-Key': key } : {}),
      },
    })
    if (!res.ok)
      throw new ApiError(
        [401, 403].includes(res.status)
          ? '密钥无效或权限不足。'
          : '渠道响应异常，HTTP ' + res.status,
        502,
      )
    const raw = await boundedResponseText(res, 2000000)
    if (key && raw.includes(key)) invalid()
    return record(JSON.parse(raw))
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError(
      e instanceof SyntaxError
        ? '渠道未返回 JSON。'
        : e instanceof Error && /certificate|tls/i.test(e.message)
          ? '渠道 TLS 证书验证失败。'
          : e instanceof Error && /large/i.test(e.message)
            ? '报价过大。'
            : '渠道网络连接失败，请检查网络或稍后重试。',
      502,
    )
  }
}

export async function channels(request: Request, env: Env) {
  const db = env.INTEREST_DB
  const allowed = bases(env)
  if (request.method === 'GET') {
    const { results } = await db
      .prepare('SELECT id,name,base FROM api_channels ORDER BY rowid DESC')
      .all()
    return json({ channels: results, bases: allowed })
  }
  if (request.method !== 'POST') throw new ApiError('方法不支持。', 405)
  const { action, id, name, base, key, country } = await body(request, 8192)
  if (action === 'add' || action === 'rotate') {
    if (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key))
      throw new ApiError('请填写有效的 API 密钥。')
  }
  if (action === 'add') {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 40 ||
      typeof base !== 'string' ||
      !allowed.includes(base)
    )
      throw new ApiError('请检查渠道名称与地址。')
    const uid = crypto.randomUUID()
    const cipher = await (await vault(env, uid, base)).seal(String(key))
    await db
      .prepare(
        'INSERT INTO api_channels(id,name,base,ciphertext) VALUES(?,?,?,?) ON CONFLICT(name) DO NOTHING',
      )
      .bind(uid, name.trim(), base, cipher)
      .run()
    if (
      !(await db
        .prepare('SELECT id FROM api_channels WHERE id=?')
        .bind(uid)
        .first())
    )
      throw new ApiError('渠道名称已存在。', 409)
    return json({ ok: true })
  }
  if (typeof id !== 'string') throw new ApiError('请选择渠道。')
  const row = await db
    .prepare('SELECT * FROM api_channels WHERE id=?')
    .bind(id)
    .first<Channel>()
  if (!row) throw new ApiError('渠道不存在。', 404)
  if (
    env.SMS_DEMO_DISABLED === 'true' &&
    ['rotate', 'remove'].includes(String(action)) &&
    (await db
      .prepare(
        "SELECT slot FROM local_single_test WHERE channel_id=? AND phase NOT IN ('cancelled','ended')",
      )
      .bind(id)
      .first())
  )
    throw new ApiError(
      '测试卡已绑定此渠道，测试结束前不能更换密钥或移除。',
      409,
    )
  if (action === 'remove') {
    await db.prepare('DELETE FROM api_channels WHERE id=?').bind(id).run()
    return json({ ok: true })
  }
  if (!allowed.includes(row.base))
    throw new ApiError('地址已移出允许列表。', 403)
  const box = await vault(env, id, row.base)
  if (action === 'rotate') {
    await db
      .prepare('UPDATE api_channels SET ciphertext=? WHERE id=?')
      .bind(await box.seal(String(key)), id)
      .run()
    return json({ ok: true })
  }
  const token = await box.open(row.ciphertext)
  const sim = row.base === five
  if (action === 'test' || action === 'balance') {
    const balance = sim
      ? (await fivesimProfile({ ...env, FIVESIM_API_TOKEN: token })).balance
      : amount((await read(row.base, '/me', token)).wallet_balance)
    return json(action === 'test' ? { connected: true } : { balance })
  }
  if (action !== 'products') throw new ApiError('只支持只读查询。')
  if (sim) {
    if (typeof country !== 'string' || !/^[a-z]{2,40}$/.test(country))
      throw new ApiError('请填写英文国家代码。')
    const data = await read(five, '/guest/prices?country=' + country)
    if (!Object.keys(data).length) return json({ products: [] })
    const products = Object.entries(record(data[country])).flatMap(
      ([name, operators]) =>
        Object.entries(record(operators)).map(([code, value]) => {
          const quote = record(value)
          return product(name, code, quote.cost, quote.count)
        }),
    )
    return json({ products })
  }
  const { services } = await read(row.base, '/products', token)
  if (!Array.isArray(services)) invalid()
  const products = services.map((value) => {
    const item = record(value)
    return product(item.name, item.service_id, item.price, item.stock)
  })
  if (products.some((p) => p.name.includes(token) || p.code.includes(token)))
    invalid()
  return json({ products })
}

// Only the locally recorded receipt may be checked or cancelled. No purchase route.
export async function activationReceipt(request: Request, env: Env) {
  const db = env.INTEREST_DB
  const row = await db
    .prepare(
      `SELECT r.supplier_id,r.status,c.id,c.base,c.ciphertext,s.suffix
    FROM local_activation_receipt r JOIN api_channels c ON c.id=r.channel_id
    JOIN sms_cards s ON s.id=r.card_id WHERE r.slot=1`,
    )
    .first<
      Channel & { supplier_id: number | null; status: string; suffix: string }
    >()
  if (!row?.supplier_id) {
    if (request.method !== 'GET') throw new ApiError('没有可退的订单。', 409)
    return json({ status: row?.status ?? 'EMPTY' })
  }
  const id = row.supplier_id
  if (row.base !== five) throw new ApiError('渠道不匹配。', 409)
  if (request.method === 'POST') {
    const input = await body(request.clone())
    if (input.action === 'recordRefund') {
      if (
        input.id !== id ||
        row.status !== 'CANCELED' ||
        typeof input.amount !== 'string' ||
        !/^\d{1,6}(?:\.\d{1,4})?$/.test(input.amount)
      )
        throw new ApiError('请核对已取消的订单和退款金额。', 409)
      const units = Math.round(Number(input.amount) * 10000)
      const updated = await db
        .prepare(
          'UPDATE local_sms_reconciliation SET refund_units=?,recorded_at=? WHERE supplier_id=? AND cost_units>=? AND refund_units IS NULL RETURNING supplier_id',
        )
        .bind(units, Date.now(), id, units)
        .first()
      if (!updated) throw new ApiError('退款已登记或金额超过采购成本。', 409)
      return json({ ok: true })
    }
  }
  const token = await (await vault(env, row.id, five)).open(row.ciphertext)
  const auth = { ...env, FIVESIM_API_TOKEN: token }
  const cancel = request.method === 'POST'
  if (cancel) {
    const data = await body(request)
    if (data.action !== 'cancel' || data.id !== id)
      throw new ApiError('请核对订单编号。', 409)
  } else if (request.method !== 'GET') throw new ApiError('方法不支持。', 405)
  let order = await fivesimCheck(auth, id)
  if (order.product !== 'openai' || order.country !== 'mexico')
    throw new ApiError('订单信息不符。', 409)
  if (cancel && ['PENDING', 'RECEIVED'].includes(order.status)) {
    const lock = await db
      .prepare(
        "UPDATE local_activation_receipt SET status='CANCELLING',updated_at=? WHERE supplier_id=? AND status IN ('PENDING','RECEIVED') RETURNING slot",
      )
      .bind(Date.now(), id)
      .first()
    if (!lock) throw new ApiError('请先刷新上游状态，避免重复退号。', 409)
    try {
      order = await fivesimCancel(auth, id)
    } catch {
      throw new ApiError('退号结果未确认，请刷新上游状态。', 503)
    }
  }
  await db
    .prepare(
      "UPDATE local_activation_receipt SET status=?,updated_at=? WHERE supplier_id=? AND (status NOT IN ('CANCELED','FINISHED','TIMEOUT','BANNED') OR status=?) AND (status!='CANCELLING' OR ? NOT IN ('PENDING','RECEIVED') OR updated_at<?)",
    )
    .bind(
      order.status,
      Date.now(),
      id,
      order.status,
      order.status,
      Date.now() - 30000,
    )
    .run()
  const cost = Math.round(order.price * 10000)
  await db
    .prepare(
      'INSERT OR IGNORE INTO local_sms_reconciliation(supplier_id,cost_units,recorded_at) VALUES(?,?,?)',
    )
    .bind(id, cost, Date.now())
    .run()
  const receipt = await db
    .prepare(
      'SELECT cost_units,refund_units FROM local_sms_reconciliation WHERE supplier_id=?',
    )
    .bind(id)
    .first<{ cost_units: number; refund_units: number | null }>()
  return json({
    id,
    refund: receipt?.refund_units == null ? null : receipt.refund_units / 10000,
    net:
      receipt?.refund_units == null
        ? null
        : (receipt.cost_units - receipt.refund_units) / 10000,
    status: order.status,
    phone: order.phone,
    price: order.price,
    expires: order.expires,
    suffix: row.suffix,
  })
}

export async function singleTestAuth(env: Env, channelId: string) {
  const row = await env.INTEREST_DB.prepare(
    'SELECT * FROM api_channels WHERE id=? AND base=?',
  )
    .bind(channelId, five)
    .first<Channel>()
  if (!row) throw new ApiError('请检查 5SIM 渠道。', 409)
  return {
    ...env,
    FIVESIM_API_TOKEN: await (
      await vault(env, row.id, five)
    ).open(row.ciphertext),
  }
}

// Same priority as redeem.ts: a single encrypted channel, then the legacy secret.
async function fiveChannel(env: Env) {
  const { results } = await env.INTEREST_DB.prepare(
    'SELECT id,ciphertext FROM api_channels WHERE base=? LIMIT 2',
  ).bind(five).all<Pick<Channel, 'id' | 'ciphertext'>>()
  if (results.length > 1) throw new ApiError('存在多个 5SIM 渠道，请先核对。', 409)
  return results[0]
}

export async function fiveConfigured(env: Env) {
  try {
    return Boolean(await fiveChannel(env) || env.FIVESIM_API_TOKEN?.trim())
  } catch {
    // Keep the rest of the overview usable if channel storage is unavailable.
    return null
  }
}

export async function fiveAdmin(request: Request, env: Env) {
  const db = env.INTEREST_DB
  const row = await fiveChannel(env)
  if (request.method === 'GET') {
    const auth = row ? await singleTestAuth(env, row.id) : env
    if (!auth.FIVESIM_API_TOKEN?.trim()) return json({ configured: false, connected: false })
    const { balance } = await fivesimProfile(auth)
    return json({ configured: true, connected: true, balance })
  }
  const { action, key } = await body(request, 8192)
  if ((action !== 'check' && action !== 'save') || typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key))
    throw new ApiError('请填写有效的 5SIM API 密钥。')
  const { balance } = await fivesimProfile({ ...env, FIVESIM_API_TOKEN: key })
  if (action === 'save') {
    const id = row?.id ?? crypto.randomUUID()
    const sealed = await (await vault(env, id, five)).seal(key)
    // Check active orders and the previously read version in the same write.
    const idle = "NOT EXISTS (SELECT 1 FROM orders WHERE card_phase IN ('buying','waiting','review'))"
    const saved = row
      ? await db.prepare(`UPDATE api_channels SET ciphertext=? WHERE id=? AND base=? AND ciphertext=?
          AND (SELECT COUNT(*) FROM api_channels WHERE base=?)=1 AND ${idle} RETURNING id`)
          .bind(sealed, id, five, row.ciphertext, five).first()
      : await db.prepare(`INSERT OR IGNORE INTO api_channels(id,name,base,ciphertext)
          SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM api_channels WHERE base=?) AND ${idle} RETURNING id`)
          .bind(id, '5SIM 主账号', five, sealed, five).first()
    if (!saved) throw new ApiError('未保存，请检查进行中或待核对的接码订单及渠道配置，刷新后重试。', 409)
  }
  return json({ connected: true, balance, saved: action === 'save' })
}
