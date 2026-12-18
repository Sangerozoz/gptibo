import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '@/lib/api'
import type { ServerOrder } from '@/lib/use-store'
import { Button } from '@/components/ui/button'
import { SmsQuote } from './sms-quote'

type Info = {
  phase: string
  id?: number
  phone?: string
  price?: number
  status?: string
  expires?: string
}

export function SingleTest({
  order,
  onUpdated,
}: {
  order: ServerOrder
  onUpdated?: () => void
}) {
  const [info, setInfo] = useState<Info>()
  const [message, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const path = '/api/orders/' + order.id + '/demo-actions'
  const ready =
    order.trialPhase === 'ready' && order.status === 'session' && !info?.id
  const closed = order.trialPhase === 'cancelled' || info?.phase === 'cancelled'
  const ended = order.trialPhase === 'ended' || info?.phase === 'ended'
  useEffect(() => {
    if (ready || closed || ended || info || lock.current) return
    const controller = new AbortController()
    api<Info>(
      path,
      { action: 'trial-check', version: order.version },
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setInfo(value)
      })
      .catch((e) => {
        if (!controller.signal.aborted) notify(errorMessage(e))
      })
    return () => controller.abort()
  }, [order.version, path, ready, closed, ended, info])
  async function run(action: string) {
    if (lock.current) return
    if (
      action === 'trial-buy' &&
      !confirm(
        '确认通过 5SIM 购买 1 个墨西哥 OpenAI 号码？最高扣 0.5 渠道原币，取消不保证退款。',
      )
    )
      return
    if (
      action === 'trial-cancel' &&
      !confirm(
        '确认向 5SIM 提交订单 ' +
          info?.id +
          ' 的退号申请？上游确认后才会取消本地订单。',
      )
    )
      return
    lock.current = true
    setBusy(true)
    notify('')
    try {
      const result = await api<Info>(path, {
        action,
        version: order.version,
        confirmed: action === 'trial-buy' ? 0.5 : info?.id,
      })
      setInfo(result)
      if (action === 'trial-cancel' && result.phase === 'active')
        notify('上游尚未确认取消，请刷新状态。')
    } catch (e) {
      notify(errorMessage(e))
    } finally {
      lock.current = false
      setBusy(false)
      onUpdated?.()
    }
  }
  return (
    <div className="sms-checkout">
      <div className="result-body">
        {closed ? (
          <>
            <h3>订单已取消</h3>
            <p>5SIM 已确认退号。未收到验证码可回到商品页，用原卡继续取号。退款以渠道流水为准。</p>
          </>
        ) : ended ? (
          <>
            <h3>上游订单已结束</h3>
            <p>未确认退号退款，请核对渠道流水。</p>
          </>
        ) : ready ? (
          <>
            <h3>墨西哥 · 卡密已验证</h3>
            <SmsQuote id={order.id} version={order.version} />
            <p>本次取号最高扣 0.5 渠道原币。请确认后再获取号码。</p>
            <Button
              className="primary-action"
              disabled={busy}
              onClick={() => run('trial-buy')}
            >
              {busy ? '正在提交…' : '获取真实号码'}
            </Button>
          </>
        ) : (
          <>
            <h3>{info?.phone || '核对上游订单'}</h3>
            {info?.id ? (
              <>
                <p>
                  5SIM · {info.id} · {info.status}
                  <br />
                  价格 {info.price}（渠道原币） · 到期{' '}
                  {new Date(info.expires!).toLocaleTimeString()}
                </p>
                <Button
                  className="primary-action"
                  disabled={busy}
                  onClick={() => run('trial-cancel')}
                >
                  取消订单
                </Button>
              </>
            ) : (
              <p>订单待核对，请勿重复取号。</p>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run('trial-check')}
            >
              刷新上游状态
            </Button>
          </>
        )}
        {message && <p role="alert">{message}</p>}
      </div>
    </div>
  )
}
