import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, errorMessage, RequestError } from '@/lib/api'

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
  salesCents: number; grossProfitCents: number
  version: number; spent: number; returnedAmount: number; netCost: number; paused: boolean; refunds: number; returns: number; blocked: number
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
      <span>北京时间 · 预算 ¥{data.budget} · 拦截 {data.blocked} 次</span>
    </div>
    <dl className="sms-demo-costs">
      <div title="今日完成订单的金额扣除已退款金额"><dt>销售额</dt><dd>{yuan.format(data.salesCents / 100)}</dd></div>
      <div><dt>累计采购</dt><dd>¥{data.spent}</dd></div>
      <div><dt>退回金额</dt><dd>¥{data.returnedAmount}</dd></div>
      <div><dt>净成本</dt><dd>¥{data.netCost}</dd></div>
      <div title="销售额减去今日净成本"><dt>毛利润</dt><dd data-loss={data.grossProfitCents < 0}>{yuan.format(data.grossProfitCents / 100)}</dd></div>
    </dl>
    {data.paused && <p className="admin-error" role="alert">预算不足，已暂停取号</p>}
    {data.refunds > 0 && <p className="admin-subtle">待处理退款 {data.refunds} 笔</p>}
  </section>
}

export function SmsDemoSettings({ revision }: { revision: number }) {
  const { data, setData, loading, error, setError, retry } = useSmsDemo(revision)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!data || loading || saving) return
    const form = new FormData(event.currentTarget)
    const rules = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))]))
    setSaving(true)
    setNotice('')
    setError('')
    try {
      setData(await api<Settings>(endpoint, { ...rules, version: data.version }))
      setNotice('已保存')
    } catch (e) { setError(errorMessage(e)) }
    finally { setSaving(false) }
  }

  if (!data && !error) return null
  return <section className="sms-demo-settings">
    {data && <form key={data.version} className="direct-admin-form" onSubmit={save} onChange={() => setNotice('')}>
      <div className="direct-product-plan-heading">
        <h3>接码规则 <span className="admin-subtle">本地模拟</span></h3>
        <div className="sms-demo-actions">
          {notice && <span role="status">{notice}</span>}
          <Button type="submit" disabled={loading || saving}>{saving ? '保存中…' : '保存规则'}</Button>
        </div>
      </div>
      <div className="direct-admin-fields">
        {fields.map(([key, label, min, max]) => <label key={key}>{label}
          <Input name={key} type="number" required min={min} max={max} step={1} defaultValue={data[key]} disabled={saving || loading} />
        </label>)}
      </div>
      <p className="admin-subtle">换号不延长整单时间。预算设为 0 暂停取号。</p>
    </form>}
    {error && <p className="admin-error" role="alert">{error} {!data && <Button variant="outline" onClick={retry}>重试</Button>}</p>}
  </section>
}
