import { countryLabel } from '@/lib/sms-country'
import { useState } from 'react'
import type { ServerOrder } from '@/lib/use-store'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

export function CdkPayment({ order, redeem }: { order: ServerOrder; redeem?: (code: string) => void }) {
  const [code, setCode] = useState('')
  if (redeem && order.mode === 'demo' && order.plan === 'codex-sms-once' && ['localhost','127.0.0.1'].includes(location.hostname)) {
    const match = /^(?:SMS|[A-Z0-9]{4})-(GB|MX)-/.exec(code.trim().toUpperCase())
    const country = match?.[1] === 'GB' || match?.[1] === 'MX' ? match[1] : undefined
    return <form className="grid gap-4" onSubmit={event => {
      event.preventDefault()
      if (code.trim()) redeem(code.trim())
    }}>
      <div className="field-group">
        <label htmlFor="checkout-code">单次接码卡密 <span aria-live="polite">{country ? ' · ' + countryLabel(country) : ' · 自动匹配国家'}</span></label>
        <Input id="checkout-code" placeholder="请输入接码卡密" autoComplete="off" spellCheck={false} value={code} onChange={event => setCode(event.target.value)} required />
        <p>收到验证码后核销，整单超时未收码可再次使用原卡密。</p>
      </div>
      <Button className="primary-action" type="submit" disabled={!code.trim()}>确认兑换</Button>
    </form>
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
