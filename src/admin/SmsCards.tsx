import { useEffect, useState, type FormEvent } from 'react'
import { Switch } from '@/components/ui/switch'
import { Copy, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { defaultSmsCountry, countryLabel, type SmsCountry } from '@/lib/sms-country'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { AdminSelect } from './AdminSelect'

const endpoint = '/api/admin/sms-cards'
const countries = { MX:countryLabel('MX'), GB:countryLabel('GB') }
const statuses = { available:'未使用', locked:'使用中', used:'已核销' }
const states = {enabled:'已启用', disabled:'已停用', banned:'已封禁'}
const initial = {q:'', country:'', status:'', state:''}
const options = (items:Record<string,string>) => Object.entries(items).map(([value,label])=>({value,label}))
const filters = [
  ['country','全部国家',countries],
  ['status','全部使用状态',statuses],
  ['state','全部管理状态',{...states,expired:'已过期'}],
] as const
type Card = {
  id:string; country:SmsCountry; status:keyof typeof statuses; state:keyof typeof states
  uses:number; suffix:string; prefix:string|null; createdAt:number; expiresAt:number|null; orderId:string|null; copyable:boolean
}
type Cards = {cards:Card[]; total:number; page:number; pageSize:number}
type Usage = { orderId:string; country:SmsCountry; status:string; createdAt:number; issuedAt:number|null; phone:string|null; code:string|null; currentPhone:number|null }
type Modal = {kind:'history';card:Card;usage:Usage[]} | {kind:'generate'} | {kind:'ban';card:Card} | {kind:'codes';codes:string[]}
const masked = (card:Card) => (card.prefix || 'SMS')+'••••'+card.suffix
const date = (time:number) => new Date(time).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})

