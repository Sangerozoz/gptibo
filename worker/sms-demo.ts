// Synthetic fixtures only. No provider credentials, network requests or real phone numbers.
import { ApiError, body, json, type Env } from './platform.ts'
import type { Order } from './order-state.ts'

const hour = 3600000
const dayStart = (now: number) => Math.floor((now + 8 * hour) / (24 * hour)) * 24 * hour - 8 * hour
type Rules = { minutes: number; swaps: number; cooldown: number; hourly: number; budget: number; cost: number; version: number }
const spent = "(SELECT COALESCE(SUM(amount),0) FROM sms_demo_ledger WHERE kind='issue' AND ts>=?)"
const budgetAvailable = spent + ' + cost <= budget'
const fields = ['minutes','swaps','cooldown','hourly','budget','cost','version'] as const
const limits = [[1,60],[0,5],[0,600],[1,100],[0,100000],[1,1000],[0,Number.MAX_SAFE_INTEGER]]
export async function demoSettings(request: Request, env: Env) {
  if (env.ORDER_TESTING_ENABLED !== 'true') throw new ApiError('未启用本地模拟。',404)
  const db = env.INTEREST_DB
  if (request.method === 'POST') {
    const data = await body(request)
    const values = fields.map((key,i) => {
      const v = data[key]
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < limits[i][0] || v > limits[i][1]) throw new ApiError('模拟规则参数超出范围。')
      return v
    })
    const event = crypto.randomUUID()
    await db.batch([
      db.prepare('UPDATE sms_demo_rules SET change_id=?,minutes=?,swaps=?,cooldown=?,hourly=?,budget=?,cost=?,version=version+1 WHERE id=1 AND version=?').bind(event,...values),
      db.prepare("INSERT INTO admin_audit(id,action,target_id,note,created_at) SELECT ?,'sms-demo-settings','codex-sms',?,? FROM sms_demo_rules WHERE change_id=?")
        .bind(event, '更新本地模拟规则 '+JSON.stringify(values),Date.now(),event),
    ])
    if (!await db.prepare('SELECT id FROM admin_audit WHERE id=?').bind(event).first()) throw new ApiError('配置已更新，请刷新后重试。',409)
  } else if (request.method !== 'GET') throw new ApiError('请求方式不支持。',405)
  await sweepDemo(env)
  const start = dayStart(Date.now())
  const rules = await db.prepare(`SELECT minutes,swaps,cooldown,hourly,budget,cost,version, ${spent} spent,
    (SELECT count(*) FROM sms_demo_ledger WHERE kind='return') AS returns,
    (SELECT count(*) FROM sms_demo_ledger WHERE kind='blocked' AND ts>=?) AS blocked,
    (SELECT count(*) FROM refund_cases WHERE request_key LIKE 'demo-expiry-%' AND status IN ('pending','approved')) AS refunds
    FROM sms_demo_rules WHERE id=1`).bind(start,start).first<Rules & {spent:number}>()
  if (!rules) throw new Error('Missing demo rules')
  return json({...rules, paused: rules.spent + rules.cost > rules.budget})
}

export const creationGuard = ` AND EXISTS (SELECT 1 FROM sms_demo_rules WHERE ${budgetAvailable}
  AND (SELECT count(*) FROM orders WHERE mode='demo' AND plan='codex-sms-once' AND created_at>=? AND (owner_hash=? OR customer_email=?)) < hourly)`
export const creationArgs = (now:number, owner:string, email:string) => [dayStart(now),now-hour,owner,email]
export async function blocked(env: Env, message: string): Promise<never> {
  await env.INTEREST_DB.prepare("INSERT INTO sms_demo_ledger VALUES(?,NULL,'blocked',0,?)").bind(crypto.randomUUID(),Date.now()).run()
  throw new ApiError(message,429)
}

