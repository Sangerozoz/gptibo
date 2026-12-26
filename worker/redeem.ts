import { ApiError, hash, type Env } from './platform.ts'
import { getOrder, type Order } from './order-state.ts'
import {
  fivesimBuyActivation,
  fivesimCancel,
  fivesimCheck,
  fivesimConfigured,
  fivesimFinish,
  type FiveSimOrder,
} from './fivesim/client.ts'
import { singleTestAuth } from './channels.ts'
import { revokedCardSql } from './sms-cards.ts'
import { isSellableSmsCountry, supplierCountrySlugs } from '../shared/sms-countries.ts'

// Supplier routing. The country comes from the redeemed card, never from the
// buyer: an admin issues a card for a specific country and that is the only
// country the buyer can get a number for.
//
// The operator is pinned deliberately. `any` lets 5SIM pick the cheapest
// operator, which is not always the one that receives SMS.
const operator = 'virtual66'
const product = 'openai'
const routeFor = (country: unknown) => {
  if (!isSellableSmsCountry(country)) return null
  return { country: supplierCountrySlugs[country], operator, product }
}
const stamp =
  'updated_at=?,version=version+1,last_event_id=lower(hex(randomblob(16)))'
export const cardOnly = (env: Env) =>
  env.SMS_CARD_ONLY === 'true' && env.ORDER_TESTING_ENABLED !== 'true'
export async function reserve(
  env: Env,
  owner: string,
  email: string,
  key: string,
  input: unknown,
  takeNumber = false,
) {
  const db = env.INTEREST_DB,
    now = Date.now(),
    digest = await hash(String(input).trim().toUpperCase())
  const id = 'YMX-' + crypto.randomUUID().replaceAll('-', '').toUpperCase()
  const paused =
    takeNumber &&
    !(Number(env.SMS_MAX_PRICE) > 0 && Number(env.SMS_DAILY_LIMIT) > 0)
  if (!paused)
    await db
      .prepare(
        `INSERT INTO orders(id,owner_hash,customer_email,idempotency_key,plan,plan_name,price_cents,mode,status,
    created_at,updated_at,last_event_id,sms_card_id,demo_country,card_phase)
    SELECT ?,?,?,?,p.id,p.name,p.price_cents,'live','session',?,?,?,c.id,c.country,'ready'
    FROM catalog_plans p JOIN direct_products d ON d.id=p.product_id CROSS JOIN sms_cards c
    WHERE p.id='codex-sms-once' AND p.enabled=1 AND d.listed=1 AND c.digest=? AND c.country IN ('MX','PL','DK')
    AND c.status='available' AND c.state='enabled' AND (c.expires_at IS NULL OR c.expires_at>?)
    AND NOT ${revokedCardSql.replace('sms_cards.id', 'c.id')}
    AND NOT EXISTS(SELECT 1 FROM local_single_test WHERE card_id=c.id AND phase NOT IN ('ready','cancelled'))
    ON CONFLICT(owner_hash,idempotency_key) DO NOTHING`,
      )
      .bind(id, owner, email, key, now, now, crypto.randomUUID(), digest, now)
      .run()
  const active = await db
    .prepare(
      `SELECT o.* FROM orders o JOIN sms_cards c ON c.order_id=o.id
    WHERE c.digest=? AND o.customer_email=? AND o.owner_hash=? AND o.card_phase IS NOT NULL`,
    )
    .bind(digest, email, owner)
    .first<Order>()
  if (!active && paused) throw new ApiError('取号暂未开放，卡密未锁定。', 409)
  if (!active)
    throw new ApiError('卡密不可用，请核对邮箱或通过订单找回后查看。', 409)
  return active
}
async function transition(
  env: Env,
  o: Order,
  phase: 'returned' | 'review' | 'used',
  code: string | null = null,
) {
  await env.INTEREST_DB.prepare(
    `UPDATE orders SET card_phase=?,card_code=?,status=?,sms_phone=CASE WHEN ?='returned' THEN NULL ELSE sms_phone END,${stamp}
    WHERE id=? AND card_phase=? AND status='session' AND version=?`,
  )
    .bind(
      phase,
      code,
      phase === 'used'
        ? 'success'
        : phase === 'returned'
          ? 'failed'
          : 'session',
      phase,
      Date.now(),
      o.id,
      o.card_phase!,
      o.version,
    )
    .run()
}
const matches = (order: FiveSimOrder, route: { country: string; product: string }) =>
  order.country === route.country && order.product === route.product
async function collect(env: Env, o: Order, order: FiveSimOrder, auth: Env) {
  const route = routeFor(o.demo_country)
  if (!route || !matches(order, route) || order.phone !== o.sms_phone)
    return transition(env, o, 'review')
  const code = order.sms.find((s) => s.code.trim())?.code.trim()
  if (code) {
    await transition(env, o, 'used', code)
    if (order.status !== 'FINISHED') {
      await fivesimFinish(auth, order.id).catch(() =>
        console.error('5SIM 完结订单失败', o.id, order.id),
      )
    }
    return
  }
  if (order.sms.length) return transition(env, o, 'review')
  if (['CANCELED', 'TIMEOUT'].includes(order.status))
    return transition(env, o, 'returned')
  if (!['PENDING', 'RECEIVED'].includes(order.status))
    return transition(env, o, 'review')
}
const dayStart = (now: number) =>
  Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
