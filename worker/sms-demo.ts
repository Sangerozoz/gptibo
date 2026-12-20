import { smsCountries } from '../shared/sms-countries.ts'
// Synthetic fixtures only. No provider credentials, network requests or real phone numbers.
import { ApiError, body, json, type Env } from './platform.ts'
import type { Order } from './order-state.ts'

const hour = 3600000
const dayStart = (now: number) => Math.floor((now + 8 * hour) / (24 * hour)) * 24 * hour - 8 * hour
type Rules = { gbCents: number; mxCents: number; phoneMinutes: number; minutes: number; swaps: number; cooldown: number; hourly: number; issueHourly: number; budget: number; cost: number; version: number }
const spent = "(SELECT COALESCE(SUM(amount),0) FROM sms_demo_ledger WHERE kind='issue' AND ts>=?)"
// All three operations check the same capacity in the write statement, not a prior read.
const held = "mode='demo' AND status='session' AND demo_claim_until>? AND demo_reserved_cost IS NOT NULL"
const reserved = `(SELECT COALESCE(SUM(demo_reserved_cost),0) FROM orders WHERE ${held})`
const budgetRemaining = `CAST((budget - ${spent} - ${reserved}) / cost AS INTEGER)`
const capacity = `MIN(${budgetRemaining},
  issue_hourly - (SELECT count(*) FROM sms_demo_ledger l JOIN orders x ON l.order_id=x.id
    WHERE l.kind='issue' AND l.ts>=? AND (x.owner_hash=? OR x.customer_email=?))
  - (SELECT count(*) FROM orders WHERE ${held} AND (owner_hash=? OR customer_email=?)))`
const capacityArgs = (now:number,owner:string,email:string|null) => [dayStart(now),now,now-hour,owner,email,now,owner,email]

const fields = ['minutes','phoneMinutes','swaps','cooldown','hourly','issueHourly','budget','cost','gbCents','mxCents','version'] as const
const limits = [[1,60],[1,60],[0,5],[0,600],[1,100],[1,100],[0,100000],[1,1000],[1,10000000],[1,10000000],[0,Number.MAX_SAFE_INTEGER]]
export async function demoSettings(request: Request, env: Env) {
  if (env.ORDER_TESTING_ENABLED !== 'true' && !(env.SMS_CARD_ONLY==='true' && ['localhost','127.0.0.1'].includes(new URL(request.url).hostname))) throw new ApiError('未启用本地模拟。',404)
  const db = env.INTEREST_DB
  if (request.method === 'POST') {
    const data = await body(request)
    const values = fields.map((key,i) => {
      const v = data[key]
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < limits[i][0] || v > limits[i][1]) throw new ApiError('模拟规则参数超出范围。')
      return v
    })
    if (values[1] > values[0]) throw new ApiError('单个号码有效期不能超过整笔订单有效期。')
    const event = crypto.randomUUID()
    await db.batch([
      db.prepare('UPDATE sms_demo_rules SET change_id=?,minutes=?,phone_minutes=?,swaps=?,cooldown=?,hourly=?,issue_hourly=?,budget=?,cost=?,gb_cents=?,mx_cents=?,version=version+1 WHERE id=1 AND version=?').bind(event,...values),
      db.prepare("INSERT INTO admin_audit(id,action,target_id,note,created_at) SELECT ?,'sms-demo-settings','codex-sms',?,? FROM sms_demo_rules WHERE change_id=?")
        .bind(event, '更新本地模拟规则 '+JSON.stringify(values),Date.now(),event),
    ])
    if (!await db.prepare('SELECT id FROM admin_audit WHERE id=?').bind(event).first()) throw new ApiError('配置已更新，请刷新后重试。',409)
  } else if (request.method !== 'GET') throw new ApiError('请求方式不支持。',405)
  await sweepDemo(env)
  const start = dayStart(Date.now())
  const rules = await db.prepare(`SELECT minutes,phone_minutes AS phoneMinutes,swaps,cooldown,hourly,issue_hourly AS issueHourly,budget,cost,gb_cents AS gbCents,mx_cents AS mxCents,version, ${spent} spent, ${reserved} reserved,
    (SELECT COALESCE(SUM(amount),0) FROM sms_demo_ledger WHERE kind='return' AND ts>=?) AS returnedAmount,
    (SELECT COALESCE(SUM(o.price_cents-o.refunded_cents),0) FROM orders o
      WHERE o.plan='codex-sms-once' AND o.mode='demo' AND o.payment_status='simulated'
        AND o.status='success' AND o.is_test=0
        AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.to_status='success'
          AND e.from_status IS NOT 'success' AND e.created_at>=?)) AS salesCents,
    (SELECT count(*) FROM sms_demo_ledger WHERE kind='return') AS returns,
    (SELECT count(*) FROM sms_demo_purchases WHERE state='pending') AS pendingReturns,
    (SELECT count(*) FROM sms_demo_purchases WHERE state IN ('rejected','mismatch')) AS disputedReturns,
    (SELECT COALESCE(sum(amount),0) FROM sms_demo_purchases WHERE state IN ('pending','rejected','mismatch')) AS outstandingAmount,
    (SELECT count(*) FROM sms_demo_purchases WHERE state='active' AND close_unknown=1) AS uncertainClosures,
    (SELECT count(*) FROM sms_demo_ledger WHERE kind='blocked' AND ts>=?) AS blocked,
    (SELECT count(*) FROM refund_cases WHERE request_key LIKE 'demo-expiry-%' AND status IN ('pending','approved')) AS refunds
    FROM sms_demo_rules WHERE id=1`).bind(start,Date.now(),start,start,start).first<Rules & {reserved:number; spent:number; returnedAmount:number; salesCents:number}>()
  if (!rules) throw new Error('Missing demo rules')
  const netCost = rules.spent - rules.returnedAmount
  return json({...rules, netCost, grossProfitCents: rules.salesCents - netCost * 100, paused: rules.spent + rules.reserved + rules.cost > rules.budget})
}