export function demoView(o:Order) {
  if (!o.demo_until) return undefined
  return {expiresAt:o.demo_until, nextSwapAt:o.demo_next, remaining:o.demo_left, expired:o.status==='failed', serverNow:Date.now()}
}
const reason = '本地模拟：有效期内未收到验证码，已回收测试号码，申请退款。'
export async function demoTransition(env:Env, o:Order, action:string):Promise<Order> {
  const db = env.INTEREST_DB
  const now = Date.now()
  const expiry = action === 'demo-expire'
  const receive = action === 'receive-demo'
  const swap = action === 'replace-demo'
  const acquire = action === 'acquire-phone'
  if (o.mode !== 'demo' || o.plan !== 'codex-sms-once' || o.payment_status !== 'simulated' || o.status !== 'session' ||
      (acquire ? !!o.sms_phone || !!o.demo_until : !o.sms_phone || !o.demo_until) ||
      (!expiry && !receive && !swap && !acquire)) throw new ApiError('当前订单不能执行此操作。',409)
  if (!expiry && o.demo_until && now >= o.demo_until) return demoTransition(env,o,'demo-expire')
  if (swap && !o.demo_left) return blocked(env,'本单换号次数已用完。')
  if (swap && now < (o.demo_next ?? 0)) return blocked(env,'换号冷却中，请稍后重试。')
  const event = crypto.randomUUID()
  const caseId = crypto.randomUUID()
  const base = " WHERE id=? AND version=? AND status='session' AND mode='demo' AND payment_status='simulated'"
  const active = base + ' AND refund_hold=0 AND redemption_blocked=0 AND refunded_cents<price_cents'
  const write = expiry
    ? db.prepare(`UPDATE orders SET status='failed',sms_phone=NULL,version=version+1,updated_at=?,last_event_id=?
       ${base} AND demo_until<=?`).bind(now,event,o.id,o.version,now)
    : receive
    ? db.prepare(`UPDATE orders SET status='success',version=version+1,updated_at=?,last_event_id=?
       ${active} AND demo_until>?`).bind(now,event,o.id,o.version,now)
    : db.prepare(`UPDATE orders SET
        sms_phone=printf('+1 202-555-01%02d', (COALESCE(CAST(substr(sms_phone,-2) AS INTEGER),46)+1)%100),
        demo_until=COALESCE(demo_until,?+60000*(SELECT minutes FROM sms_demo_rules)),
        demo_next=?+1000*COALESCE(demo_cooldown,(SELECT cooldown FROM sms_demo_rules)),
        demo_cooldown=COALESCE(demo_cooldown,(SELECT cooldown FROM sms_demo_rules)),
        demo_left=CASE WHEN demo_until IS NULL THEN (SELECT swaps FROM sms_demo_rules) ELSE demo_left-1 END,
        version=version+1,updated_at=?,last_event_id=? ${active}
        AND (demo_until IS NULL OR (demo_until>? AND demo_next<=? AND demo_left>0))
        AND EXISTS (SELECT 1 FROM sms_demo_rules WHERE ${budgetAvailable} AND
          (SELECT count(*) FROM sms_demo_ledger l JOIN orders x ON l.order_id=x.id
           WHERE l.kind='issue' AND l.ts>=? AND (x.owner_hash=? OR x.customer_email=?)) < hourly)`)
      .bind(now,now,now,event,o.id,o.version,now,now,dayStart(now),now-hour,o.owner_hash,o.customer_email)
  const statements = [write,db.prepare(`INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
    SELECT ?,id,?,?,'session',status,?,version,? FROM orders WHERE id=? AND last_event_id=?`)
    .bind(event,expiry?'system':'customer',action,expiry?reason:receive?'模拟收码完成':swap?'回收旧测试号码并换号':'领取测试号码',now,o.id,event)]
  if (swap || expiry) statements.push(db.prepare(`INSERT INTO sms_demo_ledger
    SELECT ?,id,'return',(SELECT amount FROM sms_demo_ledger WHERE order_id=? AND kind='issue' ORDER BY rowid DESC LIMIT 1),?
    FROM orders WHERE id=? AND last_event_id=?`).bind(crypto.randomUUID(),o.id,now,o.id,event))
  if (swap || acquire) statements.push(db.prepare(`INSERT INTO sms_demo_ledger
    SELECT ?,id,'issue',(SELECT cost FROM sms_demo_rules),? FROM orders WHERE id=? AND last_event_id=?`).bind(event,now,o.id,event))
  if (expiry) statements.push(
    db.prepare(`INSERT INTO refund_cases(id,order_id,request_key,reason,requested_cents,created_at,updated_at,last_event_id)
      SELECT ?,id,?,?,price_cents-refunded_cents,?,?,? FROM orders WHERE id=? AND last_event_id=? AND refund_hold=0
      AND refunded_cents<price_cents ON CONFLICT DO NOTHING`).bind(caseId,'demo-expiry-'+o.id,reason,now,now,event,o.id,event),
    db.prepare('UPDATE orders SET refund_hold=1 WHERE id=? AND EXISTS(SELECT 1 FROM refund_cases WHERE id=?)').bind(o.id,caseId),
    db.prepare("INSERT INTO refund_events SELECT ?,id,status,?,'system',? FROM refund_cases WHERE id=?").bind(event,reason,now,caseId))
  await db.batch(statements)
  const current = await db.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first<Order>()
  if (!current) throw new ApiError('未找到订单。',404)
  if (current.last_event_id !== event && !expiry) {
    if (current.version === o.version && (swap || acquire)) return blocked(env,'模拟采购预算或每小时取号额度不足，请稍后再试。')
    throw new ApiError('订单已更新，请刷新后再操作。',409)
  }
  return current
}
export async function sweepDemo(env:Env) {
  if (env.ORDER_TESTING_ENABLED !== 'true') return
  const due = await env.INTEREST_DB.prepare("SELECT * FROM orders WHERE mode='demo' AND plan='codex-sms-once' AND status='session' AND payment_status='simulated' AND demo_until<=? ORDER BY demo_until LIMIT 30").bind(Date.now()).all<Order>()
  for (const o of due.results) await demoTransition(env,o,'demo-expire')
}
