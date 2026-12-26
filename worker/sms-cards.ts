import { singleTestAuth } from './channels.ts'
import { fivesimCheck } from './fivesim/client.ts'
import { isSmsCountry, isSellableSmsCountry, sellableSmsCountries, smsCountries, type SmsCountry } from '../shared/sms-countries.ts'
import { confirmRiskChange } from './admin-auth.ts'
import { ApiError, body, hash, json, type Env, type Value } from './platform.ts'
import { sweepDemo } from './sms-demo.ts'
import type { Order } from './order-state.ts'

export const revokedCardSql="EXISTS(SELECT 1 FROM orders WHERE sms_card_id=sms_cards.id AND sms_card_state='banned')"
const encode = new TextEncoder()
const hex = (bytes:Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
const random = (size:number) => crypto.getRandomValues(new Uint8Array(size))
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const randomPrefix=()=>Array.from(random(4),v=>alphabet[v%32]).join('')

async function cardKey(env:Env) {
  const secret=env.SMS_CARD_KEY
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new ApiError('卡密加密密钥未配置。',503)
  const raw=Uint8Array.from(secret.match(/../g)!,part=>parseInt(part,16))
  return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
}

async function seal(key:CryptoKey, country:string, prefix:string) {
  const id=crypto.randomUUID()
  const code=(prefix || randomPrefix())+'-'+country+'-'+hex(random(16)).toUpperCase()
  const iv=random(12)
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode.encode(id)},key,encode.encode(code))
  return {code,record:{id,prefix:code.slice(0,4),suffix:code.slice(-6),digest:await hash(code),
    ciphertext:btoa(String.fromCharCode(...iv,...new Uint8Array(encrypted)))}}
}

async function listCards(request:Request,env:Env) {
  await sweepDemo(env)
  const p=new URL(request.url).searchParams
  const page=Math.max(1,Math.min(1000000,Math.trunc(Number(p.get('page'))||1)))
  const pageSize=20
  const filters:string[]=[]
  const args:Value[]=[]
  const now=Date.now()

  const blocked=`(state='banned' OR (expires_at IS NOT NULL AND expires_at<=?) OR ${revokedCardSql})`
  // The storage lock is released on cancellation. Group previously validated cards by usage history.
  const usageStatus="CASE WHEN status='available' AND EXISTS(SELECT 1 FROM orders WHERE sms_card_id=sms_cards.id) THEN 'locked' ELSE status END"
  const lastOrder="COALESCE(order_id,(SELECT id FROM orders WHERE sms_card_id=sms_cards.id ORDER BY created_at DESC,rowid DESC LIMIT 1))"
  const tab=p.get('status')
  if (tab) {
    filters.push(tab==='banned' ? blocked : 'NOT '+blocked)
    args.push(now)
    if (tab!=='banned') {
      filters.push(usageStatus+'=?')
      args.push(tab)
    }
  }
  for (const column of ['country','state']) {
    const value=p.get(column)
    if (!value) continue
    if (column==='state' && value==='expired') {
      filters.push('expires_at<=?')
      args.push(now)
    } else {
      filters.push(column+'=?')
      args.push(value)
    }
  }
  const query=p.get('q')?.trim().toUpperCase()
  if (query) {
    filters.push(`(instr(prefix,?)>0 OR instr(suffix,?)>0 OR instr(upper(${lastOrder}),?)>0)`)
    args.push(query,query,query)
  }
  const where=filters.length?' WHERE '+filters.join(' AND '):''
  const db=env.INTEREST_DB
  const count=await db.prepare('SELECT COUNT(*) AS n FROM sms_cards'+where).bind(...args).first<{n:number}>()
  const rows=await db.prepare(`SELECT id,prefix,suffix,country,status,${usageStatus} AS usageStatus,state,expires_at AS expiresAt,
      created_at AS createdAt,${lastOrder} AS orderId,
      (SELECT COUNT(*) FROM orders WHERE sms_card_id=sms_cards.id) AS uses,
      ${revokedCardSql} AS revoked,ciphertext IS NOT NULL AS copyable
      FROM sms_cards${where} ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`)
    .bind(...args,pageSize,(page-1)*pageSize).all<{copyable:number;revoked:number;status:string;state:string;expiresAt:number|null}>()
  return json({cards:rows.results.map(c=>({...c,revoked:!!c.revoked,copyable:!!c.copyable && !c.revoked && c.status!=='used' && c.state!=='banned' && (c.expiresAt===null || c.expiresAt>now)})),total:count?.n??0,page,pageSize})
}

