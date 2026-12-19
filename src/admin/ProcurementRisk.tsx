import { smsCountryCodes, countryLabel } from '@/lib/sms-country'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import './direct-store.css'

const endpoint = '/api/admin/procurement-risk'
const limits = { limit:'单笔上限', hour:'滚动 1 小时上限', day:'滚动 24 小时上限', threshold:'人工审批门槛' }
const labels: Record<string,string> = Object.fromEntries(smsCountryCodes.map(code => [code, countryLabel(code)]))
type Supplier = Record<keyof typeof limits, number> & {
  id:string; name:string; version:number; paused:boolean; failures:number; maxFailures:number
  hourUsed:number; dayUsed:number; hourRemaining:number; dayRemaining:number; prices:Record<string,number>; alerts:string[]
}
type State = { stopped:boolean; suppliers:Supplier[]; pending:{id:string;supplier:string;cost:number}[] }
type Change = { title:string; body:Record<string,unknown> }
const money = (cents:number) => '¥' + (cents / 100).toLocaleString('zh-CN', {maximumFractionDigits:2})

function Rules({s, locked, verify}:{ s:Supplier; locked:boolean; verify:(change:Change)=>void }) {
  const direct = s.id==='recharge'
  const fields = direct ? {threshold:'订单人工审批门槛'} : limits
  const prices = direct ? {} : s.prices
  const [error,setError] = useState('')
  function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const read = (keys:string[]) => Object.fromEntries(keys.map(k=>[k,Math.round(Number(form.get(k))*100)]))
    const amounts = read(Object.keys(fields))
    if (!direct && (amounts.limit > amounts.hour || amounts.hour > amounts.day)) {
      setError('单笔上限不能超过小时上限，小时上限不能超过每日上限。')
      return
    }
    setError('')
    verify({ title:'保存 '+s.name+' 风控规则', body:{ action:'save', id:s.id, version:s.version, ...amounts,
      maxFailures:Number(form.get('maxFailures')), paused:form.has('paused'), ...(!direct && {prices:read(Object.keys(prices))}) } })
  }
  return <div className="admin-panel">
    <details>
      <summary className="cursor-pointer p-4 text-sm"><strong>{s.name}</strong> · {s.paused ? '已暂停' : '规则启用'} · 连续失败 {s.failures}/{s.maxFailures}
        <span className="admin-subtle block mt-2">{direct ? '第三方代收 · 按订单金额审批' : <>本地预算占用（不代表渠道余额）
          <span className="block mt-1">近 1 小时　{money(s.hourUsed)} / {money(s.hour)}　剩余 {money(s.hourRemaining)}</span>
          <span className="block">近 24 小时　{money(s.dayUsed)} / {money(s.day)}　剩余 {money(s.dayRemaining)}</span></>}</span>
      </summary>
      <form className="direct-admin-form" onSubmit={save}>
        <fieldset disabled={locked} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {Object.entries({...fields,...Object.fromEntries(Object.keys(prices).map(k=>[k,(labels[k] || k)+' 成本上限']))}).map(([key,label])=>
            <label key={key}>{label}（元）<Input required name={key} type="number" min="0.01" step="0.01" defaultValue={(prices[key] ?? s[key as keyof typeof limits])/100} /></label>)}
          <label>连续失败暂停（次）<Input required name="maxFailures" type="number" min={1} step={1} defaultValue={s.maxFailures}/></label>
          <label className="direct-checkbox"><input type="checkbox" name="paused" defaultChecked={s.paused}/>暂停该供应商</label>
        </fieldset>
        {error && <p className="admin-error" role="alert">{error}</p>}
        <Button disabled={locked} type="submit">保存规则</Button>
      </form>
    </details>
    {!!s.alerts.length && <p className="admin-error px-4 pb-4" role="alert">{s.alerts.join(' · ')}</p>}
  </div>
}

export function ProcurementRisk({revision}:{revision:number}) {
  const [refresh,setRefresh] = useState(0)
  const {data,error,loading} = useResource<State>(endpoint, revision+refresh)
  const [change,verify] = useState<Change>()
  const [busy,setBusy] = useState(false)
  const [failure,setFailure] = useState('')
  const [notice,setNotice] = useState('')
  const locked = busy || loading
  async function submit(body:Record<string,unknown>) {
    if (busy) return
    setBusy(true); setFailure(''); setNotice('')
    try {
      await api<State>(endpoint,body)
      verify(undefined); setRefresh(v=>v+1)
      setNotice(body.action === 'stop' ? '已暂停全部渠道' : '操作成功')
    } catch (e) { setFailure(errorMessage(e)) }
    finally { setBusy(false) }
  }
  return <section className="integration-service-section">
    <div className="integration-section-title flex-wrap">
      <div><h2>供应商风控 · 本地模拟</h2><p>5SIM 采购预算用至 70% 提醒，90% 告警，100% 暂停。超单笔上限始终拦截。</p></div>
      <div className="flex gap-3">
        <Button variant="outline" disabled={locked} onClick={()=>setRefresh(v=>v+1)}>刷新</Button>
        {data?.stopped ? <Button disabled={locked} onClick={()=>verify({title:'解除全局暂停',body:{action:'resume'}})}>解除全局暂停</Button>
        : <Button variant="destructive" disabled={busy} onClick={()=>void submit({action:'stop'})}>暂停全部渠道</Button>}
      </div>
    </div>
    <div className="grid gap-3">
      {data?.stopped && <p className="admin-error" role="status">全局暂停中，所有渠道停止新增交易。</p>}
      {(error || (!change && failure)) && <p className="admin-error" role="alert">{error || failure}</p>}
      {notice && <p className="admin-success" role="status">{notice}</p>}
      {data?.suppliers.map(s=><Rules key={s.id+':'+s.version} s={s} locked={locked} verify={verify}/>)}
      {!!data?.pending.length && <h3>待审批订单</h3>}
      {data?.pending.map(p=><div key={p.id} className="flex flex-wrap items-center gap-3 text-sm">
        <span className="flex-1 break-all">{p.id} · {data.suppliers.find(s=>s.id===p.supplier)?.name ?? p.supplier} · {p.supplier==='recharge'?'订单金额':'采购成本'} {money(p.cost)}</span>
        {(['approve','reject'] as const).map(action=>{
          const label = action==='approve' ? '批准' : '拒绝'
          return <Button key={action} variant="outline" disabled={locked || (action==='approve' && data.stopped)} onClick={()=>verify({title:label+'订单 '+p.id+' · '+money(p.cost),body:{action,id:p.id}})}>{label}</Button>
        })}
      </div>)}
    </div>
    <Dialog open={!!change} onOpenChange={open=>{if(!open && !busy){verify(undefined);setFailure('')}}}>
      <DialogContent className="info-dialog">
        <DialogHeader><DialogTitle className="break-all">{change?.title}</DialogTitle><DialogDescription>请输入管理员验证器当前的 6 位动态码。</DialogDescription></DialogHeader>
        <form className="grid gap-4" onSubmit={event=>{
          event.preventDefault()
          const code = new FormData(event.currentTarget).get('code')
          event.currentTarget.reset()
          if (change) void submit({...change.body,code})
        }}>
          <Input name="code" autoComplete="one-time-code" aria-label="验证器动态码" required inputMode="numeric" maxLength={6} pattern="[0-9]{6}" disabled={busy}/>
          {failure && <p className="admin-error" role="alert">{failure}</p>}
          <Button type="submit" disabled={busy}>{busy?'验证中…':'确认操作'}</Button>
        </form>
      </DialogContent>
    </Dialog>
  </section>
}
