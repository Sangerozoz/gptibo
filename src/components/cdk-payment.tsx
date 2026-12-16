import { useState } from 'react'
import type { ServerOrder } from '@/lib/use-store'
import { Input } from '@/components/ui/input'
import { AsyncButton } from './payment-feedback'

export function CdkPayment({ order, busy, onRedeem }: { order: ServerOrder; busy?: boolean; onRedeem: (code: string) => void }) {
  const [code, setCode] = useState('')
  return <form className="field-group" onSubmit={event => {
    event.preventDefault()
    if (!busy && code.trim()) onRedeem(code.trim())
  }}>
    <label htmlFor="checkout-code">{order.planName} · 兑换码</label>
    <Input id="checkout-code" placeholder="请输入对应套餐的 CDK" autoComplete="off" spellCheck={false}
      maxLength={80} value={code} disabled={busy} onChange={event => setCode(event.target.value)} />
    {order.smsCountry && <small>兑换后请在 5 分钟内领取首号。</small>}
    <AsyncButton type="submit" className="primary-action" loading={!!busy} pendingLabel="正在兑换" disabled={!code.trim()}>确认兑换</AsyncButton>
  </form>
}