export async function smsCards(request: Request, env: Env) {
  if (request.method==='GET') return listCards(request,env)
  if (request.method!=='POST') throw new ApiError('请求方式不支持。',405)
  const db=env.INTEREST_DB, now=Date.now()
  const data=await body(request)
  const audit=(action:string,target:string,note:string)=>db.prepare(
    'INSERT INTO admin_audit(id,action,target_id,note,created_at) VALUES(?,?,?,?,?)'
  ).bind(crypto.randomUUID(),'sms-card-'+action,target,note,now)
  if (data.action==='verify-returned' && env.SMS_DEMO_DISABLED==='true'){
    const card=await availableCard(env,{partner_id:null},data.cdk)
    const row=await db.prepare("SELECT order_id FROM local_single_test WHERE card_id=? AND phase IN ('cancelled','ended')").bind(card.id).first<{order_id:string}>()
    if(!row)throw new ApiError('请核对此次测试卡密。',409)
    return json({orderId:row.order_id})
  }
  if (data.action==='generate') {
    const {country,count,days}=data
    if(env.SMS_CARD_ONLY==='true'&&(!isSellableSmsCountry(country)||data.trial))throw new ApiError('当前仅可生成'+sellableSmsCountries.map(code=>smsCountries[code].name).join('、')+'的正式卡密。')
    if (!isSmsCountry(country)) throw new ApiError('请选择支持的接码国家。')
    if (typeof count!=='number'||!Number.isInteger(count)||count<1||count>100 ||
        typeof days!=='number'||!Number.isInteger(days)||days<1||days>3650)
      throw new ApiError('数量限 1 至 100 张，有效期限 1 至 3650 天。')
    if (typeof data.prefix!=='string'||(data.prefix!==''&&!/^[A-Za-z0-9]{4}$/.test(data.prefix)))
      throw new ApiError('前缀请留空或输入 4 位字母、数字。')
    const key=await cardKey(env), prefix=data.prefix.toUpperCase()
    await confirmRiskChange(env,data.totp)
    const trial=data.trial===true
    // The test card is a development aid. Refuse it unless the deployment opts in
    // explicitly, so a production admin can never issue one.
    if(trial && env.SMS_TRIAL_ENABLED!=='true') throw new ApiError('当前环境未开启真实取号测试。',403)
    if(trial && (count!==1 || country!=='MX' || env.SMS_DEMO_DISABLED!=='true')) throw new ApiError('单次测试仅支持 1 张墨西哥卡密。')
    if(trial && await db.prepare('SELECT slot FROM local_single_test').first()) throw new ApiError('已生成过本次测试卡，不允许重复授权。',409)
    const channels=trial ? (await db.prepare("SELECT id FROM api_channels WHERE base='https://5sim.net/v1'").all<{id:string}>()).results : []
    if(trial && channels.length!==1)throw new ApiError('请先确保只有一个 5SIM 渠道。')
    const cards=await Promise.all(Array.from({length:count},()=>seal(key,country,prefix)))
    await db.batch([
      db.prepare(`INSERT INTO sms_cards(id,digest,suffix,country,created_at,prefix,ciphertext,expires_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.digest'),json_extract(value,'$.suffix'),
          ?,?,json_extract(value,'$.prefix'),json_extract(value,'$.ciphertext'),? FROM json_each(?)`)
        .bind(country,now,now+days*86400000,JSON.stringify(cards.map(c=>c.record))),
      ...(trial?[db.prepare('INSERT INTO local_single_test(slot,card_id,channel_id,updated) VALUES(1,?,?,?)').bind(cards[0].record.id,channels[0].id,now)]:[]),
      audit('generate',cards[0].record.id,JSON.stringify({count,country,days,trial}))
    ])
    return json({codes:cards.map(c=>c.code)})
  }
  const {id,state}=data
  if (data.action==='history') {
    if (typeof id!=='string') throw new ApiError('卡密编号无效。')
    let liveUsage: unknown[]=[]
    if(env.SMS_CARD_ONLY==='true'){
      const rows=await db.prepare(`SELECT o.id AS orderId,o.demo_country AS country,o.status,o.created_at AS createdAt,
        CASE WHEN a.supplier=o.card_supplier THEN o.sms_phone END AS phone,a.supplier AS realId,
        CASE WHEN a.outcome='returned' THEN 'returned' ELSE o.card_phase END AS channelPhase,a.cost,a.issued AS issuedAt
        FROM orders o LEFT JOIN card_allocations a ON a.order_id=o.id
        WHERE o.sms_card_id=? AND o.card_phase IS NOT NULL ORDER BY o.created_at DESC,a.issued DESC`).bind(id).all()
      liveUsage=rows.results
    }
    const usage=await db.prepare(`SELECT o.id AS orderId,o.demo_country AS country,o.status,o.created_at AS createdAt,
      o.refunded_cents AS refundedCents,o.refund_hold AS refundHold,
      (SELECT r.status FROM refund_cases r WHERE r.order_id=o.id ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1) AS refundStatus,
      a.issue_id AS purchaseId,a.amount AS purchaseAmount,a.state AS settlement,a.close_unknown AS closeUnknown,
      o.sms_card_state='banned' AS revoked,p.phone,(o.status='cancelled' AND p.phone=o.demo_last_phone) AS phoneBanned,p.issued_at AS issuedAt,p.demo_code AS code,p.phone=o.sms_phone AS currentPhone
      FROM orders o LEFT JOIN sms_card_phones p ON p.order_id=o.id
      LEFT JOIN sms_demo_purchases a ON a.order_id=p.order_id AND a.phone=p.phone AND a.order_version=p.seq
      WHERE o.sms_card_id=? AND o.mode='demo' ORDER BY o.created_at DESC,o.id,p.seq DESC`)
      .bind(id).all<{orderId:string;phone:string|null;realId?:number;channelPhase?:string}>()
    const archived=await db.prepare('SELECT order_id,supplier_id,issued_phone FROM local_cancelled_allocations WHERE card_id=?').bind(id).all<{order_id:string;supplier_id:number;issued_phone:string|null}>()
    const records=new Map(archived.results.map(r=>[r.order_id,r]))
    for(const item of usage.results){
      const previous=records.get(item.orderId)
      if(previous){item.channelPhase='cancelled';item.realId=previous.supplier_id;item.phone=previous.issued_phone}
    }
    const trial=await db.prepare('SELECT order_id,supplier_id,issued_phone,channel_id,phase FROM local_single_test WHERE card_id=? AND supplier_id IS NOT NULL').bind(id).first<{order_id:string;supplier_id:number;issued_phone:string|null;channel_id:string;phase:string}>()
    const entry=trial && usage.results.find(u=>u.orderId===trial.order_id)
    if(trial && entry){
      entry.channelPhase=trial.phase
      entry.realId=trial.supplier_id
      entry.phone=trial.issued_phone
      if(!entry.phone && env.SMS_CARD_ONLY!=='true'){
        try{
          const order=await fivesimCheck(await singleTestAuth(env,trial.channel_id),trial.supplier_id)
          if(order.country==='mexico' && order.product==='openai'){
            entry.phone=order.phone
            await db.prepare('UPDATE local_single_test SET issued_phone=? WHERE card_id=? AND supplier_id=? AND issued_phone IS NULL').bind(order.phone,id,trial.supplier_id).run()
          }
        }catch{ /* Keep the confirmed receipt visible if historical lookup fails. */ }
      }
    }
    await audit('history',id,'查看卡密使用记录').run()
    return json({usage:[...liveUsage,...usage.results]})
  }
  const ids=data.ids===undefined ? [id] : data.ids
  if (!Array.isArray(ids)||!ids.length||ids.length>100||new Set(ids).size!==ids.length||
      ids.some(v=>typeof v!=='string'||!v||v.length>64)) throw new ApiError('请选择 1 至 100 张不同的卡密。')
  await sweepDemo(env)
  const selected=JSON.stringify(ids)
  const eligible=`id IN (SELECT value FROM json_each(?)) AND state!='banned' AND status!='used' AND NOT ${revokedCardSql}
    AND (expires_at IS NULL OR expires_at>?)`
  const changed=()=>new ApiError('部分卡密已失效或状态已变更，请刷新后重新选择。',409)
  if (data.action==='copy') {
    const key=await cardKey(env)
    const {results}=await db.prepare(`SELECT id,ciphertext,digest FROM sms_cards WHERE ${eligible} AND ciphertext IS NOT NULL`)
      .bind(selected,Date.now()).all<{id:string;ciphertext:string;digest:string}>()
    if (results.length!==ids.length) throw changed()
    const codes=await Promise.all(ids.map(async cardId=>{
      const row=results.find(r=>r.id===cardId)!
      try {
        const bytes=Uint8Array.from(atob(row.ciphertext),c=>c.charCodeAt(0))
        const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encode.encode(cardId)},key,bytes.slice(12))
        const code=new TextDecoder().decode(decrypted)
        if (await hash(code)!==row.digest) throw new Error()
        return code
      } catch { throw new ApiError('卡密解密失败，请检查卡密密钥。',409) }
    }))
    const recorded=await db.prepare(`INSERT INTO admin_audit(id,action,target_id,note,created_at)
      SELECT ?,'sms-card-copy',?,?,? WHERE (SELECT COUNT(*) FROM sms_cards WHERE ${eligible})=? RETURNING id`)
      .bind(crypto.randomUUID(),ids[0],selected,Date.now(),selected,Date.now(),ids.length).first()
    if (!recorded) throw changed()
    return json(data.ids===undefined ? {code:codes[0]} : {codes})
  }
  if (data.action==='state' && (state==='enabled'||state==='disabled'||state==='banned')) {
    if(env.SMS_CARD_ONLY==='true' && await db.prepare("SELECT 1 FROM sms_cards WHERE id IN (SELECT value FROM json_each(?)) AND status='locked'").bind(selected).first())
      throw new ApiError('进行中卡密请先完成或退号。',409)
    const auditId=crypto.randomUUID()
    await db.batch([
      db.prepare(`UPDATE sms_cards SET state=? WHERE id IN (SELECT value FROM json_each(?))
        AND (SELECT COUNT(*) FROM sms_cards WHERE ${eligible} AND state!=? ${env.SMS_CARD_ONLY==='true'?"AND status='available'":''})=?`)
        .bind(state,selected,selected,Date.now(),state,ids.length),
      db.prepare("INSERT INTO admin_audit(id,action,target_id,note,created_at) SELECT ?,'sms-card-state',?,?,? WHERE changes()=?")
        .bind(auditId,ids[0],JSON.stringify({state,ids}),now,ids.length)
    ])
    if (!await db.prepare('SELECT id FROM admin_audit WHERE id=?').bind(auditId).first()) throw changed()
    return json({ok:true})
  }
  throw new ApiError('操作无效。')
}

export async function availableCard(env:Env, order:Pick<Order,'partner_id'>, input:unknown) {
  if (order.partner_id || typeof input !== 'string') throw new ApiError('请输入接码卡密。')
  const code=input.trim().toUpperCase()
  if (!/^(?:SMS|[A-Z0-9]{4})-[A-Z]{2}-[0-9A-F]{32}$/.test(code)) throw new ApiError('接码卡密格式不正确。',409)
  await sweepDemo(env)
  const card=await env.INTEREST_DB.prepare(`SELECT id,country FROM sms_cards WHERE digest=? AND status='available' AND state='enabled' AND (expires_at IS NULL OR expires_at>?) AND NOT ${revokedCardSql}`)
    .bind(await hash(code),Date.now()).first<{id:string;country:SmsCountry}>()
  if (!card || !isSmsCountry(card.country)) throw new ApiError('卡密不可用，请核对卡密或已有订单。',409)
  return card
}
