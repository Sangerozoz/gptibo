import { useState } from 'react'
import { useResource } from '@/lib/use-resource'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'

type Connection = {
  configured: boolean
  consoleUrl?: string
  balance?: { available: number; frozen: number }
  products?: Array<{
    code: string
    name: string
    points: number
    enabled: number
  }>
}

export function XGiftPanel({ revision }: { revision: number }) {
  const [tick, setTick] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const { data, loading, error } = useResource<Connection>(
    '/api/admin/xgift/status',
    revision + tick,
  )
  const platform = data?.consoleUrl === 'https://api.shop.example.invalid'
  const amount = (value: number) => (platform ? `¥${(value / 100).toFixed(2)}` : `${value} 点`)
  const state = loading && !data ? '读取中' : error ? '连接异常' : !data?.configured ? '未配置' : '已连接'
  const tone = state === '已连接' ? 'is-ready' : state === '连接异常' ? 'is-error' : ''
  const detail = error
    ? error
    : data?.configured
      ? `可用余额 ${data.balance ? amount(data.balance.available) : '暂不可用'} · 冻结 ${data.balance ? amount(data.balance.frozen) : '暂不可用'}`
      : '尚未配置供应商账户'

  return (
    <div style={{ flexWrap: 'wrap' }}>
      <div className="integration-service-icon"><Sparkles size={19} /></div>
      <div className="integration-service-copy">
        <h3>X Premium</h3>
        <p>{detail}</p>
      </div>
      <span role="status" className={`connection-state ${tone}`}>{state}</span>
      <Button variant="outline" disabled={loading} onClick={() => setTick(v => v + 1)}>
        {loading ? '检测中…' : '检测连接'}
      </Button>
      {data?.configured && (data.products?.length ?? 0) > 0 && (
        <Button variant="outline" onClick={() => setExpanded(v => !v)}>
          {expanded ? '收起套餐' : '查看套餐'}
        </Button>
      )}
      {expanded && data?.products && data.products.length > 0 && (
        <div style={{ flexBasis: '100%', marginTop: 8 }} className="admin-table-scroll overflow-auto">
          <table className="admin-table">
            <thead>
              <tr><th>套餐</th><th>代码</th><th>采购价</th><th>状态</th></tr>
            </thead>
            <tbody>
              {data.products.map(p => (
                <tr key={p.code}>
                  <td>{p.name}</td>
                  <td><code>{p.code}</code></td>
                  <td>{amount(p.points)} / 单</td>
                  <td>{p.enabled ? '可供货' : '暂不可供货'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
