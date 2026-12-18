import { defaultSmsCountry, countryLabel, smsCountries } from '@/lib/sms-country'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { AdminSelect } from './AdminSelect'

const endpoint = '/api/admin/sms-cards'
const countries = { MX:countryLabel('MX'), GB:countryLabel('GB') }
const statuses = { available:'可兑换', locked:'使用中', used:'已核销' }
type Card = {
  id:string; country:keyof typeof smsCountries; status:keyof typeof statuses
  suffix:string; createdAt:number; orderId:string|null
}

export function SmsCards({revision}:{revision:number}) {
  const [refresh,setRefresh] = useState(0)
  const {data,error,loading} = useResource<{cards:Card[]}>(endpoint,revision+refresh)
  const [country,setCountry] = useState<string>(defaultSmsCountry)
  const [busy,setBusy] = useState(false)
  const [code,setCode] = useState('')
  const [message,setMessage] = useState('')
  const [copied,setCopied] = useState(false)

  async function generate() {
    if (busy || code) return
    setBusy(true)
    setMessage('')
    setCopied(false)
    try {
      const result = await api<{code:string}>(endpoint,{country})
      setCode(result.code)
      setRefresh(v=>v+1)
    } catch (e) { setMessage(errorMessage(e)) }
    finally { setBusy(false) }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setMessage('')
    } catch { setMessage('请选中卡密手动复制。') }
  }

  return <section className="integration-service-section">
    <div className="integration-section-title flex-wrap gap-3">
      <div><h2>Codex 接码卡密 · 本地模拟</h2><p>仅限所选国家。收到验证码后核销，超时未收到则退回。</p></div>
      <Button variant="outline" disabled={busy || loading} onClick={()=>setRefresh(v=>v+1)}>刷新</Button>
    </div>
    <div className="flex flex-wrap items-center gap-3 my-4">
      <AdminSelect label="卡密国家" options={Object.entries(countries).map(([value,label])=>({value,label}))}
        value={country} onChange={setCountry} disabled={busy || !!code} />
      <Button onClick={generate} disabled={busy || !!code || !data}>{busy?'生成中…':'生成卡密'}</Button>
    </div>
    {code && <div className="admin-panel p-4 mb-4 grid gap-3">
      <p className="admin-subtle">完整卡密仅显示一次，请复制保存。</p>
      <code className="select-all break-all">{code}</code>
      <div className="flex gap-3">
        <Button onClick={copy}>{copied?'已复制':'复制卡密'}</Button>
        <Button variant="outline" onClick={()=>{setCode(''); setMessage('')}}>已保存，隐藏卡密</Button>
      </div>
    </div>}
    {(message || error) && <p className="admin-error" role="alert">{message || error}</p>}
    {data && (data.cards.length ? <div className="admin-table-scroll max-h-80 overflow-auto">
      <table className="admin-table"><thead><tr>
        <th>卡密尾号</th><th>国家</th><th>状态</th><th>订单号</th><th>生成时间</th>
      </tr></thead><tbody>{data.cards.map(card=><tr key={card.id}>
        <td>•••• {card.suffix}</td><td>{countries[card.country]}</td><td>{statuses[card.status]}</td>
        <td>{card.orderId || '—'}</td><td>{new Date(card.createdAt).toLocaleString('zh-CN')}</td>
      </tr>)}</tbody></table>
    </div> : <p className="admin-subtle">暂无卡密</p>)}
  </section>
}
