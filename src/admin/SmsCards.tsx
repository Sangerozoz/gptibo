import { useEffect, useState, type FormEvent } from 'react'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Switch } from '@/components/ui/switch'
import { Copy, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { defaultSmsCountry, smsCountryCodes, countryLabel, sellableSmsCountries, type SmsCountry } from '@/lib/sms-country'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { AdminSelect } from './AdminSelect'

const endpoint = '/api/admin/sms-cards'
const countries = Object.fromEntries(smsCountryCodes.map(code => [code, countryLabel(code)]))
// Card-only mode sells just the countries the supplier actually routes.
const sellableCountries = Object.fromEntries(sellableSmsCountries.map(code => [code, countryLabel(code)]))
const statuses = { available:'未使用', locked:'使用中', used:'已使用' }
const states = {enabled:'已启用', disabled:'已停用', banned:'已封禁'}
const tabs = {...statuses,banned:'已封禁'}
const initial = {q:'', country:'', status:'available', state:''}
const options = (items:Record<string,string>) => Object.entries(items).map(([value,label])=>({value,label}))
const filters = [
  ['country','全部国家',countries],
  ['state','全部管理状态',{enabled:states.enabled,disabled:states.disabled}],
] as const
type Card = {
  id:string; country:SmsCountry; status:keyof typeof statuses; usageStatus:keyof typeof statuses; state:keyof typeof states
  revoked:boolean; uses:number; suffix:string; prefix:string|null; createdAt:number; expiresAt:number|null; orderId:string|null; copyable:boolean
}
type Cards = {cards:Card[]; total:number; page:number; pageSize:number}
const settlementLabels = { active:'使用中', consumed:'已结算', pending:'待退回', confirmed:'已退回', rejected:'退回被拒', mismatch:'退回金额不符' }
const refundLabels = { pending:'待审核', approved:'已批准，待退款', refunded:'已退款', rejected:'已拒绝', cancelled:'申请已取消' }
type Usage = { cost?:number; channelPhase?:string; refundStatus:keyof typeof refundLabels|null; refundedCents:number; refundHold:number; realId?:number; purchaseId:string|null; purchaseAmount:number|null; settlement:keyof typeof settlementLabels|null; closeUnknown:number; phoneBanned:number; revoked:boolean; orderId:string; country:SmsCountry; status:string; createdAt:number; issuedAt:number|null; phone:string|null; code:string|null; currentPhone:number|null }
type Modal = {kind:'history';card:Card;usage:Usage[]} | {kind:'generate'} | {kind:'ban';cards:Card[]} | {kind:'codes';codes:string[]}
const masked = (card:Card) => (card.prefix || 'SMS')+'••••'+card.suffix
const date = (time:number) => new Date(time).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})