// A confirmed return without a code releases only the creation slot, never spend or issue limits.
const hourlyOrders = `(SELECT count(*) FROM orders o WHERE mode='demo' AND plan='codex-sms-once'
  AND created_at>=? AND (owner_hash=? OR customer_email=?)
  AND NOT (o.status='cancelled' AND o.sms_card_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM sms_demo_purchases p WHERE p.order_id=o.id
      AND p.received_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM sms_card_phones ph WHERE ph.order_id=o.id AND NULLIF(ph.demo_code,'') IS NOT NULL)))`
export const creationGuard = ` AND EXISTS (SELECT 1 FROM sms_demo_rules WHERE ${capacity} > 0
  AND ${hourlyOrders} < hourly)`

export async function creationFailure(env:Env,now:number,owner:string,email:string) {
  const result = await env.INTEREST_DB.prepare(`SELECT CASE
    WHEN ${hourlyOrders} >= hourly THEN '本小时下单次数已达上限，请稍后再试。'
    WHEN ${budgetRemaining} < 1 THEN '今日采购预算不足，请联系支持。'
    WHEN ${capacity} < 1 THEN '本小时取号次数已达上限，请稍后再试。'
    END AS reason FROM sms_demo_rules WHERE id=1`)
    .bind(now-hour,owner,email,dayStart(now),now,...capacityArgs(now,owner,email)).first<{reason:string|null}>()
  return result?.reason ?? '商品已更新，请刷新后重试。'
}
export const creationArgs = (now:number, owner:string, email:string) => [...capacityArgs(now,owner,email),now-hour,owner,email]
export async function blocked(env: Env, message: string): Promise<never> {
  await env.INTEREST_DB.prepare("INSERT INTO sms_demo_ledger VALUES(?,NULL,'blocked',0,?)").bind(crypto.randomUUID(),Date.now()).run()
  throw new ApiError(message,429)
}

export async function reserveDemoPayment(env:Env,o:Order,cardId?:string):Promise<Order> {
  const db=env.INTEREST_DB, now=Date.now(), event=crypto.randomUUID()
  await db.batch([
    db.prepare(`UPDATE orders SET status='session',payment_status='simulated',demo_claim_until=?,
      ${cardId ? `sms_card_id=?,demo_country=?,price_cents=?,
        plan_name=(SELECT name FROM catalog_plans WHERE id=orders.plan) || ?,` : ''}
      demo_reserved_cost=(SELECT cost FROM sms_demo_rules), version=version+1,updated_at=?,last_event_id=?
      WHERE id=? AND version=? AND mode='demo' AND plan='codex-sms-once' AND status='pending'
      AND payment_status='unpaid' AND refund_hold=0 AND redemption_blocked=0
      ${cardId ? `AND EXISTS(SELECT 1 FROM sms_demo_rules WHERE id=1 AND CASE ? WHEN 'GB' THEN gb_cents WHEN 'MX' THEN mx_cents ELSE (SELECT price_cents FROM catalog_plans WHERE id='codex-sms-once') END=?)
        AND EXISTS(SELECT 1 FROM risk_quotes WHERE id=orders.id AND sku=?)` : ''}
      AND EXISTS (SELECT 1 FROM sms_demo_rules WHERE ${capacity}>0)`)
      .bind(now+300000,...(cardId?[cardId,o.demo_country!,o.price_cents,' · '+smsCountries[o.demo_country!].name]:[]),now,event,o.id,o.version,...(cardId?[o.demo_country!,o.price_cents,o.demo_country!]:[]),...capacityArgs(now,o.owner_hash,o.customer_email)),
    db.prepare(`INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
      SELECT ?,id,'customer','pay','pending','session','${cardId?'卡密已锁定，已预留首号':'模拟付款成功，已预留首号'}',version,?
      FROM orders WHERE id=? AND last_event_id=?`).bind(event,now,o.id,event),
  ])
  const current=await db.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first<Order>()
  if (current?.last_event_id === event) return current
  if (current?.version !== o.version) throw new ApiError('订单已更新，请刷新后再操作。',409)
  return blocked(env,'可用额度或预算不足，未付款。请稍后重试。')
}