const quota =
  "(SELECT count(*) FROM order_events WHERE action='card-buying' AND created_at>=?)<?"
async function buy(env: Env, o: Order, replacing = false) {
  const now = Date.now(),
    limit = Number(env.SMS_DAILY_LIMIT),
    maxPrice = Number(env.SMS_MAX_PRICE)
  // The card decides the country. An unroutable card must never fall back to a
  // default country, or a buyer could receive a number they did not pay for.
  const route = routeFor(o.demo_country)
  if (!route)
    throw new ApiError('该卡密的国家暂不支持取号，请联系商家。', 409)
  if (
    !cardOnly(env) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    !(maxPrice > 0 && maxPrice <= 1000000) ||
    !/^\d+(\.\d{1,4})?$/.test(String(maxPrice))
  )
    throw new ApiError('取号暂未开放，卡密尚未核销。', 409)
  const channels = await env.INTEREST_DB.prepare(
    "SELECT id FROM api_channels WHERE base='https://5sim.net/v1' LIMIT 2",
  ).all<{ id: string }>()
  if (channels.results.length > 1)
    throw new ApiError('存在多个 5SIM 渠道，请先核对。', 409)
  const channel = channels.results[0]?.id
  const auth = channel ? await singleTestAuth(env, channel) : env
  if (!fivesimConfigured(auth)) throw new ApiError('请先配置取号渠道。', 409)
  const allowed = `id=? AND version=? AND card_phase=? AND status='session' AND redemption_blocked=0 AND refund_hold=0
    AND EXISTS(SELECT 1 FROM risk_switch WHERE id=1 AND stopped=0)
    AND EXISTS(SELECT 1 FROM risk_suppliers WHERE id='fivesim' AND paused=0)
    AND created_at>? AND EXISTS(SELECT 1 FROM sms_cards WHERE order_id=orders.id AND state='enabled' AND status='locked' AND (expires_at IS NULL OR expires_at>?))
    AND EXISTS(SELECT 1 FROM catalog_plans p JOIN direct_products d ON p.product_id=d.id WHERE p.id=orders.plan AND p.enabled=1 AND d.listed=1)
    AND ${quota}
    AND NOT EXISTS(SELECT 1 FROM orders prev WHERE prev.id!=orders.id AND prev.sms_card_id=orders.sms_card_id AND prev.card_attempt>?)`
  const args = (at: number) => [
    o.id,
    o.version,
    replacing ? 'waiting' : 'ready',
    at - 600000,
    at,
    dayStart(at),
    limit,
    at - 30000,
  ]
  if (replacing) {
    if (
      !o.card_supplier ||
      !o.demo_left ||
      (o.demo_next ?? 0) > now ||
      (o.card_channel ?? null) !== (channel ?? null)
    )
      throw new ApiError(
        '当前不可换号，请刷新订单查看剩余次数和冷却时间。',
        409,
      )
    // Exclude concurrent checks and swaps until both upstream requests have finished.
    const lease = await env.INTEREST_DB.prepare(
      `UPDATE orders SET card_checked=? WHERE ${allowed} AND card_checked<=? RETURNING id`,
    )
      .bind(now + 35000, ...args(now), now)
      .first()
    if (!lease) throw new ApiError('暂不可换号，请检查额度或稍后刷新。', 409)
    let confirmed = false
    try {
      let receipt = await fivesimCheck(auth, o.card_supplier)
      if (
        matches(receipt, route) &&
        receipt.phone === o.sms_phone &&
        !receipt.sms.length &&
        ['PENDING', 'RECEIVED'].includes(receipt.status)
      )
        receipt = await fivesimCancel(auth, o.card_supplier)
      if (
        !matches(receipt, route) ||
        receipt.phone !== o.sms_phone ||
        receipt.sms.length ||
        !['CANCELED', 'TIMEOUT'].includes(receipt.status)
      ) {
        await collect(env, o, receipt, auth)
        if (
          !receipt.sms.length &&
          ['PENDING', 'RECEIVED'].includes(receipt.status)
        )
          throw new ApiError('原号码尚未确认退回，未采购新号。', 409)
        return
      }
      confirmed = true
    } finally {
      // Failure leaves the old allocation queryable. Recheck its receipt before any retry.
      if (!confirmed)
        await env.INTEREST_DB.prepare(
          'UPDATE orders SET card_checked=? WHERE id=? AND version=? AND card_checked=?',
        )
          .bind(Date.now(), o.id, o.version, now + 35000)
          .run()
    }
  }
  const at = Date.now()
  const locked = await env.INTEREST_DB.prepare(
    `UPDATE orders SET card_phase='buying',card_channel=?,card_attempt=?,card_supplier=NULL,card_cost=NULL,sms_phone=NULL,
    demo_left=CASE WHEN card_phase='waiting' THEN demo_left-1 ELSE (SELECT swaps FROM sms_demo_rules WHERE id=1) END,
    demo_cooldown=coalesce(demo_cooldown,(SELECT cooldown FROM sms_demo_rules WHERE id=1)),${stamp}
    WHERE ${allowed} ${replacing ? 'AND card_checked=?' : ''} RETURNING *`,
  )
    .bind(
      channel ?? null,
      at,
      at,
      ...args(at),
      ...(replacing ? [now + 35000] : []),
    )
    .first<Order>()
  if (!locked) {
    if (replacing) {
      await transition(env, o, 'returned')
      return
    }
    throw new ApiError(
      '暂时无法取号，请检查卡密有效期、每日额度或稍后刷新。',
      409,
    )
  }
  let order: FiveSimOrder
  try {
    // 5SIM accepts maxPrice only with operator `any`; a named operator is bought at
    // its listed price, so the ceiling is verified after the purchase instead.
    order = await fivesimBuyActivation(
      auth,
      route.operator === 'any' ? { ...route, maxPrice } : route,
    )
  } catch (e) {
    return transition(
      env,
      locked,
      e instanceof ApiError && e.status === 409 ? 'returned' : 'review',
    )
  }
  const valid = matches(order, route) && order.price <= maxPrice
  const waiting = await env.INTEREST_DB.prepare(
    `UPDATE orders SET card_supplier=?,card_cost=?,card_phase=?,sms_phone=?,card_checked=?,demo_next=?+1000*demo_cooldown,${stamp}
    WHERE id=? AND card_phase='buying' RETURNING *`,
  )
    .bind(
      order.id,
      order.price,
      valid ? 'waiting' : 'review',
      valid ? order.phone : null,
      Date.now(),
      Date.now(),
      Date.now(),
      o.id,
    )
    .first<Order>()
  if (valid && waiting) await collect(env, waiting, order, auth)
}
export async function cardAction(env: Env, o: Order, action: unknown) {
  if (!cardOnly(env) || !o.card_phase || o.redemption_blocked || o.refund_hold)
    throw new ApiError('该订单不可操作。', 409)
  const now = Date.now()
  if (o.card_phase === 'ready') {
    if (action === 'cancel-sms' || now - o.created_at >= 600000)
      await transition(env, o, 'returned')
    else if (action === 'acquire-phone') await buy(env, o)
  } else if (o.card_phase === 'buying' && now - o.updated_at > 120000)
    await transition(env, o, 'review')
  else if (o.card_phase === 'waiting' && o.card_supplier) {
    if (action === 'replace-phone') {
      await buy(env, o, true)
      return getOrder(env, o.id)
    }
    const cancel = action === 'cancel-sms'
    const claimed = await env.INTEREST_DB.prepare(
      "UPDATE orders SET card_checked=? WHERE id=? AND card_phase='waiting' AND version=? AND card_checked<=? RETURNING id",
    )
      .bind(now + 35000, o.id, o.version, now - (cancel ? 1000 : 5000))
      .first()
    if (!claimed && cancel)
      throw new ApiError('正在查询号码，请稍后再取消。', 409)
    if (claimed) {
      try {
        const auth = o.card_channel
          ? await singleTestAuth(env, o.card_channel)
          : env
        let result = await fivesimCheck(auth, o.card_supplier)
        const route = routeFor(o.demo_country)
        if (
          cancel &&
          route &&
          matches(result, route) &&
          result.phone === o.sms_phone &&
          !result.sms.length &&
          ['PENDING', 'RECEIVED'].includes(result.status)
        )
          result = await fivesimCancel(auth, o.card_supplier)
        await collect(env, o, result, auth)
      } finally {
        await env.INTEREST_DB.prepare(
          'UPDATE orders SET card_checked=? WHERE id=? AND version=? AND card_checked=?',
        )
          .bind(Date.now(), o.id, o.version, now + 35000)
          .run()
      }
    }
  }
  return getOrder(env, o.id)
}
export async function reconcileCards(env: Env) {
  const now = Date.now()
  const rows = await env.INTEREST_DB.prepare(
    `SELECT * FROM orders WHERE
    (card_phase='waiting' AND card_checked<?) OR (card_phase='ready' AND created_at<=?) OR (card_phase='buying' AND updated_at<?)
    ORDER BY coalesce(card_checked,updated_at) LIMIT 15`,
  )
    .bind(now - 15000, now - 600000, now - 120000)
    .all<Order>()
  for (const row of rows.results)
    await cardAction(env, row, 'check').catch(() =>
      console.error('接码订单待重查', row.id),
    )
  await env.INTEREST_DB.prepare(
    "UPDATE orders SET card_code=NULL,sms_phone=NULL WHERE card_phase='used' AND card_code IS NOT NULL AND updated_at<?",
  )
    .bind(now - 86400000)
    .run()
}
