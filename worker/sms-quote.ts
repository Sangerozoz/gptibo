import { ApiError, body, json, type Env } from './platform.ts'
import type { Order } from './order-state.ts'
import { fivesimPrices } from './fivesim/client.ts'

const regions = {
  MX: 'mexico',
  PL: 'poland',
  DK: 'denmark',
  GB: 'england',
  US: 'usa',
  DE: 'germany',
  FR: 'france',
  AU: 'australia',
  ES: 'spain',
  BR: 'brazil',
  IN: 'india',
}
async function enabled(env: Env) {
  return (
    (
      await env.INTEREST_DB.prepare(
        'SELECT enabled FROM sms_public_quotes WHERE id=1',
      ).first<{ enabled: number }>()
    )?.enabled === 1
  )
}
export async function quoteSettings(request: Request, env: Env) {
  if (request.method === 'POST') {
    const input = await body(request)
    if (typeof input.enabled !== 'boolean') throw new ApiError('开关值无效。')
    await env.INTEREST_DB.prepare(
      'UPDATE sms_public_quotes SET enabled=? WHERE id=1',
    )
      .bind(Number(input.enabled))
      .run()
  } else if (request.method !== 'GET') throw new ApiError('方法不支持。', 405)
  return json({
    enabled: await enabled(env),
    demoClosed: env.SMS_DEMO_DISABLED === 'true',
  })
}
export async function smsQuote(env: Env, o: Order) {
  if (
    o.mode !== 'demo' ||
    o.plan !== 'codex-sms-once' ||
    o.status !== 'session' ||
    o.payment_status !== 'simulated' ||
    !o.sms_card_id ||
    o.sms_card_state === 'disabled' ||
    o.sms_card_state === 'banned' ||
    o.sms_phone ||
    !o.demo_country ||
    !o.demo_claim_until ||
    o.demo_claim_until <= Date.now()
  )
    throw new ApiError('仅限验卡后等待领取首号的订单查询。', 409)
  if (!(await enabled(env))) return json({ enabled: false })
  const quotes = Object.values(
    await fivesimPrices(env, regions[o.demo_country], 'openai'),
  )
  const available = quotes.filter((q) => q.count > 0)
  return json({
    enabled: true,
    stock: available.reduce((n, q) => n + q.count, 0),
    price: available.length ? Math.min(...available.map((q) => q.cost)) : null,
  })
}
