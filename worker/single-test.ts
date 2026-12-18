import { singleTestAuth } from './channels.ts'
import {
  fivesimBuyActivation,
  fivesimCheck,
  fivesimCancel,
  type FiveSimOrder,
} from './fivesim/client.ts'
import { ApiError, json, type Env } from './platform.ts'
import type { Order } from './order-state.ts'

type Trial = {
  channel_id: string
  phase: string
  order_id: string | null
  supplier_id: number | null
  updated: number
}
// Recheck only the previous receipt. No purchase is made during redemption.
export async function checkRetry(env: Env, cardId: string) {
  const previous = await env.INTEREST_DB
    .prepare('SELECT * FROM local_single_test WHERE card_id=?')
    .bind(cardId)
    .first<Trial>()
  if (previous?.phase === 'ready') return
  if (previous?.phase !== 'cancelled' || !previous.supplier_id)
    throw new ApiError('上笔订单尚未确认取消。',409)
  const order = await fivesimCheck(await singleTestAuth(env,previous.channel_id),previous.supplier_id)
  if (order.status !== 'CANCELED' || order.country !== 'mexico' || order.product !== 'openai')
    throw new ApiError('退号尚未完成，请稍后再试。',409)
  if (order.sms.some(message=>message.code.trim()))
    throw new ApiError('原订单已有验证码，请核对核销状态。',409)
}

export async function singleTest(
  env: Env,
  o: Order,
  action: unknown,
  confirmed: unknown,
) {
  const db = env.INTEREST_DB
  if (
    !o.sms_card_id ||
    o.plan !== 'codex-sms-once' ||
    o.demo_country !== 'MX' ||
    o.mode !== 'demo' ||
    o.status !== 'session' ||
    o.payment_status !== 'simulated'
  )
    throw new ApiError('请先验证本次测试卡密。', 409)
  const trial = await db
    .prepare('SELECT * FROM local_single_test WHERE card_id=?')
    .bind(o.sms_card_id)
    .first<Trial>()
  if (!trial || (trial.order_id && trial.order_id !== o.id))
    throw new ApiError('卡密与测试订单不匹配。', 409)
  const auth = await singleTestAuth(env, trial.channel_id)
  const view = (order: FiveSimOrder) =>
    json({
      phase: 'active',
      id: order.id,
      phone: order.phone,
      received: order.sms.some(message => message.code.trim()),
    })
  if (action === 'trial-buy') {
    if (confirmed !== 0.5 || trial.phase !== 'ready')
      throw new ApiError('请核对本次采购，不能重复取号。', 409)
    const lock = await db
      .prepare(
        "UPDATE local_single_test SET phase='buying',updated=?,order_id=? WHERE card_id=? AND phase='ready' RETURNING slot",
      )
      .bind(Date.now(), o.id, o.sms_card_id)
      .first()
    if (!lock) throw new ApiError('已发起过采购，请刷新订单。', 409)
    try {
      const order = await fivesimBuyActivation(auth, {
        country: 'mexico',
        operator: 'any',
        product: 'openai',
        maxPrice: 0.5,
      })
      await db
        .prepare(
          "UPDATE local_single_test SET supplier_id=?,issued_phone=?,phase='active',updated=? WHERE order_id=? AND phase='buying'",
        )
        .bind(order.id, order.phone, Date.now(), o.id)
        .run()
      return view(order)
    } catch {
      await db
        .prepare(
          "UPDATE local_single_test SET phase='unknown' WHERE order_id=? AND phase='buying'",
        )
        .bind(o.id)
        .run()
      throw new ApiError(
        '采购结果待核对，已锁定重复取号。请查看 5SIM 订单。',
        503,
      )
    }
  }
  if (action !== 'trial-check' && action !== 'trial-cancel')
    throw new ApiError('操作不支持。')
  if (!trial.supplier_id) return json({ phase: trial.phase })
  const id = trial.supplier_id
  let order = await fivesimCheck(auth, id)
  if (order.country !== 'mexico' || order.product !== 'openai')
    throw new ApiError('上游订单不匹配。', 409)
  const open = (value: string) => ['PENDING', 'RECEIVED'].includes(value)
  if (order.sms.some(message => message.code.trim())) return view(order)
  if (action === 'trial-cancel' && open(order.status)) {
    if (confirmed !== id) throw new ApiError('请核对订单号。', 409)
    const lock = await db
      .prepare(
        "UPDATE local_single_test SET phase='closing',updated=? WHERE order_id=? AND supplier_id=? AND phase='active' RETURNING slot",
      )
      .bind(Date.now(), o.id, id)
      .first()
    if (!lock) throw new ApiError('取消处理中，请刷新上游状态。', 409)
    try {
      order = await fivesimCancel(auth, id)
    } catch {
      await db
        .prepare(
          "UPDATE local_single_test SET phase='verify' WHERE order_id=? AND phase='closing'",
        )
        .bind(o.id)
        .run()
      throw new ApiError('上游未确认取消，本地订单保留，请刷新上游状态。', 503)
    }
  }
  if (['CANCELED', 'TIMEOUT', 'BANNED', 'FINISHED'].includes(order.status)) {
    const phase = order.status === 'CANCELED' ? 'cancelled' : 'ended'
    await db
      .prepare(
        "UPDATE local_single_test SET phase=?,updated=? WHERE order_id=? AND phase IN ('active','closing','verify')",
      )
      .bind(phase, Date.now(), o.id)
      .run()
    return json({ phase, status: order.status, id })
  }
  if (open(order.status))
    await db
      .prepare(
        "UPDATE local_single_test SET phase='active' WHERE order_id=? AND (phase='verify' OR (phase='closing' AND updated<?))",
      )
      .bind(o.id, Date.now() - 30000)
      .run()
  return view(order)
}
