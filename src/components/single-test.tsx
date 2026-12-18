import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import type { ServerOrder } from '@/lib/use-store'
import { Button } from '@/components/ui/button'

type Info = { phase: string; id?: number; phone?: string; received?: boolean }
type Action = 'buy' | 'cancel' | 'replace'

export function SingleTest({ order, onUpdated }: {
  order: ServerOrder
  onUpdated?: () => void
}) {
  const [info, setInfo] = useState<Info>()
  const [message, notify] = useState('')
  const [busy, setBusy] = useState<Action>()
  const lock = useRef(false)
  const replacing = useRef(false)
  const refresh = useRef(onUpdated)
  useEffect(() => { refresh.current = onUpdated }, [onUpdated])
  const path = '/api/orders/' + order.id + '/demo-actions'
  const phase = info?.phase ?? order.trialPhase
  const ready = phase === 'ready'
  const closed = phase === 'cancelled' || order.trialPhase === 'cancelled'
  const ended = phase === 'ended' || order.trialPhase === 'ended'
  const received = info?.received

  useEffect(() => {
    if (closed && replacing.current) window.location.assign('/product/codex-sms')
  }, [closed])

  useEffect(() => {
    if (ready || closed || ended || received || busy) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        const value = await api<Info>(path, {
          action: 'trial-check', version: order.version,
        }, controller.signal)
        if (controller.signal.aborted || lock.current) return
        setInfo(value)
        if (value.phase === 'cancelled' || value.phase === 'ended' || value.received) {
          notify('')
          refresh.current?.()
          return
        }
        if (value.phase === 'unknown') {
          notify('暂时无法确认取号结果，请联系支持。')
          return
        }
        notify(value.phase === 'active' && replacing.current ? '未能更换号码，请稍后再试。' : '')
        if (value.phase === 'active') replacing.current = false
      } catch {
        if (controller.signal.aborted || lock.current) return
        notify('连接中断，正在重试…')
      }
      timer = setTimeout(check, 5000)
    }
    timer = setTimeout(check, info?.phone ? 5000 : 0)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [order.version, path, ready, closed, ended, received, busy, info?.phone])

  async function run(action: Action) {
    if (lock.current) return
    lock.current = true
    replacing.current = action === 'replace'
    setBusy(action)
    notify('')
    try {
      const buy = action === 'buy'
      const result = await api<Info>(path, {
        action: buy ? 'trial-buy' : 'trial-cancel',
        version: order.version,
        confirmed: buy ? 0.5 : info?.id,
      })
      setInfo(result)
      if (!buy && result.phase === 'active' && !result.received)
        notify('暂未取消成功，请稍后重试。')
    } catch {
      notify(action === 'buy' ? '暂时无法获取号码，请稍后查看订单。' : '暂未确认取消结果，正在更新订单。')
    } finally {
      lock.current = false
      setBusy(undefined)
      onUpdated?.()
    }
  }

  return <div className="sms-checkout">
    <div className="result-body" aria-live="polite">
      {closed && !replacing.current ? <>
        <h3>订单已取消</h3>
        <p>未收到验证码，可用原卡密再次取号。</p>
        <a href="/product/codex-sms">返回兑换页</a>
      </> : ended ? <h3>订单已结束</h3>
        : busy || closed || (!ready && !info?.phone) ? <>
          <h3>{busy === 'replace' || closed ? '正在更换号码' : busy === 'cancel' ? '正在取消订单' : '正在获取号码'}</h3>
          {phase !== 'unknown' && <progress className="w-full h-2" aria-label="处理中" />}
        </> : ready ? <>
          <h3>卡密已验证</h3>
          <Button className="primary-action" onClick={() => run('buy')}>获取真实号码</Button>
        </> : <>
          <h3>{info?.phone}</h3>
          <p>{received ? '已收到验证码' : '等待验证码…'}</p>
          {!received && <div className="flex flex-wrap justify-center gap-3">
            <Button variant="outline" onClick={() => run('replace')}>更换号码</Button>
            <Button variant="outline" onClick={() => run('cancel')}>取消订单</Button>
          </div>}
          {!received && <p>更换号码会退掉当前号码，需用原卡密重新兑换。</p>}
        </>}
      {message && <p role="alert">{message}</p>}
    </div>
  </div>
}
