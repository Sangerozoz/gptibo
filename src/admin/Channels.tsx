import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import './channels.css'

const path = '/api/admin/channels'
type Channel = { id: string; name: string; base: string }
type Product = { name: string; code: string; price: number; stock: number }
type Result = { balance?: number; products?: Product[] }

export default function Channels({ revision }: { revision: number }) {
  const [version, refresh] = useState(0)
  const { data, error, loading } = useResource<{
    channels: Channel[]
    bases: string[]
  }>(path, revision + version)
  const [busy, setBusy] = useState(false)
  const [message, notify] = useState('')
  return (
    <div className="channel-view">
      <Activation revision={revision} />
      <QuoteSettings revision={revision} />
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const form = e.currentTarget
          setBusy(true)
          notify('')
          try {
            await api(path, {
              action: 'add',
              ...Object.fromEntries(new FormData(form)),
            })
            form.reset()
            notify('已加密保存，请点击「测试连接」验证密钥。')
            refresh((v) => v + 1)
          } catch (e) {
            notify(errorMessage(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <h2>添加渠道</h2>
        <div className="channel-fields">
          <label>
            渠道名称
            <Input
              name="name"
              required
              maxLength={40}
              placeholder="例如 5SIM 主账号"
            />
          </label>
          <label>
            接口地址
            <select name="base" required>
              {data?.bases.map((url, i) => (
                <option key={url} value={url}>
                  {i === 0 ? '5SIM · Bearer' : '供货 · X-API-Key'} · {url}
                </option>
              ))}
            </select>
          </label>
          <label>
            API 密钥
            <Input
              required
              name="key"
              type="password"
              maxLength={4096}
              autoComplete="new-password"
              placeholder="仅保存至本机后端"
            />
          </label>
          <Button type="submit" disabled={busy || !data || loading}>
            保存渠道
          </Button>
        </div>
        <details>
          <summary>如何添加其他供应商？</summary>在 .dev.vars 的 CHANNEL_BASES
          填写可信 HTTPS 接口根地址，多个用英文逗号分隔，重启后选择。仅兼容
          X-API-Key 认证，GET /me 返回 wallet_balance，GET /products 返回
          services 数组，包含 service_id、name、price、stock。
        </details>
        <p role="status">
          {error || message || (loading ? '正在读取渠道…' : '')}
        </p>
      </form>
      {data?.channels.length === 0 && (
        <section>还没有渠道。保存后可查询账户余额和商品库存。</section>
      )}
      {data?.channels.map((item) => (
        <Panel key={item.id} item={item} remove={() => refresh((v) => v + 1)} />
      ))}
    </div>
  )
}

function Panel({ item, remove }: { item: Channel; remove: () => void }) {
  const sim = item.base === 'https://5sim.net/v1'
  const [country, setCountry] = useState('england')
  const [busy, setBusy] = useState('')
  const [message, notify] = useState('')
  const [rows, setRows] = useState<Product[]>()
  const [filter, search] = useState('')
  const [balance, setBalance] = useState<number>()
  const [editing, edit] = useState(false)
  const [limit, show] = useState(50)
  const visible = rows?.filter((p) =>
    (p.name + ' ' + p.code).toLowerCase().includes(filter.trim().toLowerCase()),
  )
  async function run(action: string, key?: string) {
    if (busy) return
    setBusy(action)
    notify('')
    if (action === 'products') setRows(undefined)
    if (action === 'balance') setBalance(undefined)
    try {
      const result = await api<Result>(path, {
        action,
        id: item.id,
        key,
        country,
      })
      const time = new Date().toLocaleTimeString()
      if (action === 'remove') {
        remove()
        return
      }
      if (action === 'rotate') {
        edit(false)
        setRows(undefined)
        setBalance(undefined)
        notify('密钥已更换，请重新测试连接。')
      }
      if (action === 'test') notify('账户连接成功 · ' + time)
      if (action === 'balance') {
        setBalance(result.balance)
        notify('余额已更新 · ' + time)
      }
      if (action === 'products') {
        setRows(result.products)
        search('')
        show(50)
        notify(
          (sim ? '公开报价已更新，未验证密钥' : '商品与库存已更新') +
            ' · ' +
            time,
        )
      }
    } catch (e) {
      notify(errorMessage(e))
    } finally {
      setBusy('')
    }
  }
  return (
    <section>
      <h2>{item.name}</h2>
      <small>{item.base} · 密钥已加密</small>
      {balance !== undefined && <h3>账户余额　{balance} （渠道原币）</h3>}
      <fieldset disabled={!!busy}>
        <Button variant="outline" onClick={() => run('test')}>
          测试连接
        </Button>
        <Button variant="outline" onClick={() => run('balance')}>
          查询余额
        </Button>
        {sim && (
          <label>
            国家
            <Input
              aria-label="国家"
              value={country}
              placeholder="england"
              onChange={(e) => {
                setCountry(e.target.value.trim().toLowerCase())
                setRows(undefined)
                notify('')
              }}
            />
          </label>
        )}
        <Button onClick={() => run('products')}>获取商品和库存</Button>
        <Button variant="ghost" onClick={() => edit(!editing)}>
          {editing ? '取消更换' : '更换密钥'}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            if (confirm('删除渠道「' + item.name + '」及本地密钥？'))
              void run('remove')
          }}
        >
          删除
        </Button>
      </fieldset>
      {editing && (
        <form
          className="channel-fields"
          onSubmit={(e) => {
            e.preventDefault()
            void run('rotate', String(new FormData(e.currentTarget).get('key')))
            e.currentTarget.reset()
          }}
        >
          <Input
            type="password"
            name="key"
            autoComplete="new-password"
            required
            placeholder="填写新密钥"
            aria-label="新密钥"
          />
          <Button type="submit" disabled={!!busy}>
            确认更换
          </Button>
        </form>
      )}
      {sim && (
        <small>
          按 5SIM 国家标识查询公开库存，例如
          england、mexico。每行代表一个运营商。
        </small>
      )}
      <p role="status">{busy ? '请求中…' : message}</p>
      {visible && (
        <>
          <Input
            aria-label="筛选商品"
            placeholder="搜索商品或编号"
            value={filter}
            onChange={(e) => {
              search(e.target.value)
              show(50)
            }}
          />
          <p>共 {visible.length} 条报价</p>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>商品</th>
                  <th>{sim ? '运营商' : '编号'}</th>
                  <th>价格（渠道原币）</th>
                  <th>库存</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, limit).map((p, i) => (
                  <tr key={i}>
                    <td>{p.name}</td>
                    <td>{p.code}</td>
                    <td>{p.price}</td>
                    <td>{p.stock}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length > limit && (
            <Button variant="outline" onClick={() => show(limit + 50)}>
              加载更多
            </Button>
          )}
        </>
      )}
    </section>
  )
}

function QuoteSettings({ revision }: { revision: number }) {
  const path = '/api/admin/sms-quotes'
  const [version, refresh] = useState(0)
  const { data, error, loading } = useResource<{
    enabled: boolean
    demoClosed: boolean
  }>(path, version + revision)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  return (
    <section>
      <h2>卡密兑换 · 5SIM</h2>
      <label>
        <input
          type="checkbox"
          checked={!!data?.enabled}
          disabled={!data || busy || loading}
          onChange={async (e) => {
            setBusy(true)
            setFailure('')
            try {
              await api(path, { enabled: e.target.checked })
              refresh((v) => v + 1)
            } catch (err) {
              setFailure(errorMessage(err))
            } finally {
              setBusy(false)
            }
          }}
        />{' '}
        验卡后显示公开库存和最低报价
      </label>
      <label style={{ display: 'block', marginTop: 10 }}>
        <input type="checkbox" disabled checked={false} />{' '}
        商城自动取号（未开放）
      </label>
      <small>
        {data?.demoClosed
          ? '本地模拟取号已关闭，接码套餐暂停新订单。'
          : '按卡密国家查询公开报价，领取操作仅生成测试号码。'}
      </small>
      <p role="status">{failure || error}</p>
    </section>
  )
}

function Activation({ revision }: { revision: number }) {
  const path = '/api/admin/local-activation'
  const [version, refresh] = useState(0)
  const { data, error, loading } = useResource<{
    id?: number
    status: string
    price: number
    phone: string
    expires: string
    refund: number | null
    net: number | null
    suffix: string
  }>(path, revision + version)
  const [busy, setBusy] = useState(false)
  const [message, notify] = useState('')
  async function cancel() {
    if (
      !data?.id ||
      !confirm(
        '确认通过 5SIM 接口退回订单 ' +
          data.id +
          ' 的真实号码？已收短信的订单可能无法取消或退款。',
      )
    )
      return
    setBusy(true)
    try {
      const result = await api<{ status: string }>(path, {
        action: 'cancel',
        id: data.id,
      })
      notify(
        result.status === 'CANCELED'
          ? '上游已取消，退款以账户流水为准。'
          : '上游返回 ' + result.status + '，请核对状态。',
      )
      refresh((v) => v + 1)
    } catch (e) {
      notify(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <h2>5SIM · 真实采购与退款</h2>
      {data?.id ? (
        <>
          <p>
            卡密尾号 {data.suffix} · 墨西哥 OpenAI · 订单 {data.id}
          </p>
          <h3>
            {data.phone} · {data.status}
          </h3>
          <p>
            价格 {data.price}（渠道原币） · 到期{' '}
            {new Date(data.expires).toLocaleString()}
          </p>
        </>
      ) : (
        <p>{data?.status === 'EMPTY' ? '暂无真实取号记录' : data?.status}</p>
      )}
      {data?.id && data.status === 'CANCELED' && (
        <div>
          <strong>上游已取消 · 本地模拟订单不计销售收入</strong>
          {data.refund == null ? (
            <form
              className="channel-fields"
              onSubmit={async (e) => {
                e.preventDefault()
                const amount = new FormData(e.currentTarget).get('amount')
                if (
                  !confirm(
                    '确认已核对流水，登记实际到账 ' +
                      amount +
                      '？仅记录一次，不发起退款。',
                  )
                )
                  return
                setBusy(true)
                try {
                  await api(path, {
                    action: 'recordRefund',
                    amount,
                    id: data.id,
                  })
                  notify('已登记到账金额。')
                  refresh((v) => v + 1)
                } catch (err) {
                  notify(errorMessage(err))
                } finally {
                  setBusy(false)
                }
              }}
            >
              <label>
                实际退款（渠道原币）
                <Input
                  name="amount"
                  required
                  type="number"
                  min="0"
                  max={data.price}
                  step="0.0001"
                  placeholder="以渠道流水为准"
                />
              </label>
              <Button type="submit" disabled={busy || loading}>
                登记到账
              </Button>
            </form>
          ) : (
            <p>
              已登记退款 {data.refund} · 净成本 {data.net}（渠道原币）
            </p>
          )}
        </div>
      )}
      <Button
        disabled={
          busy ||
          loading ||
          !data?.id ||
          !['PENDING', 'RECEIVED'].includes(data.status)
        }
        onClick={cancel}
      >
        通过 5SIM 退号
      </Button>{' '}
      <Button
        variant="outline"
        disabled={busy || loading}
        onClick={() => refresh((v) => v + 1)}
      >
        刷新上游状态
      </Button>
      <p role="status">{error || message}</p>
    </section>
  )
}