export async function demoView(env:Env,o:Order) {
  if (!o.demo_until) return undefined
  const now=Date.now(), limitRemaining=o.sms_card_state==='disabled' ? 0 : o.demo_left ?? 0
  let remaining=0
  if (o.status==='session' && limitRemaining && !o.refund_hold && !o.redemption_blocked) {
    const row=await env.INTEREST_DB.prepare(`SELECT ${capacity} AS available FROM sms_demo_rules`)
      .bind(...capacityArgs(now,o.owner_hash,o.customer_email)).first<{available:number}>()
    const first=Math.max(o.demo_next ?? now,now)
    const timeLimit=first>=o.demo_until ? 0 : o.demo_cooldown ? Math.ceil((o.demo_until-first)/(o.demo_cooldown*1000)) : limitRemaining
    remaining=Math.max(0,Math.min(limitRemaining,row?.available ?? 0,timeLimit))
  }
  return {expiresAt:o.demo_until, phoneExpiresAt:o.sms_phone ? o.demo_phone_until ?? o.demo_until : null, nextSwapAt:o.demo_next, remaining, limitRemaining, expired:o.status==='failed', serverNow:now}
}
export async function demoTransition(env:Env, o:Order, action:string):Promise<Order> {
  const db = env.INTEREST_DB
  const now = Date.now()
  const cancel = action==='cancel-sms'
  if (cancel && (!o.sms_card_id || !o.sms_phone || o.sms_card_state==='banned' || o.refund_hold || o.redemption_blocked || o.refunded_cents>=o.price_cents))
    throw new ApiError('当前订单不能取消。',409)
  const forced = (cancel || action==='expire-demo') && !!o.sms_card_id
  const expiry = forced || action === 'demo-expire'
  const claimDue = !!o.demo_claim_until && o.demo_claim_until <= now
  const reason = o.sms_card_state==='disabled' ? '接码超时，订单结束，卡密保持停用。' : o.sms_card_id ? '接码超时，卡密已退回。' : claimDue ? '本地模拟：首号未在规定时间内领取，释放额度并登记退款。' : '本地模拟：有效期内未收到验证码，已回收测试号码，申请退款。'
  const numberDue = !!o.demo_phone_until && o.demo_phone_until <= now
  const orderDue = !!o.demo_until && o.demo_until <= now
  if (cancel && (numberDue || orderDue)) throw new ApiError('号码已到期，请刷新订单。',409)
  const releaseOnly = expiry && !forced && !orderDue && numberDue && !!o.demo_left && (o.demo_next ?? 0) < (o.demo_until ?? 0)
  const receive = action === 'receive-demo'
  const swap = action === 'replace-demo'
  const acquire = action === 'acquire-phone'
  if (o.mode !== 'demo' || o.plan !== 'codex-sms-once' || o.payment_status !== 'simulated' || o.status !== 'session' ||
      (acquire ? !!o.sms_phone || !!o.demo_until : (!o.demo_until && !(expiry && (forced || claimDue))) || (receive && !o.sms_phone)) ||
      (!expiry && !receive && !swap && !acquire)) throw new ApiError('当前订单不能执行此操作。',409)
  if (expiry && !forced && !claimDue && !orderDue && !numberDue) return o
  if (!expiry && (claimDue || orderDue || numberDue)) return demoTransition(env,o,'demo-expire')
  if (swap && !o.demo_left) return blocked(env,'本单换号次数已用完。')
  if (swap && now < (o.demo_next ?? 0)) return blocked(env,'换号冷却中，请稍后重试。')
  const event = crypto.randomUUID()
  const caseId = crypto.randomUUID()
  const base = " WHERE id=? AND version=? AND status='session' AND mode='demo' AND payment_status='simulated'"
  // Never replace or release an allocation until the simulated supplier confirms closure.
  const closing = o.sms_phone && (swap || expiry)
  const closeGuard = closing ? ` AND EXISTS(SELECT 1 FROM sms_demo_purchases p
    WHERE p.order_id=orders.id AND p.phone=orders.sms_phone AND p.state='active' AND p.close_unknown=0)` : ''
  const active = base + ' AND refund_hold=0 AND redemption_blocked=0 AND refunded_cents<price_cents'
  const suffix = Number((o.demo_last_phone ?? o.sms_phone ?? '46').slice(-2))
  // A returned card must never be assigned its cancelled fixture again.
  const issueIndex = o.sms_card_id && (swap || acquire)
    ? (await db.prepare('SELECT count(*) AS n FROM sms_card_phones p JOIN orders x ON x.id=p.order_id WHERE x.sms_card_id=?').bind(o.sms_card_id).first<{n:number}>())!.n
    : null
  const fixture = issueIndex !== null && o.demo_country
    ? smsCountries[o.demo_country].dial+' DEMO-'+String(147+issueIndex).padStart(4,'0')
    : (o.demo_country ? smsCountries[o.demo_country].dial + ' DEMO-01' : '+1 202-555-01') + String((suffix + 1) % 100).padStart(2,'0')
  const write = expiry
    ? db.prepare(`UPDATE orders SET status=${releaseOnly && o.sms_card_id ? "CASE WHEN sms_card_state='disabled' THEN 'failed' ELSE ? END" : '?'},sms_phone=NULL,demo_phone_until=NULL,demo_reserved_cost=NULL,version=version+1,updated_at=?,last_event_id=?
       ${base}${closeGuard} AND (?=1 OR demo_until<=? OR demo_phone_until<=? OR demo_claim_until<=?)`).bind(cancel?'cancelled':releaseOnly?'session':'failed',now,event,o.id,o.version,Number(forced),now,now,now)
    : receive
    ? db.prepare(`UPDATE orders SET status='success',version=version+1,updated_at=?,last_event_id=?
       ${active} AND demo_until>? AND demo_phone_until>?`).bind(now,event,o.id,o.version,now,now)
    : db.prepare(`UPDATE orders SET
        sms_phone=?,demo_last_phone=?,demo_claim_until=NULL,demo_reserved_cost=NULL,
        demo_phone_minutes=COALESCE(demo_phone_minutes,(SELECT phone_minutes FROM sms_demo_rules)),
        demo_phone_until=MIN(COALESCE(demo_until,?+60000*(SELECT minutes FROM sms_demo_rules)),
                             ?+60000*COALESCE(demo_phone_minutes,(SELECT phone_minutes FROM sms_demo_rules))),
        demo_until=COALESCE(demo_until,?+60000*(SELECT minutes FROM sms_demo_rules)),
        demo_next=?+1000*COALESCE(demo_cooldown,(SELECT cooldown FROM sms_demo_rules)),
        demo_cooldown=COALESCE(demo_cooldown,(SELECT cooldown FROM sms_demo_rules)),
        demo_left=CASE WHEN demo_until IS NULL THEN (SELECT swaps FROM sms_demo_rules) ELSE demo_left-1 END,
        version=version+1,updated_at=?,last_event_id=? ${active}${closeGuard}
        AND (demo_until IS NULL OR (demo_until>? AND demo_next<=? AND demo_left>0))
        AND ((demo_reserved_cost IS NOT NULL AND demo_claim_until>?) OR
          EXISTS (SELECT 1 FROM sms_demo_rules WHERE ${capacity}>0))`)
      .bind(fixture,fixture,now,now,now,now,now,event,o.id,o.version,now,now,now,...capacityArgs(now,o.owner_hash,o.customer_email))
  const statements = [write,db.prepare(`INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
    SELECT ?,id,?,${releaseOnly ? "CASE WHEN status='failed' THEN 'demo-expire' ELSE ? END" : '?'},'session',status,
      ${releaseOnly ? "CASE WHEN status='failed' THEN '接码超时，订单结束，卡密保持停用。' ELSE ? END" : '?'},version,?
      FROM orders WHERE id=? AND last_event_id=?`)
    .bind(event,expiry && !cancel?'system':'customer',releaseOnly?'demo-release':action,cancel?'用户取消订单，封禁当前测试号码并退回卡密':releaseOnly?'单号到期，回收测试号码':expiry?reason:receive?'模拟收码完成':swap?'更换测试号码':'领取测试号码',now,o.id,event)]
  // A receipt already present at the final supplier check wins over cancellation.
  // Both writes are in the same batch. Advancing the version invalidates the losing write.
  const receiptEvent = crypto.randomUUID()
  if (closing) statements.unshift(
    db.prepare(`UPDATE orders SET status='success',version=version+1,last_event_id=?,
      updated_at=(SELECT received_at FROM sms_demo_purchases WHERE order_id=orders.id AND state='active')
      ${active} AND EXISTS(SELECT 1 FROM sms_demo_purchases p JOIN sms_demo_ledger l ON p.issue_id=l.id
        WHERE p.order_id=orders.id AND p.state='active' AND p.phone=orders.sms_phone
          AND p.received_at>=l.ts AND p.received_at<=? AND p.received_at<orders.demo_phone_until AND p.received_at<orders.demo_until)`)
      .bind(receiptEvent,o.id,o.version,now),
    db.prepare(`INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
      SELECT ?,id,'system','receive-demo','session','success','回收前已收码，完成订单',version,updated_at
      FROM orders WHERE id=? AND last_event_id=?`).bind(receiptEvent,o.id,receiptEvent))
  if (swap || acquire) statements.push(db.prepare(`INSERT INTO sms_demo_ledger
    SELECT ?,id,'issue',COALESCE(?,(SELECT cost FROM sms_demo_rules)),? FROM orders WHERE id=? AND last_event_id=?`).bind(event,o.demo_reserved_cost ?? null,now,o.id,event))
  if (expiry && !releaseOnly && !o.sms_card_id) statements.push(
    db.prepare(`INSERT INTO refund_cases(id,order_id,request_key,reason,requested_cents,created_at,updated_at,last_event_id)
      SELECT ?,id,?,?,price_cents-refunded_cents,?,?,? FROM orders WHERE id=? AND last_event_id=? AND refund_hold=0
      AND refunded_cents<price_cents ON CONFLICT DO NOTHING`).bind(caseId,'demo-expiry-'+o.id,reason,now,now,event,o.id,event),
    db.prepare('UPDATE orders SET refund_hold=1 WHERE id=? AND EXISTS(SELECT 1 FROM refund_cases WHERE id=?)').bind(o.id,caseId),
    db.prepare("INSERT INTO refund_events SELECT ?,id,status,?,'system',? FROM refund_cases WHERE id=?").bind(event,reason,now,caseId))
  try {
    await db.batch(statements)
  } catch (error) {
    // A lost acknowledgement after commit must never cause another purchase.
    if (swap || acquire) {
      const committed=await db.prepare(`SELECT o.* FROM orders o JOIN sms_demo_purchases p ON p.order_id=o.id
        WHERE o.id=? AND p.issue_id=? AND p.order_version=? AND o.last_event_id=p.issue_id`)
        .bind(o.id,event,o.version+1).first<Order>()
      if (committed) return committed
    }
    throw error
  }
  const current = await db.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first<Order>()
  if (!current) throw new ApiError('未找到订单。',404)
  if (current.last_event_id === receiptEvent) return current
  if (current.last_event_id !== event && (!expiry || cancel)) {
    if (closing && current.version===o.version && await db.prepare("SELECT 1 FROM sms_demo_purchases WHERE order_id=? AND state='active' AND close_unknown=1").bind(o.id).first())
      throw new ApiError('号码回收结果待确认，请刷新订单，暂不换号或退卡。',409)
    if (current.version === o.version && (swap || acquire)) return blocked(env,'模拟采购预算或每小时取号额度不足，请稍后再试。')
    throw new ApiError('订单已更新，请刷新后再操作。',409)
  }
  return current
}
export async function sweepDemo(env:Env) {
  if (env.ORDER_TESTING_ENABLED !== 'true') return
  const due = await env.INTEREST_DB.prepare("SELECT * FROM orders WHERE mode='demo' AND plan='codex-sms-once' AND status='session' AND payment_status='simulated' AND (demo_until<=? OR demo_phone_until<=? OR demo_claim_until<=?) AND NOT EXISTS(SELECT 1 FROM sms_demo_purchases p WHERE p.order_id=orders.id AND p.state='active' AND p.close_unknown=1 AND p.received_at IS NULL) ORDER BY demo_until LIMIT 30").bind(Date.now(),Date.now(),Date.now()).all<Order>()
  for (const o of due.results) await demoTransition(env,o,'demo-expire')
}

export async function demoCountryPrices(env: Env) {
  const prices = await env.INTEREST_DB.prepare('SELECT gb_cents AS GB, mx_cents AS MX FROM sms_demo_rules WHERE id=1')
    .first<{ GB: number; MX: number }>()
  if (!prices) throw new ApiError('暂时无法读取模拟售价。', 503)
  return prices
}