export function SmsCards({revision,cardOnly,trialEnabled}:{revision:number;cardOnly?:boolean;trialEnabled?:boolean}) {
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
    const timer=window.setTimeout(()=>{setNow(Date.now());setRefresh(v=>v+1)},Math.min(2147483647,Math.max(1,next-Date.now())))
    return ()=>window.clearTimeout(timer)
  },[data,now])
  const [country,setCountry] = useState<string>(defaultSmsCountry)
  const [busy,setBusy] = useState(false)
  const [modal,setModal] = useState<Modal>()
  const [failure,setFailure] = useState('')
  const [notice,setNotice] = useState('')

  useEffect(()=>{
    if (modal || (!notice && !failure)) return
    const timer=window.setTimeout(()=>{setNotice('');setFailure('')},failure ? 6000 : 2200)
    return ()=>window.clearTimeout(timer)
  },[modal,notice,failure])
  const [selected,setSelected] = useState<string[]>([])
  const [switching,setSwitching] = useState<Record<string,'saving'|'refreshing'>>({})
  useEffect(()=>{
    if (!loading) setSwitching(rows=>Object.fromEntries(Object.entries(rows).filter(([,phase])=>phase==='saving')))
  },[loading,data,error])
  useEffect(()=>{ setSelected([]) },[page,query])
  // A same-page refresh must not collapse the bulk toolbar or select new rows.
  useEffect(()=>{
    if (data) setSelected(ids=>ids.filter(id=>data.cards.some(card=>card.id===id)))
  },[data])
  const expiredAt = (c:Card)=>c.expiresAt!==null && c.expiresAt<=Math.max(now,Date.now())
  const eligible = (c:Card)=>!expiredAt(c) && !c.revoked && c.status!=='used' && c.state!=='banned'
  const selectable = (data?.cards ?? []).filter(eligible)
  const chosen = selectable.filter(c=>selected.includes(c.id))
  const copyable = chosen.filter(c=>c.copyable)
  const enabledCards = chosen.filter(c=>c.state==='enabled')
  const disabledCards = chosen.filter(c=>c.state==='disabled')
  const pending = busy || (loading && !data) || !!error
  const bulkPending = pending || loading || chosen.some(card=>card.id in switching)
  const allSelected = selectable.length>0 && chosen.length===selectable.length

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
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const form=new FormData(e.currentTarget)
    void run(async()=>{
      const {codes}=await api<{codes:string[]}>(endpoint,{action:'generate',trial:trialEnabled===true&&form.has('trial'),country,totp:String(form.get('totp')),
        count:Number(form.get('count')),days:Number(form.get('days')),prefix:String(form.get('prefix')).trim()})
      open({kind:'codes',codes})
      reset()
      setRefresh(v=>v+1)
    })
  }
  async function toggle(card:Card,enabled:boolean) {
    if (pending || card.id in switching) return
    setFailure('')
    setNotice('')
    setSwitching(rows=>({...rows,[card.id]:'saving'}))
    try {
      await api(endpoint,{action:'state',ids:[card.id],state:enabled?'enabled':'disabled'})
      if (query.state && page>1 && data?.cards.length===1) setPage(current=>current===page ? page-1 : current)
    } catch (e) {
      setFailure(errorMessage(e))
    } finally {
      setSwitching(rows=>({...rows,[card.id]:'refreshing'}))
      setRefresh(v=>v+1)
    }
  }
  function change(cards:Card[],state:Card['state']) {
    void run(async()=>{
      await api(endpoint,{action:'state',ids:cards.map(c=>c.id),state})
      open()
      setSelected([])
      if (state==='banned') setNotice(cards.length+' 张卡密已封禁')
      if (page>1 && data?.cards.length===cards.length && query.state && query.state!==state) setPage(v=>v-1)
      setRefresh(v=>v+1)
    })
  }
  async function copy(codes:string[],label:string) {
    const text=codes.join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setNotice(label+'已复制')
      return
    } catch {
      // The async clipboard API is unavailable outside a secure context, which is
      // exactly where an admin previews the store. Fall through to execCommand
      // rather than opening the manual-copy dialog.
    }
    try {
      const area=document.createElement('textarea')
      area.value=text
      area.setAttribute('readonly','')
      area.style.position='fixed'
      area.style.opacity='0'
      area.style.pointerEvents='none'
      document.body.appendChild(area)
      area.select()
      const ok=document.execCommand('copy')
      document.body.removeChild(area)
      if (ok) { setNotice(label+'已复制'); return }
    } catch {
      // Both paths failed; the dialog is the last resort.
    }
    open({kind:'codes',codes})
    setFailure('浏览器禁止自动复制，请手动选取。')
  }
  function copyCards(cards:Card[]) {
    void run(async()=>{
      const {codes}=await api<{codes:string[]}>(endpoint,{action:'copy',ids:cards.map(c=>c.id)})
      await copy(codes,cards.length===1 ? masked(cards[0])+' ' : cards.length+' 张卡密')
    })
  }
  function history(card:Card) {
    void run(async()=>{
      const {usage}=await api<{usage:Usage[]}>(endpoint,{action:'history',id:card.id})
      open({kind:'history',card,usage})
    })
  }
  const pages=data ? Math.max(1,Math.ceil(data.total/data.pageSize)) : 1
  useEffect(()=>{ if (!loading && data && page>pages) setPage(pages) },[data,loading,page,pages])
  const feedback=<>{failure && <p className="admin-error" role="alert">{failure}</p>}
    {notice && <p role="status" className="admin-subtle">{notice}</p>}</>
  return <section className="admin-panel">
    <Tabs value={query.status} className="gap-0" onValueChange={value=>{
      setQuery(current=>({...current,status:String(value),state:value==='banned'?'':current.state}))
      setSelected([])
      setPage(1)
    }}>
      <TabsList variant="line" aria-label="卡密使用状态" className="mx-4 mt-4">
        {Object.entries(tabs).map(([value,label])=><TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
      </TabsList>
      <TabsContent key={query.status} value={query.status} className="min-w-0">
    <form className="admin-filters" onSubmit={filter}>
      <div className="admin-search"><Search size={16}/><Input aria-label="查找接码卡密" placeholder="前缀、尾号或订单号" autoComplete="off" value={search} onChange={e=>setSearch(e.target.value)}/></div>
      {filters.filter(([key])=>key!=='state' || query.status!=='banned').map(([key,label,items])=><AdminSelect key={key} label={label}
        options={[{value:'all',label},...options(items)]} value={query[key] || 'all'}
        onChange={value=>{setQuery({...query,[key]:value==='all'?'':value});setPage(1)}}/>)}
      <Button type="submit" variant="outline">查询</Button>
      <Button type="button" variant="ghost" onClick={()=>{setSearch('');setQuery({...initial,status:query.status});setPage(1)}}>重置</Button>
      <Button type="button" disabled={busy} onClick={()=>{setCountry(defaultSmsCountry);open({kind:'generate'})}}>生成卡密</Button>
    </form>
    {chosen.length>0 && <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b" role="group" aria-label="卡密批量操作">
      <span className="admin-subtle mr-auto">已选 {chosen.length} 张</span>
      <Button variant="outline" disabled={bulkPending || !copyable.length} onClick={()=>copyCards(copyable)}>批量复制（{copyable.length}）</Button>
      <Button variant="outline" disabled={bulkPending || !disabledCards.length} onClick={()=>change(disabledCards,'enabled')}>批量启用（{disabledCards.length}）</Button>
      <Button variant="outline" disabled={bulkPending || !enabledCards.length} onClick={()=>change(enabledCards,'disabled')}>批量停用（{enabledCards.length}）</Button>
      <Button variant="outline" className="text-destructive" disabled={bulkPending} onClick={()=>open({kind:'ban',cards:chosen})}>批量封禁（{chosen.length}）</Button>
      <Button variant="ghost" disabled={busy} onClick={()=>setSelected([])}>取消选择</Button>
    </div>}
    {!modal && (failure || notice) && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-background rounded-xl border shadow-md px-4 py-3 pointer-events-none">{feedback}</div>}
    {error && <p role="alert" className="admin-error p-5">{error}</p>}
    <div className="admin-table-scroll overflow-auto" aria-busy={loading}>
      <table className="admin-table sms-card-table"><thead><tr>
        <th><input type="checkbox" aria-label="全选本页可操作卡密" checked={allSelected}
          ref={node=>{if(node) node.indeterminate=!!chosen.length && !allSelected}}
          disabled={pending || !selectable.length} onChange={e=>setSelected(e.target.checked ? selectable.map(c=>c.id) : [])}/></th>
        <th>卡密 / 订单号</th><th>国家</th><th>使用状态</th><th>启用</th><th>到期 / 生成时间</th><th>操作</th>
      </tr></thead><tbody>
      {data?.cards.map(card=>{
        const expired=expiredAt(card)
        const enabled=card.state==='enabled'
        const inactive=!eligible(card)
        return <tr key={card.id}>
          <td><input type="checkbox" aria-label={'选择 '+masked(card)} disabled={pending || inactive}
            checked={!inactive && selected.includes(card.id)} onChange={e=>setSelected(e.target.checked ? [...selected,card.id] : selected.filter(id=>id!==card.id))}/></td>
          <td><div className="flex items-center gap-1"><code>{masked(card)}</code>
            <Button size="icon" variant="ghost" aria-label={'快捷复制 '+masked(card)} title="复制卡密" disabled={pending || inactive || !card.copyable} onClick={()=>copyCards([card])}><Copy size={14}/></Button>
          </div>{card.orderId && <small className="block mt-1 max-w-36 break-all whitespace-normal select-all text-muted-foreground">{card.orderId}</small>}</td>
          <td>{countries[card.country]}</td>
          <td>{card.revoked || card.state==='banned' || expired ? '已封禁' : statuses[card.usageStatus ?? card.status]}
            {card.uses>0 && <button className="block mt-1 cursor-pointer text-primary hover:underline" disabled={busy} onClick={()=>history(card)}>使用记录</button>}
          </td>
          <td><Switch className="disabled:grayscale" aria-label={'启用 '+masked(card)} checked={!inactive && enabled}
            aria-busy={card.id in switching} disabled={pending || inactive || card.id in switching} onCheckedChange={value=>void toggle(card,value)} /></td>
          <td>{card.expiresAt ? date(card.expiresAt) : '长期有效'}<span className="block mt-1 text-muted-foreground">{date(card.createdAt)}</span></td>
          <td><div className="flex gap-2 items-center">
            <Button variant="outline" disabled={pending || inactive || !card.copyable} onClick={()=>copyCards([card])}>复制卡密</Button>
            <Button variant="ghost" className="text-destructive disabled:text-muted-foreground" disabled={pending || inactive || card.id in switching} onClick={()=>open({kind:'ban',cards:[card]})}>封禁</Button>
          </div></td>
        </tr>
      })}
      {!data?.cards.length && !error && <tr><td colSpan={7} className="text-center admin-subtle">{loading?'加载中…':'暂无匹配卡密'}</td></tr>}
      </tbody></table>
    </div>
    {data && <div className="admin-pagination"><span>共 {data.total} 条 · 第 {page} / {pages} 页</span><div>
      <Button variant="outline" disabled={page<=1} onClick={()=>setPage(page-1)}>上一页</Button>
      <Button variant="outline" disabled={page>=pages} onClick={()=>setPage(page+1)}>下一页</Button>
    </div></div>}
      </TabsContent>
    </Tabs>
    <Dialog open={!!modal} onOpenChange={value=>{if(!value && !busy) open()}}>
      <DialogContent className="info-dialog">
        {modal?.kind==='history' && <>
          <DialogHeader><DialogTitle>使用记录</DialogTitle><DialogDescription>{masked(modal.card)} · {cardOnly?'卡密兑换':modal.usage.some(u=>u.realId)?'5SIM 真实取号':'本地模拟'}</DialogDescription></DialogHeader>
          <div className="grid gap-3 max-h-[55vh] overflow-y-auto">
            {modal.usage.map((u,i)=><div key={i} className="admin-panel grid gap-2 p-4 text-sm">
              <div className="flex items-center justify-between gap-3"><strong>{countries[u.country]}</strong>
                <span className="admin-subtle">{cardOnly && u.cost!==undefined?({ready:'待取号',buying:'取号中',waiting:'等待短信',review:'待人工核查',returned:'已退回',used:'已核销'} as Record<string,string>)[u.channelPhase??''] : u.realId ? (u.channelPhase==='cancelled'?'已取号 · 已取消':u.channelPhase==='closing'||u.channelPhase==='verify'?'取消待确认':u.status==='session'?'已取号 · 使用中':'已取号 · 已结束') : u.revoked ? '已封禁 · 订单终止' : u.code ? '已核销' : u.phoneBanned ? '号码已封禁 · 卡密已退回' : u.status==='failed' ? '已退回' : !u.phone ? '待取号' : u.currentPhone ? '等待接码' : '已回收'}</span></div>
              <div>手机号　{u.phone || (u.realId?'历史号码暂不可用':'未取号')}</div>
              {cardOnly && u.cost!=null && <div>取号报价　{u.cost} 渠道原币</div>}
              {u.realId ? <div>5SIM 订单号　{u.realId}</div> : <div>验证码　<strong>{u.code || '—'}</strong></div>}
              {u.channelPhase==='cancelled' && <small className="admin-subtle">退号已确认 · 渠道退款到账情况未核实</small>}
              {(u.refundStatus || u.refundHold || u.refundedCents>0) ? <small className="admin-subtle">
                本地模拟售后 · {u.refundStatus ? refundLabels[u.refundStatus] : u.refundHold ? '处理中' : '有退款记录'}
                {u.refundedCents>0 && ' · 累计模拟退款 ¥'+(u.refundedCents/100).toFixed(2)}
              </small> : null}
              {u.settlement && <small className="text-muted-foreground break-all">
                采购 ¥{u.purchaseAmount} · {u.closeUnknown && u.settlement==='active' ? '回收待确认' : settlementLabels[u.settlement]}<br />
                采购编号 {u.purchaseId}
              </small>}
              <small className="text-muted-foreground break-all">{u.orderId}</small>
              <small className="text-muted-foreground">{u.issuedAt ? '取号时间 ' + date(u.issuedAt) : '下单时间 ' + date(u.createdAt)}</small>
            </div>)}
          </div>
        </>}
        {modal?.kind==='generate' && <>
          <DialogHeader><DialogTitle>生成卡密</DialogTitle><DialogDescription>每张卡密可兑换一次 Codex 接码服务。有效期从生成时开始。</DialogDescription></DialogHeader>
          <form className="sms-card-generation grid gap-4" onSubmit={generate}>
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <label className="grid min-w-0 gap-2 text-sm">生成数量<Input name="count" type="number" inputMode="numeric" min={1} max={100} defaultValue={1} required/></label>
              <div className="grid min-w-0 gap-2 text-sm"><label htmlFor="sms-card-country">接码国家</label>
                <AdminSelect id="sms-card-country" label="卡密国家" options={options(cardOnly?sellableCountries:countries)} value={country} onChange={setCountry} disabled={busy}/></div>
              <label className="grid min-w-0 gap-2 text-sm">有效期（天）<Input name="days" type="number" inputMode="numeric" min={1} max={3650} defaultValue={30} required/></label>
              <label className="grid min-w-0 gap-2 text-sm">卡密前缀<Input name="prefix" placeholder="默认随机" maxLength={4} pattern="[A-Za-z0-9]{4}" title="请填写 4 位字母或数字" autoComplete="off"/></label>
            </div>
            <p className="admin-subtle">一次最多 100 张。前缀留空随机生成，也可填写 4 位英文字母或数字。</p>
            {trialEnabled && !cardOnly && country==='MX' && <label className="text-sm"><input name="trial" type="checkbox" /> 真实取号测试（限 1 张）<span className="block admin-subtle">限管理员手动取号，点击取号即提交，最高 0.5 渠道原币。生成和验卡不扣费。</span></label>}
            <label className="grid gap-2 text-sm">身份验证器动态码
              <Input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="请输入 6 位动态码" required/>
            </label>
            {feedback}
            <Button type="submit" disabled={busy}>{busy?'生成中…':'确认生成'}</Button>
          </form>
        </>}
        {modal?.kind==='codes' && <>
          <DialogHeader><DialogTitle>接码卡密 · {modal.codes.length} 张</DialogTitle><DialogDescription>每行一张，关闭后可在卡密表格中单独复制。</DialogDescription></DialogHeader>
          <textarea className="w-full min-h-24 max-h-[min(240px,38dvh)] resize-none overflow-y-auto rounded-xl border bg-muted/30 p-3 font-mono text-xs leading-relaxed" aria-label="完整卡密" readOnly rows={Math.min(8, Math.max(2, modal.codes.length + 1))} value={modal.codes.join('\n')} onFocus={e=>e.currentTarget.select()}/>
          {feedback}
          <Button disabled={busy} onClick={()=>void run(()=>copy(modal.codes,''))}>{modal.codes.length>1?'复制全部':'复制卡密'}</Button>
        </>}
        {modal?.kind==='ban' && <>
          <DialogHeader><DialogTitle>永久封禁卡密？</DialogTitle>
            <DialogDescription>{modal.cards.length===1 ? masked(modal.cards[0]) : '选中的 '+modal.cards.length+' 张卡密'} 将被永久封禁，无法恢复。使用中的订单将立即终止。</DialogDescription>
          </DialogHeader>
          {feedback}
          <div className="flex justify-end gap-3"><Button variant="outline" disabled={busy} onClick={()=>open()}>取消</Button>
            <Button variant="destructive" disabled={pending || modal.cards.some(c=>!eligible(c))} onClick={()=>change(modal.cards,'banned')}>确认封禁</Button></div>
        </>}
      </DialogContent>
    </Dialog>
  </section>
}
