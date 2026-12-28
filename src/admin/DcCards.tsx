import { useEffect, useState, type FormEvent } from 'react'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Copy, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { AdminSelect } from './AdminSelect'

const endpoint = '/api/admin/dc-cards'
const statuses = { available: '未使用', locked: '使用中', used: '已使用' }
const tabs = { ...statuses, disabled: '已停用', banned: '已作废' }
const initial = { q: '', plan: '', status: 'available' }

type Plan = { id: string; product: 'gpt' | 'grok'; tier: string; label: string }
type Region = { country: string; currency: string; label: string }
type Card = {
  id: string
  prefix: string
  suffix: string
  plan: string
  paymentCountry?: string
  paymentCurrency?: string
  status: keyof typeof statuses
  state: string
  expiresAt: number | null
  createdAt: number
  orderId: string | null
  copyable: boolean
}
type Cards = {
  cards: Card[]
  total: number
  page: number
  pageSize: number
  plans: Plan[]
  regions?: Record<'gpt' | 'grok', Region[]>
}
type Modal =
  | { kind: 'generate' }
  | { kind: 'reveal'; card: Card }
  | { kind: 'state'; state: 'disabled' | 'enabled' | 'banned'; card: Card }
  | { kind: 'codes'; codes: string[]; title?: string }

