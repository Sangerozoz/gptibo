import { ApiError, body, json, type Env, type Statement } from './platform.ts'
import { confirmRiskChange } from './admin-auth.ts'
import type { Order } from './order-state.ts'

type Policy = {
  id:string; name:string; prices:string; per_order:number; hourly:number; daily:number; threshold:number
  max_failures:number; failures:number; paused:number; version:number; hourUsed:number; dayUsed:number
}
const hour = 3600000
const positive = (n:unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 10000000000

async function policies(env:Env, now:number) {
  const result = await env.INTEREST_DB.prepare(`SELECT s.*,
    COALESCE(SUM(CASE WHEN l.ts>? THEN l.cost ELSE 0 END),0) hourUsed,
    COALESCE(SUM(l.cost),0) dayUsed FROM risk_suppliers s
    LEFT JOIN risk_spend l ON l.supplier=s.id AND l.ts>? AND (l.hold_until IS NULL OR l.hold_until>?)
    GROUP BY s.id ORDER BY s.id`).bind(now-hour,now-24*hour,now).all<Policy>()
  return result.results.map(s => {
    const alerts:string[] = []
    if (s.id==='recharge') return {
      id:s.id,name:s.name,threshold:s.threshold,maxFailures:s.max_failures,failures:s.failures,
      paused:!!s.paused,version:s.version,alerts:s.failures>=s.max_failures?['连续失败已触发暂停']:alerts
    }
    for (const [label,ratio] of [['小时',s.hourUsed/s.hourly],['24 小时',s.dayUsed/s.daily]] as const) {
      if (ratio>=0.7) alerts.push(label+'额度已用 '+Math.floor(ratio*100)+'%'+(ratio>=1?'，暂停新增采购':ratio>=0.9?'，高风险':'，请关注'))
    }
    if (s.failures>=s.max_failures) alerts.push('连续失败已触发暂停')
    return {id:s.id,name:s.name,prices:JSON.parse(s.prices) as Record<string,number>,limit:s.per_order,
      hour:s.hourly,day:s.daily,threshold:s.threshold,maxFailures:s.max_failures,failures:s.failures,
      paused:!!s.paused,version:s.version,hourUsed:s.hourUsed,dayUsed:s.dayUsed,
      hourRemaining:Math.max(0,s.hourly-s.hourUsed),dayRemaining:Math.max(0,s.daily-s.dayUsed),alerts}
  })
}

async function stopped(env:Env) {
  const row=await env.INTEREST_DB.prepare('SELECT stopped FROM risk_switch WHERE id=1').first<{stopped:number}>()
  return row?.stopped !== 0
}

export async function riskAdmin(request:Request,env:Env) {
  const db=env.INTEREST_DB, now=Date.now()
  if (request.method==='POST') {
    const d=await body(request)
    const id=typeof d.id==='string'?d.id:''
    let update:Statement
    let note=String(d.action)
    if (d.action==='stop'||d.action==='resume') {
      update=db.prepare('UPDATE risk_switch SET stopped=? WHERE id=1').bind(Number(d.action==='stop'))
    } else if (d.action==='approve'||d.action==='reject') {
      update=db.prepare(`UPDATE risk_quotes SET decision=? WHERE id=? AND decision='pending' AND expires>?
        AND supplier_version=(SELECT version FROM risk_suppliers WHERE id=risk_quotes.supplier)
        AND EXISTS(SELECT 1 FROM orders WHERE id=risk_quotes.id AND status='pending' AND payment_status='unpaid')`)
        .bind(d.action==='approve'?'approved':'rejected',id,now)
    } else if (d.action==='save') {
      const s=(await policies(env,now)).find(p=>p.id===id)
      if (!s||s.version!==d.version) throw new ApiError('配置已变化，请刷新。',409)
      if (!positive(d.threshold)||!positive(d.maxFailures)||d.maxFailures>1000||typeof d.paused!=='boolean')
        throw new ApiError('审批门槛或失败次数无效。')
      const reset=s.paused&&!d.paused
      const paused=d.paused||(!reset&&s.failures>=d.maxFailures)
      if (id==='recharge') {
        update=db.prepare(`UPDATE risk_suppliers SET threshold=?,max_failures=?,paused=?,
          failures=CASE WHEN ? THEN 0 ELSE failures END,version=version+1 WHERE id=? AND version=?`)
          .bind(d.threshold,d.maxFailures,Number(paused),Number(reset),id,s.version)
        note=JSON.stringify({threshold:d.threshold,maxFailures:d.maxFailures,paused})
      } else {
        if (!s.prices||!positive(d.limit)||!positive(d.hour)||!positive(d.day)||d.limit>d.hour||d.hour>d.day)
          throw new ApiError('采购限额无效。')
        const prices=d.prices as Record<string,number>
        if (!prices||Object.keys(prices).length!==Object.keys(s.prices).length||!Object.keys(s.prices).every(k=>positive(prices[k])))
          throw new ApiError('请填写每个套餐的采购上限。')
        update=db.prepare(`UPDATE risk_suppliers SET per_order=?,hourly=?,daily=?,threshold=?,max_failures=?,prices=?,paused=?,
          failures=CASE WHEN ? THEN 0 ELSE failures END,version=version+1 WHERE id=? AND version=?`)
          .bind(d.limit,d.hour,d.day,d.threshold,d.maxFailures,JSON.stringify(prices),Number(paused),Number(reset),id,s.version)
        note=JSON.stringify({limit:d.limit,hour:d.hour,day:d.day,threshold:d.threshold,maxFailures:d.maxFailures,prices,paused})
      }
    } else throw new ApiError('未知操作。')
    if (d.action!=='stop') await confirmRiskChange(env,d.code)
    const auditId=crypto.randomUUID()
    await db.batch([update,db.prepare('INSERT INTO admin_audit(id,action,target_id,note,created_at) SELECT ?,?,?,?,? WHERE changes()=1')
      .bind(auditId,'risk-'+d.action,id||'all',note,now)])
    if (!await db.prepare('SELECT id FROM admin_audit WHERE id=?').bind(auditId).first()) throw new ApiError('记录已过期或已被处理。',409)
  } else if (request.method!=='GET') throw new ApiError('请求方式不支持。',405)
  const pending=await db.prepare(`SELECT q.id,q.supplier,q.cost FROM risk_quotes q JOIN orders o ON o.id=q.id
    JOIN risk_suppliers s ON s.id=q.supplier AND s.version=q.supplier_version
    WHERE q.decision='pending' AND q.expires>? AND o.status='pending' AND o.payment_status='unpaid' ORDER BY q.expires LIMIT 100`).bind(now).all()
  return json({stopped:await stopped(env),suppliers:await policies(env,now),pending:pending.results})
}

// No external calls. Only the test payment adapter can advance a quote to payment.
export async function checkDemoBudget(env:Env,o:Order) {
  const sms=o.plan==='codex-sms-once'
  const supplier=sms?'fivesim':'recharge'
  const sku=sms?o.demo_country:o.plan
  const db=env.INTEREST_DB, now=Date.now()
  const s=(await policies(env,now)).find(p=>p.id===supplier)
  if (!s||s.paused||await stopped(env)) throw new ApiError('采购已暂停，未付款。',409)
  const cost=sms?(await db.prepare('SELECT cost FROM sms_demo_rules WHERE id=1').first<{cost:number}>())!.cost*100:o.price_cents
  if (!sku||!positive(cost)|| (sms && (!s.prices||!positive(s.prices[sku])||cost>s.prices[sku]||cost>s.limit)))
    throw new ApiError('采购报价缺失或超出成本上限，未付款。',409)
  if (sms && s.prices && (s.hourUsed+cost>s.hour||s.dayUsed+cost>s.day)) throw new ApiError('采购额度不足，未付款。',409)
  const decision=Math.max(o.price_cents,cost)>s.threshold?'pending':'auto'
  await db.prepare(`INSERT INTO risk_quotes(id,supplier,sku,cost,supplier_version,decision,expires)
    SELECT id,?,?,?,?,?,? FROM orders WHERE id=? AND version=? AND status='pending' AND payment_status='unpaid' AND mode='demo'
    ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,cost=excluded.cost,supplier_version=excluded.supplier_version,
      decision=excluded.decision,expires=excluded.expires
    WHERE risk_quotes.decision!='rejected' AND (risk_quotes.expires<=? OR risk_quotes.supplier_version!=excluded.supplier_version
      OR risk_quotes.sku!=excluded.sku OR risk_quotes.cost!=excluded.cost)`).bind(supplier,sku,cost,s.version,decision,now+15*60000,o.id,o.version,now).run()
  const quote=await db.prepare('SELECT decision FROM risk_quotes WHERE id=?').bind(o.id).first<{decision:string}>()
  if (quote?.decision==='pending') throw new ApiError('订单待人工确认，暂未付款。',409)
  if (!quote||!['auto','approved'].includes(quote.decision)) throw new ApiError('订单已处理或未通过审批，未付款。',409)
}
