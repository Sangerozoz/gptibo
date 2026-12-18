import { ApiError, body, hash, json, type Env } from './platform.ts'
import { sweepDemo } from './sms-demo.ts'
import type { Order } from './order-state.ts'

export async function smsCards(request: Request, env: Env) {
  const db = env.INTEREST_DB
  if (request.method === 'GET') {
    await sweepDemo(env)
    const rows = await db.prepare(`SELECT id,suffix,country,status,created_at AS createdAt,order_id AS orderId
      FROM sms_cards ORDER BY created_at DESC,rowid DESC LIMIT 100`).all()
    return json({cards:rows.results})
  }
  if (request.method !== 'POST') throw new ApiError('请求方式不支持。',405)
  const {country} = await body(request)
  if (country !== 'GB' && country !== 'MX') throw new ApiError('请选择英国或墨西哥。')
  const id = crypto.randomUUID(), now = Date.now()
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase()
  const code = 'SMS-'+country+'-'+random
  await db.batch([
    db.prepare('INSERT INTO sms_cards(id,digest,suffix,country,created_at) VALUES(?,?,?,?,?)')
      .bind(id,await hash(code),code.slice(-6),country,now),
    db.prepare('INSERT INTO admin_audit(id,action,target_id,note,created_at) VALUES(?,?,?,?,?)')
      .bind(crypto.randomUUID(),'sms-card-create',id,country,now)
  ])
  return json({code})
}

export async function availableCard(env:Env, order:Order, input:unknown) {
  if (order.partner_id || !order.demo_country || typeof input !== 'string') throw new ApiError('请选择接码国家并输入卡密。')
  const code=input.trim().toUpperCase()
  if (!/^SMS-(GB|MX)-[0-9A-F]{32}$/.test(code)) throw new ApiError('接码卡密格式不正确。',409)
  await sweepDemo(env)
  const card=await env.INTEREST_DB.prepare("SELECT id FROM sms_cards WHERE digest=? AND country=? AND status='available'")
    .bind(await hash(code),order.demo_country).first<{id:string}>()
  if (!card) throw new ApiError('卡密不可用，请核对国家、卡密或已有订单。',409)
  return card.id
}