export function SmsCards({revision}:{revision:number}) {
  const [refresh,setRefresh] = useState(0)
  const [search,setSearch] = useState('')
  const [query,setQuery] = useState(initial)
  const [page,setPage] = useState(1)
  const params = new URLSearchParams({page:String(page)})
  for (const [key,value] of Object.entries(query)) if (value) params.set(key,value)
  const {data,error,loading} = useResource<Cards>(endpoint+'?'+params,revision+refresh)
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const next=Math.min(...(data?.cards ?? []).map(c=>c.expiresAt ?? Infinity).filter(t=>t>now))
    if (!Number.isFinite(next)) return
    const timer=window.setTimeout(()=>setNow(Date.now()),Math.min(2147483647,Math.max(1,next-Date.now())))
    return ()=>window.clearTimeout(timer)
  },[data,now])
  const [country,setCountry] = useState<string>(defaultSmsCountry)
  const [busy,setBusy] = useState(false)
  const [modal,setModal] = useState<Modal>()
  const [failure,setFailure] = useState('')
  const [notice,setNotice] = useState('')

  function open(next?:Modal) {
    setModal(next)
    setFailure('')
    setNotice('')
  }
  function reset() {
    setSearch('')
    setQuery(initial)
    setPage(1)
  }
  function filter(e:FormEvent) {
    e.preventDefault()
    const input=search.trim()
    // Full codes never go into query strings. Use only their searchable suffix.
    const q=/^YMX-[a-f0-9]{32}$/i.test(input) ? input : input.slice(-6)
    setSearch(q)
    setQuery({...query,q})
    setPage(1)
  }
  async function run(task:()=>Promise<void>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    setNotice('')
    try { await task() }
    catch (e) { setFailure(errorMessage(e)) }
    finally { setBusy(false) }
  }
  function generate(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    void run(async()=>{
      const {codes}=await api<{codes:string[]}>(endpoint,{action:'generate',country,totp:String(form.get('totp')),
        count:Number(form.get('count')),days:Number(form.get('days')),prefix:String(form.get('prefix')).trim()})
      open({kind:'codes',codes})
      reset()
      setRefresh(v=>v+1)
    })
  }
  function change(card:Card,state:Card['state']) {
    void run(async()=>{
      await api(endpoint,{action:'state',id:card.id,state})
      open()
      setNotice(masked(card)+' '+states[state])
      if (page>1 && data?.cards.length===1 && query.state && query.state!==state) setPage(v=>v-1)
      setRefresh(v=>v+1)
    })
  }
  async function copy(codes:string[],label:string) {
    try {
      await navigator.clipboard.writeText(codes.join('\n'))
      setNotice(label+'已复制')
    } catch {
      open({kind:'codes',codes})
      setFailure('请选中卡密手动复制。')
    }
  }
  function copyCard(card:Card) {
    void run(async()=>{
      const {code}=await api<{code:string}>(endpoint,{action:'copy',id:card.id})
      await copy([code],masked(card)+' ')
    })
  }
  function history(card:Card) {
    void run(async()=>{
      const {usage}=await api<{usage:Usage[]}>(endpoint,{action:'history',id:card.id})
      open({kind:'history',card,usage})
    })
  }
  const pages=data ? Math.max(1,Math.ceil(data.total/data.pageSize)) : 1
  const feedback=<>{failure && <p className="admin-error" role="alert">{failure}</p>}
    {notice && <p role="status" className="admin-subtle">{notice}</p>}</>
  return <section className="admin-panel">
    <form className="admin-filters" onSubmit={filter}>
      <div className="admin-search"><Search size={16}/><Input aria-label="查找接码卡密" placeholder="前缀、尾号或订单号" autoComplete="off" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      {filters.map(([key,label,items])=><AdminSelect key={key} label={label}
        options={[{value:'all',label},...options(items)]} value={query[key] || 'all'}
        onChange={value=>{setQuery({...query,[key]:value==='all'?'':value});setPage(1)}}/>)}
      <Button type="submit" variant="outline">查询</Button>
      <Button type="button" variant="ghost" onClick={reset}>重置</Button>
      <Button type="button" disabled={busy} onClick={()=>{setCountry(defaultSmsCountry);open({kind:'generate'})}}>生成卡密</Button>
    </form>
    {!modal && (failure || notice) && <div className="px-5 pt-4">{feedback}</div>}
    {error && <p role="alert" className="admin-error p-5">{error}</p>}
    <div className="admin-table-scroll overflow-auto" aria-busy={loading}>
      <table className="admin-table sms-card-table"><thead><tr>
        <th>卡密 / 订单号</th><th>国家</th><th>使用状态</th><th>启用</th><th>到期 / 生成时间</th><th>操作</th>
      </tr></thead><tbody>
      {data?.cards.map(card=>{
        const expired=card.expiresAt!==null && card.expiresAt<=Math.max(now,Date.now())
        const enabled=card.state==='enabled'
        const inactive=expired || card.status==='used' || card.state==='banned'
        return <tr key={card.id}>
          <td><div className="flex items-center gap-1"><code>{masked(card)}</code>
            <Button size="icon" variant="ghost" aria-label={'快捷复制 '+masked(card)} title="复制卡密" disabled={busy || !card.copyable} onClick={()=>copyCard(card)}><Copy size={14}/></Button>
          </div>{card.orderId && <small className="block mt-1 max-w-36 break-all whitespace-normal select-all text-muted-foreground">{card.orderId}</small>}</td>
          <td>{countries[card.country]}</td>
          <td>{statuses[card.status]}{card.state==='banned' && ' · 已封禁'}{expired && ' · 已过期'}
            {card.uses>0 && <button className="block mt-1 cursor-pointer text-primary hover:underline" disabled={busy} onClick={()=>history(card)}>使用记录</button>}
          </td>
          <td><Switch className="disabled:grayscale" aria-label={'启用 '+masked(card)} checked={enabled}
            disabled={busy || loading || inactive || card.status==='locked'} onCheckedChange={value=>change(card,value?'enabled':'disabled')} /></td>
          <td>{card.expiresAt ? date(card.expiresAt) : '长期有效'}<span className="block mt-1 text-muted-foreground">{date(card.createdAt)}</span></td>
          <td><div className="flex gap-2 items-center">
            <Button variant="outline" disabled={busy || !card.copyable} onClick={()=>copyCard(card)}>复制卡密</Button>
            <Button variant="ghost" className="text-destructive disabled:text-muted-foreground" disabled={busy || loading || inactive} onClick={()=>open({kind:'ban',card})}>封禁</Button>
          </div></td>
        </tr>
      })}
      {!data?.cards.length && !error && <tr><td colSpan={6} className="text-center admin-subtle">{loading?'加载中…':'暂无匹配卡密'}</td></tr>}
      </tbody></table>
    </div>
    {data && <div className="admin-pagination"><span>共 {data.total} 条 · 第 {page} / {pages} 页</span><div>
      <Button variant="outline" disabled={page<=1} onClick={()=>setPage(page-1)}>上一页</Button>
      <Button variant="outline" disabled={page>=pages} onClick={()=>setPage(page+1)}>下一页</Button>
    </div></div>}
    <Dialog open={!!modal} onOpenChange={value=>{if(!value && !busy) open()}}>
      <DialogContent className="info-dialog">
        {modal?.kind==='history' && <>
          <DialogHeader><DialogTitle>使用记录</DialogTitle><DialogDescription>{masked(modal.card)} · 本地模拟</DialogDescription></DialogHeader>
          <div className="grid gap-3 max-h-[55vh] overflow-y-auto">
            {modal.usage.map((u,i)=><div key={i} className="admin-panel grid gap-2 p-4 text-sm">
              <div className="flex items-center justify-between gap-3"><strong>{countries[u.country]}</strong>
                <span className="admin-subtle">{u.code ? '已核销' : u.status==='failed' ? '已退回' : !u.phone ? '待取号' : u.currentPhone ? '等待接码' : '已回收'}</span></div>
              <div>手机号　{u.phone || '未取号'}</div>
              <div>验证码　<strong>{u.code || '—'}</strong></div>
              <small className="text-muted-foreground break-all">{u.orderId}</small>
              <small className="text-muted-foreground">{u.issuedAt ? '取号时间 ' + date(u.issuedAt) : '下单时间 ' + date(u.createdAt)}</small>
            </div>)}
          </div>
        </>}
        {modal?.kind==='generate' && <>
          <DialogHeader><DialogTitle>生成卡密</DialogTitle><DialogDescription>每张卡密可兑换一次 Codex 接码服务。有效期从生成时开始。</DialogDescription></DialogHeader>
          <form className="sms-card-generation grid gap-4" onSubmit={generate}>
            <div className="grid grid-cols-2 gap-4">
              <label className="grid gap-2 text-sm">生成数量<Input name="count" type="number" min={1} max={100} defaultValue={1} required/></label>
              <div className="grid gap-2 text-sm"><label htmlFor="sms-card-country">接码国家</label>
                <AdminSelect id="sms-card-country" label="卡密国家" options={options(countries)} value={country} onChange={setCountry} disabled={busy}/></div>
              <label className="grid gap-2 text-sm">有效期（天）<Input name="days" type="number" min={1} max={3650} defaultValue={30} required/></label>
              <label className="grid gap-2 text-sm">卡密前缀<Input name="prefix" placeholder="默认随机" maxLength={4} pattern="[A-Za-z0-9]{4}" title="请填写 4 位字母或数字" autoComplete="off"/></label>
            </div>
            <p className="admin-subtle">一次最多 100 张。前缀留空随机生成，也可填写 4 位英文字母或数字。</p>
            <label className="grid gap-2 text-sm">身份验证器动态码
              <Input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="请输入 6 位动态码" required/>
            </label>
            {feedback}
            <Button type="submit" disabled={busy}>{busy?'生成中…':'确认生成'}</Button>
          </form>
        </>}
        {modal?.kind==='codes' && <>
          <DialogHeader><DialogTitle>接码卡密 · {modal.codes.length} 张</DialogTitle><DialogDescription>每行一张，关闭后可在卡密表格中单独复制。</DialogDescription></DialogHeader>
          <textarea className="w-full rounded-xl border p-3 font-mono text-xs" aria-label="完整卡密" readOnly rows={Math.min(12,modal.codes.length*2+1)} value={modal.codes.join('\n')} onFocus={e=>e.currentTarget.select()}/>
          {feedback}
          <Button disabled={busy} onClick={()=>void run(()=>copy(modal.codes,''))}>{modal.codes.length>1?'复制全部':'复制卡密'}</Button>
        </>}
        {modal?.kind==='ban' && <>
          <DialogHeader><DialogTitle>永久封禁卡密？</DialogTitle>
            <DialogDescription>{masked(modal.card)} 封禁后无法重新启用。{modal.card.status==='locked' && '当前订单可继续使用，退回后不可再次兑换。'}</DialogDescription>
          </DialogHeader>
          {feedback}
          <div className="flex justify-end gap-3"><Button variant="outline" disabled={busy} onClick={()=>open()}>取消</Button>
            <Button variant="destructive" disabled={busy || (modal.card.expiresAt!==null && modal.card.expiresAt<=Math.max(now,Date.now()))} onClick={()=>change(modal.card,'banned')}>确认封禁</Button></div>
        </>}
      </DialogContent>
    </Dialog>
  </section>
}
