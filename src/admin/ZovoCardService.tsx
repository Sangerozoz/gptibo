import { useState } from 'react'
import { Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, errorMessage } from '@/lib/api'

type ZovoMode = 'sandbox' | 'production'
type Result = {
  connected?: boolean
  configured?: boolean
  balance?: number
  saved?: boolean
  ok?: boolean
  env?: ZovoMode
  activeEnv?: ZovoMode
  sandboxConfigured?: boolean
  productionConfigured?: boolean
  sandboxCardId?: string
  productionCardId?: string
}
type PlanItem = { name: string; code: string; price: number; stock: number }

const BASE_URL: Record<ZovoMode, string> = {
  sandbox: 'https://sandbox.zovocard.com/openapi/v1',
  production: 'https://zovocard.com/openapi/v1',
}

export function ZovoCardService({
  configured,
  envMode,
}: {
  configured?: boolean | null
  envMode?: ZovoMode
}) {
  const [activeEnv, setActiveEnv] = useState<ZovoMode>(envMode ?? 'sandbox')
  const [editEnv, setEditEnv] = useState<ZovoMode>(envMode ?? 'sandbox')
  const [sandboxReady, setSandboxReady] = useState<boolean | undefined>(envMode === 'sandbox' ? Boolean(configured) : undefined)
  const [prodReady, setProdReady] = useState<boolean | undefined>(envMode === 'production' ? Boolean(configured) : undefined)
  const [cardIds, setCardIds] = useState<Record<ZovoMode, string>>({ sandbox: '', production: '' })

  const [key, setKey] = useState('')
  const [editing, edit] = useState(false)
  const [busy, setBusy] = useState('')
  const [verified, verify] = useState(false)
  const [current, setCurrent] = useState<Result>()
  const [products, setProducts] = useState<PlanItem[]>()
  const [failure, setFailure] = useState('')
  const [note, notify] = useState('')

  const effectiveActive = current?.activeEnv ?? activeEnv
  const envLabel = (m: ZovoMode) => (m === 'production' ? '生产' : '沙盒')
  const activeReady =
    effectiveActive === 'production'
      ? (prodReady ?? (envMode === 'production' ? configured : undefined))
      : (sandboxReady ?? (envMode === 'sandbox' ? configured : undefined))
  const editEnvReady = editEnv === 'production' ? Boolean(prodReady) : Boolean(sandboxReady)

  const status =
    busy === 'current' ? '检测中'
      : failure ? '连接异常'
        : current?.connected && current.env === effectiveActive ? '已连接'
          : activeReady === undefined ? '读取中'
            : activeReady === null ? '配置异常'
              : activeReady ? '已配置，待检测' : '未配置'

  function syncMeta(res: Result) {
    if (res.activeEnv) setActiveEnv(res.activeEnv)
    if (typeof res.sandboxConfigured === 'boolean') setSandboxReady(res.sandboxConfigured)
    if (typeof res.productionConfigured === 'boolean') setProdReady(res.productionConfigured)
    if (typeof res.sandboxCardId === 'string' || typeof res.productionCardId === 'string') {
      setCardIds(prev => ({
        sandbox: res.sandboxCardId ?? prev.sandbox,
        production: res.productionCardId ?? prev.production,
      }))
    }
  }

  function resetKeyForm() {
    setKey('')
    verify(false)
    notify('')
  }

  async function openConfig() {
    const next = !editing
    edit(next)
    resetKeyForm()
    if (!next) return
    setEditEnv(effectiveActive)
    try {
      const info = await api<Result>(`/api/admin/zovocard/status?env=${effectiveActive}`)
      syncMeta(info)
      setCurrent(info)
      setFailure('')
    } catch { /* user can still edit */ }
  }

  async function run(action: 'current' | 'check' | 'save' | 'products' | 'switch-env' | 'save-card', targetEnv?: ZovoMode) {
    if (busy) return
    const mode = targetEnv ?? (action === 'current' || action === 'products' ? effectiveActive : editEnv)
    setBusy(action)
    notify('')
    if (action === 'check' || action === 'save') verify(false)
    try {
      if (action === 'products') {
        const res = await api<Result & { products: PlanItem[] }>('/api/admin/zovocard/status', { action: 'products', env: mode })
        syncMeta(res)
        setProducts(res.products)
        notify(`已获取${envLabel(mode)}环境 ${res.products.length} 个直充套餐。`)
        return
      }
      if (action === 'switch-env') {
        const res = await api<Result>('/api/admin/zovocard/status', { action: 'switch-env', env: mode })
        syncMeta(res)
        setCurrent(undefined)
        setProducts(undefined)
        setFailure('')
        notify(`已切换当前生效环境为：${envLabel(mode)}（${BASE_URL[mode]}）。`)
        return
      }
      if (action === 'save-card') {
        const res = await api<Result>('/api/admin/zovocard/status', { action: 'save-card', env: mode, cardId: cardIds[mode].trim() })
        syncMeta(res)
        notify(`已保存${envLabel(mode)}付款卡片 ID。`)
        return
      }
      const result = await api<Result>(
        action === 'current' ? `/api/admin/zovocard/status?env=${mode}` : '/api/admin/zovocard/status',
        action === 'current' ? undefined : { action, env: mode, key: key.trim() },
      )
      syncMeta(result)
      if (action === 'check') {
        verify(Boolean(result.connected))
        notify(`${envLabel(mode)}新密钥连接成功，账户余额 ${result.balance ?? 0}。尚未保存。`)
      } else {
        setCurrent(result)
        setFailure('')
        if (result.saved) {
          resetKeyForm()
          notify(`${envLabel(mode)} API 密钥已验证并加密保存。`)
        }
      }
    } catch (e) {
      if (action === 'current') setFailure(errorMessage(e))
      else notify(errorMessage(e))
    } finally {
      setBusy('')
    }
  }

  return (
    <div style={{ flexWrap: 'wrap' }}>
      <div className="integration-service-icon"><Zap size={19} /></div>
      <div className="integration-service-copy">
        <h3>直充渠道 · ZovoCard（当前：{envLabel(effectiveActive)}）</h3>
        <p>
          {failure ||
            (current?.connected && current.env === effectiveActive
              ? `账户余额 ${current.balance ?? 0} · ${BASE_URL[effectiveActive]}`
              : `${BASE_URL[effectiveActive]} · 只读检测余额与套餐，不会下单或扣费`)}
        </p>
      </div>
      <span role="status" className={'connection-state ' + (failure ? 'is-error' : current?.connected && current.env === effectiveActive ? 'is-ready' : 'is-pending')}>
        {status}
      </span>
      <Button variant="outline" disabled={!!busy || activeReady === false} onClick={() => void run('current')}>
        测试当前连接
      </Button>
      <Button variant="outline" disabled={!!busy || activeReady === false} onClick={() => void run('products')}>
        {busy === 'products' ? '获取中…' : '查看套餐'}
      </Button>
      <Button variant="outline" disabled={!!busy} onClick={() => void openConfig()}>
        {editing ? '收起配置' : '配置与切换环境'}
      </Button>

      {editing && (
        <div style={{ flexBasis: '100%', marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)', display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {(['sandbox', 'production'] as const).map(m => {
              const isSelected = editEnv === m
              const isActive = effectiveActive === m
              const isReady = m === 'production' ? prodReady : sandboxReady
              return (
                <Button
                  key={m}
                  type="button"
                  variant={isSelected ? 'default' : 'outline'}
                  size="sm"
                  disabled={!!busy}
                  onClick={() => { setEditEnv(m); resetKeyForm() }}
                >
                  {envLabel(m)}环境
                  {isActive ? ' · 当前生效' : isReady ? ' · 已配密钥' : ' · 未配置'}
                </Button>
              )
            })}
            {editEnv !== effectiveActive && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!!busy || !editEnvReady}
                onClick={() => void run('switch-env', editEnv)}
              >
                {busy === 'switch-env' ? '切换中…' : `切换为${envLabel(editEnv)}环境`}
              </Button>
            )}
          </div>

          <p className="admin-subtle" style={{ margin: 0 }}>
            接口地址：<code>{BASE_URL[editEnv]}</code>
            {editEnv !== effectiveActive && !editEnvReady ? '（请先保存该环境的 API 密钥，再切换生效）' : ''}
          </p>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Input
              aria-label={`ZovoCard ${envLabel(editEnv)} API 密钥`}
              type="password"
              autoComplete="new-password"
              maxLength={4096}
              style={{ flex: '1 1 220px' }}
              placeholder={`输入 ZovoCard ${envLabel(editEnv)} API 密钥`}
              value={key}
              disabled={!!busy}
              onChange={e => { setKey(e.target.value); verify(false); notify('') }}
            />
            <Button variant="outline" disabled={!!busy || !key.trim()} onClick={() => void run('check', editEnv)}>
              {busy === 'check' ? '测试中…' : '测试新密钥'}
            </Button>
            <Button disabled={!!busy || !verified} onClick={() => void run('save', editEnv)}>
              {busy === 'save' ? '保存中…' : editEnvReady ? `更换${envLabel(editEnv)}密钥` : `保存${envLabel(editEnv)}密钥`}
            </Button>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <Input
              aria-label={`ZovoCard ${envLabel(editEnv)} 付款卡片 ID`}
              maxLength={64}
              style={{ flex: '1 1 220px' }}
              placeholder={`${envLabel(editEnv)}付款卡片 ID（数字或 vm_card_id，留空沿用环境变量）`}
              value={cardIds[editEnv]}
              disabled={!!busy}
              onChange={e => setCardIds(prev => ({ ...prev, [editEnv]: e.target.value }))}
            />
            <Button variant="outline" disabled={!!busy} onClick={() => void run('save-card', editEnv)}>
              {busy === 'save-card' ? '保存中…' : `保存${envLabel(editEnv)}卡片 ID`}
            </Button>
          </div>
        </div>
      )}

      {note && <p role="status" style={{ flexBasis: '100%' }}>{note}</p>}
      {products && products.length > 0 && (
        <div style={{ flexBasis: '100%', marginTop: 8 }} className="admin-table-scroll overflow-auto">
          <table className="admin-table">
            <thead>
              <tr><th>套餐</th><th>代码</th><th>渠道参考价</th><th>状态</th></tr>
            </thead>
            <tbody>
              {products.map(item => (
                <tr key={item.name + item.code}>
                  <td>{item.name}</td>
                  <td><code>{item.code}</code></td>
                  <td>{item.price}</td>
                  <td>{item.stock > 0 ? '可售' : '停售'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
