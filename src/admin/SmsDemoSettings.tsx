import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, errorMessage, RequestError } from '@/lib/api'

const endpoint = '/api/admin/direct-store/sms-demo'
const fields = [
  ['phoneMinutes', '单个号码有效期（分钟）', 1, 60],
  ['minutes', '整笔订单有效期（分钟）', 1, 60],
  ['swaps', '每单免费换号次数', 0, 5],
  ['cooldown', '换号冷却（秒）', 0, 600],
  ['hourly', '每用户每小时下单上限（笔）', 1, 100],
  ['issueHourly', '每用户每小时取号上限（次）', 1, 100],
  ['budget', '每日模拟采购预算（元）', 0, 100000],
  ['cost', '每次模拟取号成本（元）', 1, 1000],
] as const

type Settings = Record<typeof fields[number][0], number> & {
  version: number; spent: number; returnedAmount: number; netCost: number; paused: boolean; refunds: number; returns: number; blocked: number
}

export function SmsDemoSettings({ revision }: { revision: number }) {
  const [data, setData] = useState<Settings>()
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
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
      setNotice('模拟规则已保存。')
    } catch (e) { setError(errorMessage(e)) }
    finally { setSaving(false) }
  }

  if (!data && !error) return null
  return <details className="sms-demo-settings">
    <summary>Codex 接码 · 本地模拟规则
      {data && <span className="admin-subtle">今日采购 ¥{data.spent} / ¥{data.budget} · 拦截 {data.blocked} 次</span>}
      {data?.paused && <strong role="alert">预算不足，已暂停取号</strong>}
    </summary>
    {data && <form key={data.version} className="direct-admin-form" onSubmit={save} onChange={() => setNotice('')}>
      <section aria-label="今日模拟费用">
        <p>今日模拟费用 · 北京时间</p>
        <dl className="sms-demo-costs">
          <div><dt>累计采购</dt><dd>¥{data.spent}</dd></div>
          <div><dt>退回金额</dt><dd>¥{data.returnedAmount}</dd></div>
          <div><dt>净成本</dt><dd>¥{data.netCost}</dd></div>
        </dl>
        <p>净成本 = 今日累计采购 − 今日供应商退回。退回金额不恢复采购预算。</p>
      </section>
      <p>首次取号开始计时。换号只重置单号计时，最晚在整单到期时结束。单号到期自动回收，有次数可手动换号。整单到期或无可用换号机会时登记退款。仅使用模拟数据，不会扣款。</p>
      <div className="direct-admin-fields">
        {fields.map(([key, label, min, max]) => <label key={key}>{label}
          <Input name={key} type="number" required min={min} max={max} step={1} defaultValue={data[key]} disabled={saving || loading} />
        </label>)}
      </div>
      <p>首次取号和每次换号均计入取号上限和采购预算。预算设为 0 时暂停取号。</p>
      <p>用户退款待处理 {data.refunds} 笔 · 模拟供应商累计退回 {data.returns} 次</p>
      <div className="sms-demo-actions">
        <Button type="submit" disabled={loading || saving}>{saving ? '保存中…' : '保存模拟规则'}</Button>
        <Button type="button" variant="outline" disabled={loading || saving} onClick={() => setRefresh(n => n + 1)}>{loading ? '刷新中…' : '刷新统计'}</Button>
        {notice && <span role="status">{notice}</span>}
      </div>
    </form>}
    {error && <p className="admin-error" role="alert">{error} {!data && <Button variant="outline" onClick={() => setRefresh(n => n + 1)}>重试</Button>}</p>}
  </details>
}
