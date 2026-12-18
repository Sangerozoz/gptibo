import { confirmRiskChange } from './admin-auth.ts'
import { ApiError, body, hash, json, type Env, type Value } from './platform.ts'
import { sweepDemo } from './sms-demo.ts'
import type { Order } from './order-state.ts'

const encode = new TextEncoder()
const hex = (bytes:Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
const random = (size:number) => crypto.getRandomValues(new Uint8Array(size))
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const randomPrefix=()=>Array.from(random(4),v=>alphabet[v%32]).join('')

async function cardKey(env:Env) {
  const secret=env.SMS_CARD_KEY
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new ApiError('本地卡密加密密钥未配置。',503)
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
  for (const column of ['country','status','state']) {
    const value=p.get(column)
    if (!value) continue
    if (column==='state' && value==='expired') {
      filters.push('expires_at<=?')
      args.push(Date.now())
    } else {
      filters.push(column+'=?')
      args.push(value)
    }
  }
  const query=p.get('q')?.trim().toUpperCase()
  if (query) {
    filters.push('(instr(prefix,?)>0 OR instr(suffix,?)>0 OR instr(upper(order_id),?)>0)')
    args.push(query,query,query)
  }
  const where=filters.length?' WHERE '+filters.join(' AND '):''
  const db=env.INTEREST_DB
  const count=await db.prepare('SELECT COUNT(*) AS n FROM sms_cards'+where).bind(...args).first<{n:number}>()
  const rows=await db.prepare(`SELECT id,prefix,suffix,country,status,state,expires_at AS expiresAt,
      created_at AS createdAt,order_id AS orderId,
      (SELECT COUNT(*) FROM orders WHERE sms_card_id=sms_cards.id) AS uses,ciphertext IS NOT NULL AS copyable
      FROM sms_cards${where} ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`)
    .bind(...args,pageSize,(page-1)*pageSize).all<{copyable:number}>()
  return json({cards:rows.results.map(c=>({...c,copyable:!!c.copyable})),total:count?.n??0,page,pageSize})
}

export async function smsCards(request: Request, env: Env) {
  if (request.method==='GET') return listCards(request,env)
  if (request.method!=='POST') throw new ApiError('请求方式不支持。',405)
  const db=env.INTEREST_DB, now=Date.now()
  const data=await body(request)
  const audit=(action:string,target:string,note:string)=>db.prepare(
    'INSERT INTO admin_audit(id,action,target_id,note,created_at) VALUES(?,?,?,?,?)'
  ).bind(crypto.randomUUID(),'sms-card-'+action,target,note,now)
  if (data.action==='generate') {
    const {country,count,days}=data
    if (country!=='GB' && country!=='MX') throw new ApiError('请选择英国或墨西哥。')
    if (typeof count!=='number'||!Number.isInteger(count)||count<1||count>100 ||
        typeof days!=='number'||!Number.isInteger(days)||days<1||days>3650)
      throw new ApiError('数量限 1 至 100 张，有效期限 1 至 3650 天。')
    if (typeof data.prefix!=='string'||(data.prefix!==''&&!/^[A-Za-z0-9]{4}$/.test(data.prefix)))
      throw new ApiError('前缀请留空或输入 4 位字母、数字。')
    const key=await cardKey(env), prefix=data.prefix.toUpperCase()
    await confirmRiskChange(env,data.totp)
    const cards=await Promise.all(Array.from({length:count},()=>seal(key,country,prefix)))
    await db.batch([
      db.prepare(`INSERT INTO sms_cards(id,digest,suffix,country,created_at,prefix,ciphertext,expires_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.digest'),json_extract(value,'$.suffix'),
          ?,?,json_extract(value,'$.prefix'),json_extract(value,'$.ciphertext'),? FROM json_each(?)`)
        .bind(country,now,now+days*86400000,JSON.stringify(cards.map(c=>c.record))),
      audit('generate',cards[0].record.id,JSON.stringify({count,country,days}))
    ])
    return json({codes:cards.map(c=>c.code)})
  }
  const {id,state}=data
  if (typeof id!=='string') throw new ApiError('卡密编号无效。')
  if (data.action==='history') {
    const usage=await db.prepare(`SELECT o.id AS orderId,o.demo_country AS country,o.status,o.created_at AS createdAt,
      p.phone,p.issued_at AS issuedAt,p.demo_code AS code,p.phone=o.sms_phone AS currentPhone
      FROM orders o LEFT JOIN sms_card_phones p ON p.order_id=o.id
      WHERE o.sms_card_id=? AND o.mode='demo' ORDER BY o.created_at DESC,o.id,p.seq DESC`)
      .bind(id).all()
    await audit('history',id,'查看模拟接码记录').run()
    return json({usage:usage.results})
  }
  if (data.action==='copy') {
    const row=await db.prepare('SELECT ciphertext,digest FROM sms_cards WHERE id=?').bind(id)
      .first<{ciphertext:string|null;digest:string}>()
    if (!row?.ciphertext) throw new ApiError('旧卡未保存密文，无法复制。',409)
    const key=await cardKey(env)
    let code:string
    try {
      const bytes=Uint8Array.from(atob(row.ciphertext),c=>c.charCodeAt(0))
      const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encode.encode(id)},key,bytes.slice(12))
      code=new TextDecoder().decode(decrypted)
      if (await hash(code)!==row.digest) throw new Error()
    } catch { throw new ApiError('卡密解密失败，请检查本地密钥。',409) }
    await audit('copy',id,'读取完整卡密').run()
    return json({code})
  }
  if (data.action==='state' && (state==='enabled'||state==='disabled'||state==='banned')) {
    const auditId=crypto.randomUUID()
    await db.batch([
      db.prepare(`UPDATE sms_cards SET state=? WHERE id=? AND state!='banned' AND state!=?
        AND (expires_at IS NULL OR expires_at>?)
        AND (status='available' OR (status='locked' AND ?='banned'))`).bind(state,id,state,now,state),
      db.prepare("INSERT INTO admin_audit(id,action,target_id,note,created_at) SELECT ?,'sms-card-state',?,?,? WHERE changes()=1")
        .bind(auditId,id,state,now)
    ])
    if (!await db.prepare('SELECT id FROM admin_audit WHERE id=?').bind(auditId).first())
      throw new ApiError('当前卡密状态不允许此操作，请刷新。',409)
    return json({ok:true})
  }
  throw new ApiError('操作无效。')
}

export async function availableCard(env:Env, order:Order, input:unknown) {
  if (order.partner_id || typeof input !== 'string') throw new ApiError('请输入接码卡密。')
  const code=input.trim().toUpperCase()
  if (!/^(?:SMS|[A-Z0-9]{4})-(GB|MX)-[0-9A-F]{32}$/.test(code)) throw new ApiError('接码卡密格式不正确。',409)
  await sweepDemo(env)
  const card=await env.INTEREST_DB.prepare("SELECT id,country FROM sms_cards WHERE digest=? AND status='available' AND state='enabled' AND (expires_at IS NULL OR expires_at>?)")
    .bind(await hash(code),Date.now()).first<{id:string;country:'GB'|'MX'}>()
  if (!card) throw new ApiError('卡密不可用，请核对卡密或已有订单。',409)
  return card
}
