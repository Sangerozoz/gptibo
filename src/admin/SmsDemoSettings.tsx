import { useEffect, useState, type ReactNode, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, errorMessage, RequestError } from '@/lib/api'

import { parsePlanPrice } from './product-plans'

const countries = [['gbCents', '英国'], ['mxCents', '墨西哥']] as const
const endpoint = '/api/admin/direct-store/sms-demo'
const fields = [
  ['phoneMinutes', '单号有效期（分钟）', 1, 60],
  ['minutes', '整单有效期（分钟）', 1, 60],
  ['swaps', '免费换号（次/单）', 0, 5],
  ['cooldown', '换号冷却（秒）', 0, 600],
  ['hourly', '每人每小时下单（笔）', 1, 100],
  ['issueHourly', '每人每小时取号（次）', 1, 100],
  ['budget', '每日预算（元）', 0, 100000],
  ['cost', '单次取号成本（元）', 1, 1000],
] as const

type Settings = Record<typeof fields[number][0], number> & {
  gbCents: number; mxCents: number
  salesCents: number; grossProfitCents: number
  version: number; reserved: number; spent: number; returnedAmount: number; netCost: number; paused: boolean; refunds: number; returns: number; blocked: number
}

function useSmsDemo(revision: number) {
  const [data, setData] = useState<Settings>()
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    api<Settings>(endpoint, undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(e => {
      if (controller.signal.aborted) return
      if (e instanceof RequestError && e.status === 404) setData(undefined)
      else setError(errorMessage(e))
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision, refresh])

  return { data, setData, loading, error, setError, retry: () => setRefresh(n => n + 1) }
}

const yuan = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 0, maximumFractionDigits: 2 })

export function SmsDemoOverview({ revision }: { revision: number }) {
  const { data, error, retry } = useSmsDemo(revision)
  if (error) return <p className="admin-error" role="alert">接码统计加载失败 <Button variant="outline" size="sm" onClick={retry}>重试</Button></p>
  if (!data) return null
  return <section className="admin-panel sms-demo-overview" aria-label="今日接码模拟收支">
    <div className="admin-panel-title">
      <h2>Codex 接码 · 今日模拟收支</h2>
      <span>北京时间 · 预算 ¥{data.budget}{data.reserved > 0 && <> · 已预留 ¥{data.reserved}</>} · 拦截 {data.blocked} 次</span>
    </div>
    <dl className="sms-demo-costs">
      <div title="今日完成订单的金额扣除已退款金额"><dt>销售额</dt><dd>{yuan.format(data.salesCents / 100)}</dd></div>
      <div><dt>累计采购</dt><dd>¥{data.spent}</dd></div>
      <div><dt>退回金额</dt><dd>¥{data.returnedAmount}</dd></div>
      <div><dt>净成本</dt><dd>¥{data.netCost}</dd></div>
      <div title="销售额减去今日净成本"><dt>毛利润</dt><dd data-loss={data.grossProfitCents < 0}>{yuan.format(data.grossProfitCents / 100)}</dd></div>
    </dl>
    {data.paused && <p className="admin-error" role="alert">预算不足，已暂停新订单</p>}
    {data.refunds > 0 && <p className="admin-subtle">待处理退款 {data.refunds} 笔</p>}
  </section>
}

function checkRules(r: Settings) {
  const warnings: string[] = []
  for (const [key, label, min, max] of fields) {
    if (!Number.isInteger(r[key]) || r[key] < min || r[key] > max)
      return { invalid: label + '需填写 ' + min + ' 至 ' + max + ' 的整数', warnings }
  }
  if (r.phoneMinutes > r.minutes) return { invalid: '单号有效期不能超过整单有效期', warnings }
  const perOrder = r.swaps + 1
  const demand = r.hourly * perOrder
  if (demand > r.issueHourly)
    warnings.push(`每小时 ${r.hourly} 单全部换满需取号 ${demand} 次，当前限 ${r.issueHourly} 次。`)
  const duration = r.minutes * 60
  const natural = Math.ceil(duration / Math.max(r.phoneMinutes * 60, r.cooldown))
  if (r.swaps * r.cooldown >= duration)
    warnings.push(`受冷却限制，整单最多换号 ${Math.ceil(duration / r.cooldown) - 1} 次。`)
  else if (natural < perOrder)
    warnings.push(`每次等到单号到期再换，整单最多使用 ${natural} 个号码。`)
  const available = Math.floor((r.budget - r.spent - r.reserved) / r.cost)
  if (available < 1) warnings.push('今日可用预算不足，新订单将暂停。')
  else if (available < perOrder) warnings.push(`扣除已用和预留后，今日预算仅够再取号 ${available} 次。`)
  return { invalid: '', warnings }
}

type Plans = (prices: ReactNode) => ReactNode

