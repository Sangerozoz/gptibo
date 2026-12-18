import { useState } from 'react'
import type { ServerOrder } from '@/lib/use-store'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

export function CdkPayment({ order, redeem }: { order: ServerOrder; redeem?: (code: string) => void }) {
  if (redeem && order.mode === 'demo' && order.plan === 'codex-sms-once' && ['localhost','127.0.0.1'].includes(location.hostname)) {
    return <SmsCodeForm redeem={redeem} />
  }
  return <div className="grid gap-4">
    <div className="field-group">
      <label htmlFor="checkout-code">{order.planName} · 兑换码</label>
      <Input id="checkout-code" placeholder="请输入对应套餐的 CDK" disabled />
      <p>CDK 兑换暂未开放</p>
    </div>
    <Button className="primary-action" type="button" disabled>确认兑换</Button>
  </div>
}

export function SmsCodeForm({ redeem, singleTest, hint, disabled, label = '确认兑换' }: { redeem: (code: string) => void; singleTest?: boolean; hint?: string; disabled?: boolean; label?: string }) {
  const [code, setCode] = useState('')
  return <form className="grid gap-4" onSubmit={event => {
    event.preventDefault()
    if (!disabled && code.trim()) {
      redeem(code.trim())
      setCode('')
    }
  }}>
    <div className="field-group">
      <label htmlFor="checkout-code">单次接码卡密</label>
      <Input id="checkout-code" placeholder="请输入接码卡密" autoComplete="off" spellCheck={false} disabled={disabled} value={code} onChange={event => setCode(event.target.value)} required />
      <p>{hint ?? (singleTest?'验卡不扣费。未收到验证码且已确认退号，可用原卡继续取号。':'收到验证码后核销，整单超时未收码可再次使用原卡密。')}</p>
    </div>
    <Button className="primary-action" type="submit" disabled={disabled || !code.trim()}>{label}</Button>
  </form>
}