const masked = (card: Card) => (card.prefix || 'DC') + '••••' + card.suffix
const date = (time: number) =>
  new Date(time).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export function DcCards({ revision, onOrder }: { revision: number; onOrder?: (id: string) => void }) {
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState(initial)
  const [page, setPage] = useState(1)
  const params = new URLSearchParams({ page: String(page) })
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value)
  const { data, error, loading } = useResource<Cards>(endpoint + '?' + params, revision + refresh)

  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const next = Math.min(...(data?.cards ?? []).map(c => c.expiresAt ?? Infinity).filter(t => t > now))
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => { setNow(Date.now()); setRefresh(v => v + 1) }, Math.min(2147483647, Math.max(1, next - Date.now())))
    return () => window.clearTimeout(timer)
  }, [data, now])

  const plans = data?.plans ?? []
  const planMap = Object.fromEntries(plans.map(p => [p.id, p.label]))
  const planOptions = plans.map(p => ({ value: p.id, label: p.label }))
  const [plan, setPlan] = useState('')
  const selectedPlan = plan || plans[0]?.id || ''
  const selectedPlanInfo = plans.find(p => p.id === selectedPlan)
  const productRegions = selectedPlanInfo ? (data?.regions?.[selectedPlanInfo.product] ?? []) : []
  const regionOptions = productRegions.map(r => ({ value: r.country, label: r.label }))
  const [paymentCountry, setPaymentCountry] = useState('')
  const selectedCountry = productRegions.some(r => r.country === paymentCountry)
    ? paymentCountry
    : (productRegions[0]?.country ?? '')

  const [busy, setBusy] = useState(false)
  const [modal, setModal] = useState<Modal>()
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (modal || (!notice && !failure)) return
    const timer = window.setTimeout(() => { setNotice(''); setFailure('') }, failure ? 6000 : 2200)
    return () => window.clearTimeout(timer)
  }, [modal, notice, failure])

  const expiredAt = (c: Card) => c.status !== 'used' && c.expiresAt !== null && c.expiresAt <= now
  const canReveal = (c: Card) => !expiredAt(c) && c.status === 'available' && c.state !== 'banned' && c.copyable
  const canDisable = (c: Card) => !expiredAt(c) && (c.status === 'available' || c.status === 'locked') && c.state === 'enabled'
  const canEnable = (c: Card) => !expiredAt(c) && (c.status === 'available' || c.status === 'locked') && c.state === 'disabled'
  const canBan = (c: Card) => (c.status === 'available' || c.status === 'locked') && c.state !== 'banned'
  const pending = busy || (loading && !data) || !!error

  function open(next?: Modal) {
    if (next?.kind === 'codes' && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setModal(next)
    setFailure('')
    setNotice('')
  }
  function reset() {
    setSearch('')
    setQuery(initial)
    setPage(1)
  }
  function filter(e: FormEvent) {
    e.preventDefault()
    const input = search.trim()
    const q = input.length > 6 ? input.slice(-6) : input
    setSearch(q)
    setQuery({ ...query, q })
    setPage(1)
  }
  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    setNotice('')
    try { await task() }
    catch (e) { setFailure(errorMessage(e)) }
    finally { setBusy(false) }
  }
  function generate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!selectedPlan) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const form = new FormData(e.currentTarget)
    void run(async () => {
      const { codes } = await api<{ codes: string[] }>(endpoint, {
        action: 'generate',
        plan: selectedPlan,
        ...(selectedCountry ? { paymentCountry: selectedCountry } : {}),
        totp: String(form.get('totp')).trim(),
        count: Number(form.get('count')),
        days: Number(form.get('days')),
        prefix: String(form.get('prefix')).trim().toUpperCase(),
      })
      open({ kind: 'codes', codes })
      reset()
      setRefresh(v => v + 1)
    })
  }
  function revealCard(e: FormEvent<HTMLFormElement>, card: Card) {
    e.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const form = new FormData(e.currentTarget)
    void run(async () => {
      const { code } = await api<{ code: string }>(endpoint, {
        action: 'reveal',
        id: card.id,
        totp: String(form.get('totp')).trim(),
      })
      open({ kind: 'codes', codes: [code], title: `直充卡密 · ${masked(card)}` })
    })
  }
  function setCardState(e: FormEvent<HTMLFormElement>, card: Card, nextState: 'disabled' | 'enabled' | 'banned') {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const label = nextState === 'disabled' ? '已停用' : nextState === 'enabled' ? '已重新启用' : '已永久作废'
    void run(async () => {
      await api(endpoint, {
        action: 'set-state',
        state: nextState,
        id: card.id,
        totp: String(form.get('totp')).trim(),
      })
      open()
      setNotice(masked(card) + ' ' + label)
      if (page > 1 && data?.cards.length === 1) setPage(v => v - 1)
      setRefresh(v => v + 1)
    })
  }
  async function copy(codes: string[], label: string) {
    const text = codes.join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setNotice((label ? label + ' ' : '') + '已复制')
      return
    } catch { /* fallback below */ }
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      area.style.pointerEvents = 'none'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      if (ok) { setNotice((label ? label + ' ' : '') + '已复制'); return }
    } catch { /* fallback to manual select */ }
    setFailure('浏览器禁止自动复制，请手动选取。')
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1
  const safePage = !loading && data && page > pages ? pages : page
  const feedback = <>
    {failure && <p className="admin-error" role="alert">{failure}</p>}
    {notice && <p role="status" className="admin-subtle">{notice}</p>}
  </>

  return <section className="admin-panel">
    <Tabs value={query.status} className="gap-0" onValueChange={value => {
      setQuery(current => ({ ...current, status: String(value) }))
      setPage(1)
    }}>
      <TabsList variant="line" aria-label="直充卡密使用状态" className="mx-4 mt-4">
        {Object.entries(tabs).map(([value, label]) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
      </TabsList>
      <TabsContent key={query.status} value={query.status} className="min-w-0">
        <form className="admin-filters" onSubmit={filter}>
          <div className="admin-search">
            <Search size={16} />
            <Input aria-label="查找直充卡密" placeholder="前缀或尾号" autoComplete="off" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <AdminSelect
            label="全部商品档位"
            options={[{ value: 'all', label: '全部商品档位' }, ...planOptions]}
            value={query.plan || 'all'}
            onChange={value => { setQuery({ ...query, plan: value === 'all' ? '' : value }); setPage(1) }}
          />
          <Button type="submit" variant="outline">查询</Button>
          <Button type="button" variant="ghost" onClick={() => { setSearch(''); setQuery({ ...initial, status: query.status }); setPage(1) }}>重置</Button>
          <Button type="button" disabled={busy || !plans.length} onClick={() => { setPlan(plans[0]?.id ?? ''); setPaymentCountry(''); open({ kind: 'generate' }) }}>生成卡密</Button>
        </form>
        {!modal && (failure || notice) && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-background rounded-xl border shadow-md px-4 py-3 pointer-events-none">{feedback}</div>}
        {error && <p role="alert" className="admin-error p-5">{error}</p>}
        <div className="admin-table-scroll overflow-auto" aria-busy={loading}>
          <table className="admin-table"><thead><tr>
            <th>卡密 / 订单号</th><th>商品与档位</th><th>使用状态</th><th>到期 / 生成时间</th><th>操作</th>
          </tr></thead><tbody>
            {data?.cards.map(card => {
              const expired = expiredAt(card)
              const revealable = canReveal(card)
              const disableable = canDisable(card)
              const enableable = canEnable(card)
              const bannable = canBan(card)
              const stateText = card.state === 'banned'
                ? '已作废'
                : expired
                  ? '已过期'
                  : card.state === 'disabled'
                    ? (card.status === 'locked' ? '已停用 · 使用中' : '已停用')
                    : (statuses[card.status] ?? card.status)
              return <tr key={card.id}>
                <td>
                  <div className="flex items-center gap-1">
                    <code>{masked(card)}</code>
                    {revealable && <Button size="icon" variant="ghost" aria-label={'查看并复制 ' + masked(card)} title="查看完整卡密" disabled={pending} onClick={() => open({ kind: 'reveal', card })}><Copy size={14} /></Button>}
                  </div>
                  {card.orderId && (onOrder
                    ? <button type="button" className="block mt-1 max-w-36 break-all whitespace-normal text-left text-xs text-primary hover:underline cursor-pointer" onClick={() => onOrder(card.orderId!)}>{card.orderId}</button>
                    : <small className="block mt-1 max-w-36 break-all whitespace-normal select-all text-muted-foreground">{card.orderId}</small>)}
                </td>
                <td>
                  {planMap[card.plan] ?? card.plan}
                  {card.paymentCountry && (
                    <span className="block mt-1 text-xs text-muted-foreground">
                      {card.paymentCountry}{card.paymentCurrency ? ` · ${card.paymentCurrency}` : ''}
                    </span>
                  )}
                </td>
                <td>{stateText}</td>
                <td>
                  {card.expiresAt ? date(card.expiresAt) : '长期有效'}
                  <span className="block mt-1 text-muted-foreground">{date(card.createdAt)}</span>
                </td>
                <td>
                  <div className="flex gap-2 items-center">
                    <Button variant="outline" disabled={pending || !revealable} onClick={() => open({ kind: 'reveal', card })}>查看卡密</Button>
                    {enableable
                      ? <Button variant="outline" disabled={pending} onClick={() => open({ kind: 'state', state: 'enabled', card })}>启用</Button>
                      : <Button variant="ghost" disabled={pending || !disableable} onClick={() => open({ kind: 'state', state: 'disabled', card })}>停用</Button>}
                    <Button variant="ghost" className="text-destructive disabled:text-muted-foreground" disabled={pending || !bannable} onClick={() => open({ kind: 'state', state: 'banned', card })}>作废</Button>
                  </div>
                </td>
              </tr>
            })}
            {!data?.cards.length && !error && <tr><td colSpan={5} className="text-center admin-subtle">{loading ? '加载中…' : '暂无匹配卡密'}</td></tr>}
          </tbody></table>
        </div>
        {data && <div className="admin-pagination">
          <span>共 {data.total} 条 · 第 {safePage} / {pages} 页</span>
          <div>
            <Button variant="outline" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>上一页</Button>
            <Button variant="outline" disabled={safePage >= pages} onClick={() => setPage(safePage + 1)}>下一页</Button>
          </div>
        </div>}
      </TabsContent>
    </Tabs>

    <Dialog open={!!modal} onOpenChange={value => { if (!value && !busy) open() }}>
      <DialogContent className="info-dialog">
        {modal?.kind === 'generate' && <>
          <DialogHeader>
            <DialogTitle>生成直充卡密</DialogTitle>
            <DialogDescription>每张卡密绑定固定商品与档位，用户兑换后提交自己的账号完成直充。有效期从生成时开始。</DialogDescription>
          </DialogHeader>
          <form className="sms-card-generation grid gap-4" onSubmit={generate}>
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <div className="grid min-w-0 gap-2 text-sm">
                <label htmlFor="dc-card-plan">商品与档位</label>
                <AdminSelect
                  id="dc-card-plan"
                  label="商品与档位"
                  options={planOptions}
                  value={selectedPlan}
                  onChange={next => {
                    const prevProduct = selectedPlanInfo?.product
                    const nextProduct = plans.find(p => p.id === next)?.product
                    setPlan(next)
                    if (prevProduct !== nextProduct) setPaymentCountry('')
                  }}
                  disabled={busy}
                />
              </div>
              <div className="grid min-w-0 gap-2 text-sm">
                <label htmlFor="dc-card-region">付款地区</label>
                <AdminSelect
                  id="dc-card-region"
                  label="付款地区"
                  options={regionOptions}
                  value={selectedCountry}
                  onChange={setPaymentCountry}
                  disabled={busy || !regionOptions.length}
                />
              </div>
              <label className="grid min-w-0 gap-2 text-sm">生成数量<Input name="count" type="number" inputMode="numeric" min={1} max={100} defaultValue={10} required /></label>
              <label className="grid min-w-0 gap-2 text-sm">有效期（天）<Input name="days" type="number" inputMode="numeric" min={1} max={3650} defaultValue={30} required /></label>
            </div>
            <label className="grid min-w-0 gap-2 text-sm">卡密前缀<Input name="prefix" placeholder="默认随机（可选 4 位字母或数字）" maxLength={4} pattern="[A-Za-z0-9]{4}" title="请填写 4 位字母或数字" autoComplete="off" /></label>
            <p className="admin-subtle">一次最多 100 张。前缀留空随机生成，也可填写 4 位英文字母或数字。</p>
            <label className="grid gap-2 text-sm">身份验证器动态码
              <Input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="请输入 6 位动态码" required />
            </label>
            {feedback}
            <Button type="submit" disabled={busy || !selectedPlan}>{busy ? '生成中…' : '确认生成'}</Button>
          </form>
        </>}

        {modal?.kind === 'reveal' && <>
          <DialogHeader>
            <DialogTitle>查看直充卡密</DialogTitle>
            <DialogDescription>{masked(modal.card)} · {planMap[modal.card.plan] ?? modal.card.plan}。查看完整明文需验证身份验证器动态码。</DialogDescription>
          </DialogHeader>
          <form className="sms-card-generation grid gap-4" onSubmit={e => revealCard(e, modal.card)}>
            <label className="grid gap-2 text-sm">身份验证器动态码
              <Input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="请输入 6 位动态码" required autoFocus />
            </label>
            {feedback}
            <div className="flex justify-end gap-3">
              <Button type="button" variant="outline" disabled={busy} onClick={() => open()}>取消</Button>
              <Button type="submit" disabled={busy}>{busy ? '验证中…' : '确认查看'}</Button>
            </div>
          </form>
        </>}

        {modal?.kind === 'codes' && <>
          <DialogHeader>
            <DialogTitle>{modal.title ?? `直充卡密 · ${modal.codes.length} 张`}</DialogTitle>
            <DialogDescription>每行一张，关闭后仍可在卡密列表中通过二次验证查看。</DialogDescription>
          </DialogHeader>
          <textarea className="w-full min-h-24 max-h-[min(240px,38dvh)] resize-none overflow-y-auto rounded-xl border bg-muted/30 p-3 font-mono text-xs leading-relaxed" aria-label="完整卡密" readOnly rows={Math.min(8, Math.max(2, modal.codes.length + 1))} value={modal.codes.join('\n')} onFocus={e => e.currentTarget.select()} />
          {feedback}
          <Button disabled={busy} onClick={() => void run(() => copy(modal.codes, ''))}>{modal.codes.length > 1 ? '复制全部' : '复制卡密'}</Button>
        </>}

        {modal?.kind === 'state' && <>
          <DialogHeader>
            <DialogTitle>
              {modal.state === 'disabled' ? '临时停用卡密？' : modal.state === 'enabled' ? '重新启用卡密？' : '永久作废卡密？'}
            </DialogTitle>
            <DialogDescription>
              {modal.state === 'disabled' && <>
                {masked(modal.card)}（{planMap[modal.card.plan] ?? modal.card.plan}）将被暂时停用，停用期间前端无法兑换或提交直充，随时可重新启用恢复。
              </>}
              {modal.state === 'enabled' && <>
                {masked(modal.card)}（{planMap[modal.card.plan] ?? modal.card.plan}）将恢复为可用状态，前端立刻可以继续兑换或提交直充。
              </>}
              {modal.state === 'banned' && <>
                {masked(modal.card)}（{planMap[modal.card.plan] ?? modal.card.plan}）将被<strong>永久作废</strong>，卡密明文将被销毁且无法恢复。
                {modal.card.status === 'locked' && '该卡密正在使用中，作废后将禁止继续提交直充，并关闭尚未提交的关联订单。'}
              </>}
            </DialogDescription>
          </DialogHeader>
          <form className="sms-card-generation grid gap-4" onSubmit={e => setCardState(e, modal.card, modal.state)}>
            <label className="grid gap-2 text-sm">身份验证器动态码
              <Input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="请输入 6 位动态码" required autoFocus />
            </label>
            {feedback}
            <div className="flex justify-end gap-3">
              <Button type="button" variant="outline" disabled={busy} onClick={() => open()}>取消</Button>
              <Button type="submit" variant={modal.state === 'banned' ? 'destructive' : 'default'} disabled={pending}>
                {busy ? '处理中…' : modal.state === 'disabled' ? '确认停用' : modal.state === 'enabled' ? '确认启用' : '确认永久作废'}
              </Button>
            </div>
          </form>
        </>}
      </DialogContent>
    </Dialog>
  </section>
}