export function SmsDemoSettings({ enabled, revision, children }: { enabled: boolean; revision: number; children: Plans }) {
  return enabled ? <SmsSettings revision={revision}>{children}</SmsSettings> : children(null)
}

function SmsSettings({ revision, children }: { revision: number; children: Plans }) {
  const { data, setData, loading, error, setError, retry } = useSmsDemo(revision)
  const [saving, setSaving] = useState(false)
  const [prices, setPrices] = useState<Record<string, string>>({})
  const [priceNotice, setPriceNotice] = useState('')
  const [priceError, setPriceError] = useState('')
  const value = (key: 'gbCents' | 'mxCents') => prices[key] ?? ((data?.[key] ?? 0) / 100).toFixed(2)

  async function savePrices() {
    if (!data || saving || loading) return
    const gbCents = parsePlanPrice(value('gbCents'))
    const mxCents = parsePlanPrice(value('mxCents'))
    if (gbCents === null || mxCents === null) {
      setPriceError('售价需为 0.01–100000 元，最多两位小数。')
      return
    }
    setSaving(true)
    try {
      const rules = Object.fromEntries(fields.map(([key]) => [key, data[key]]))
      const next = await api<Settings>(endpoint, { ...rules, gbCents, mxCents, version: data.version })
      setData(next)
      setDraft(old => old?.version === data.version ? { ...old, version: next.version } : undefined)
      setPrices({})
      setPriceError('')
      setPriceNotice('售价已保存')
    } catch (e) { setPriceError(errorMessage(e)) }
    finally { setSaving(false) }
  }
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState<Settings>()
  const { invalid, warnings } = data ? checkRules(draft?.version === data.version ? draft : data) : { invalid: '', warnings: [] }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!data || loading || saving || invalid) return
    const form = new FormData(event.currentTarget)
    const rules = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))]))
    const { gbCents, mxCents } = data
    setSaving(true)
    setNotice('')
    setError('')
    try {
      setData(await api<Settings>(endpoint, { ...rules, gbCents, mxCents, version: data.version }))
      setNotice('已保存')
    } catch (e) { setError(errorMessage(e)) }
    finally { setSaving(false) }
  }

  if (!data && !error) return children(loading ? <tr><td colSpan={5}>售价加载中…</td></tr> : null)
  return <><section className="sms-demo-settings">
    {data && <form key={fields.map(([key]) => data[key]).join(',')} className="direct-admin-form" onSubmit={save} onChange={event => {
      setError('')
      setNotice('')
      const form = new FormData(event.currentTarget)
      const next = { ...data }
      for (const [key] of fields) next[key] = Number(form.get(key) || NaN)
      setDraft(next)
    }}>
      <div className="direct-product-plan-heading">
        <h3>接码规则 <span className="admin-subtle">本地模拟</span></h3>
        <div className="sms-demo-actions">
          {notice && <span role="status">{notice}</span>}
          <Button type="submit" disabled={loading || saving || !!invalid}>{saving ? '保存中…' : '保存规则'}</Button>
        </div>
      </div>
      <div className="direct-admin-fields">
        {fields.map(([key, label, min, max]) => <label key={key}>{label}
          <Input name={key} type="number" required min={min} max={max} step={1} defaultValue={data[key]} disabled={saving || loading} />
        </label>)}
      </div>
      <div aria-live="polite">
        {invalid && <p className="admin-error">{invalid}</p>}
        {warnings.length > 0 && <div className="sms-rule-warning">
          <strong>规则提醒 · 可保存</strong>
          {warnings.map(message => <p key={message}>{message}</p>)}
        </div>}
      </div>
    </form>}
    {error && <p className="admin-error" role="alert">{error} {!data && <Button variant="outline" onClick={retry}>重试</Button>}</p>}
  </section>
  {children(data ? <>
    {countries.map(([key, name], index) => <tr key={key}>
      <td colSpan={2}>{name}</td>
      <td className="direct-plan-price"><label><span>¥</span>
        <Input aria-label={name + '售价（元/次）'} inputMode="decimal" value={value(key)} disabled={loading || saving}
          onChange={event => {
            setPrices({ ...prices, [key]: event.target.value })
            setPriceNotice('')
            setPriceError('')
          }} />
        <small>/ 次</small>
      </label></td>
      {index === 0 && <td colSpan={2} rowSpan={2}>
        <Button type="button" disabled={loading || saving || !countries.some(([k]) => parsePlanPrice(value(k)) !== data[k])} onClick={savePrices}>保存售价</Button>
        {priceNotice && <p role="status">{priceNotice}</p>}
        {priceError && <p role="alert" className="admin-error">{priceError}</p>}
      </td>}
    </tr>)}
  </> : <tr><td colSpan={5}>售价加载失败</td></tr>)}
  </>
}
