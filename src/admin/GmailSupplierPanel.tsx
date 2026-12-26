import { useRef, useState } from 'react'
import { Mail } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Feedback } from '@/components/workspace-loading'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'

type Config = { configured: boolean; checkoutEnabled: boolean; goodsId: number | null; maxCostCents: number | null }
type Goods = { goodsId: number; name: string; priceCents: number; stock: number; enabled: boolean }
export function GmailSupplierPanel({ revision }: { revision: number }) {
  const [tick, setTick] = useState(0)
  const [goods, setGoods] = useState<Goods>()
  const [goodsBusy, setGoodsBusy] = useState(false)
  const [goodsError, setGoodsError] = useState('')
  const config = useResource<Config>('/api/admin/account_supplier', revision + tick)
  const data = config.data
  const state = config.loading && !data ? '读取中' : config.error ? '连接异常' : !data?.configured ? '未配置' : data.checkoutEnabled ? '已启用' : '已配置'
  const tone = state === '已启用' ? 'is-ready' : state === '连接异常' ? 'is-error' : state === '已配置' ? 'is-pending' : ''
  const detail = config.error
    ? config.error
    : data
      ? `自动购买：${data.checkoutEnabled ? '已启用' : '未启用'} · 成本上限：${data.maxCostCents !== null ? `¥${(data.maxCostCents / 100).toFixed(2)}` : '未设置'}`
      : '付款确认后采购 · 邮件交付'

  async function checkGoods() {
    if (!data?.goodsId || goodsBusy) return
    setGoodsBusy(true)
    setGoodsError('')
    try {
      setGoods(await api<Goods>(`/api/admin/account_supplier/goods/${data.goodsId}`))
    } catch (e) {
      setGoodsError(errorMessage(e))
    } finally {
      setGoodsBusy(false)
    }
  }

  return (
    <div style={{ flexWrap: 'wrap' }}>
      <div className="integration-service-icon"><Mail size={19} /></div>
      <div className="integration-service-copy">
        <h3>Gmail 自动采购</h3>
        <p>{detail}</p>
      </div>
      <span role="status" className={`connection-state ${tone}`}>{state}</span>
      <Button variant="outline" disabled={config.loading} onClick={() => setTick(v => v + 1)}>
        {config.loading ? '刷新中…' : '刷新状态'}
      </Button>
      {data?.configured && data.goodsId && (
        <Button variant="outline" disabled={goodsBusy} onClick={() => void checkGoods()}>
          {goodsBusy ? '查询中…' : '查询库存'}
        </Button>
      )}
      {goodsError && <p role="alert" className="admin-error" style={{ flexBasis: '100%' }}>{goodsError}</p>}
      {goods && (
        <p role="status" style={{ flexBasis: '100%' }}>
          {goods.goodsId} · {goods.name} · 当前进价 ¥{(goods.priceCents / 100).toFixed(2)} · 库存 {goods.stock} · {goods.enabled ? '供应商在售' : '供应商已停售'}
        </p>
      )}
    </div>
  )
}
type Purchase = { state: string; goodsId: number; supplierOrder: string | null; actualCostCents: number | null; maxCostCents: number; updatedAt: number }
export function GmailOrderPanel({ id, revision, orderVersion, onSaved }: { id: string; revision: number; orderVersion: number; onSaved: () => void }) {
  const endpoint = `/api/admin/orders/${id}/account_supplier`, resource = useResource<{ purchase: Purchase | null }>(endpoint, revision)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), lock = useRef(false)
  const [confirmed, setConfirmed] = useState(false), [note, setNote] = useState('')
  async function sync(resolve = false) {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try { await api(endpoint, resolve ? { action: 'confirm-not-purchased', confirmed, note, orderVersion, updatedAt: resource.data?.purchase?.updatedAt } : { action: 'sync' }); onSaved() } catch (e) { setError(errorMessage(e)); onSaved() } finally { lock.current = false; setBusy(false) }
  }
  const labels: Record<string, string> = { prepared: '待确认付款并采购', creating: '采购处理中', unknown: '原采购结果待核对', purchased: '账号采购已核验', rejected: '采购未完成，请核对供应商记录后处理售后' }
  return <section className="email-delivery-panel" aria-label="Gmail 采购记录"><h3>Gmail 采购记录</h3><Feedback error={error || resource.error} loading={resource.loading} data={resource.data} shape="compact" />
    {resource.data?.purchase && <p>{labels[resource.data.purchase.state]}<br />商品编号 {resource.data.purchase.goodsId} · 供应商单号 {resource.data.purchase.supplierOrder ?? '尚未确认'}<br />实际成本 {resource.data.purchase.actualCostCents !== null ? `¥${(resource.data.purchase.actualCostCents / 100).toFixed(2)}` : '待核验'}</p>}
    <Button variant="outline" disabled={busy} onClick={() => void sync()}>{busy ? '正在核对…' : '核对采购与发货进度'}</Button>
    {resource.data?.purchase && ['creating', 'unknown'].includes(resource.data.purchase.state) && <details><summary>已在供应商后台核实原采购未发生</summary><p>仅在核实原订单无扣款、无发货后登记。登记后停止自动采购，可通过售后退款；请勿在说明中填写账号密码。</p><label className="admin-checkbox"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy} />已核实原采购单无扣款、无发货</label><Input aria-label="采购核查说明" value={note} onChange={e => setNote(e.target.value)} maxLength={500} disabled={busy} placeholder="供应商核查记录或处理结果" /><Button variant="outline" disabled={busy || !confirmed || note.trim().length < 6} onClick={() => void sync(true)}>登记采购未发生</Button></details>}
  </section>
}
