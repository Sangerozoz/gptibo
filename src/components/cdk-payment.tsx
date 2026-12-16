import type { ServerOrder } from '@/lib/use-store'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

export function CdkPayment({ order }: { order: ServerOrder }) {
  return <div className="grid gap-4">
    <div className="field-group">
      <label htmlFor="checkout-code">{order.planName} · 兑换码</label>
      <Input id="checkout-code" placeholder="请输入对应套餐的 CDK" disabled />
      <p>CDK 兑换暂未开放</p>
    </div>
    <Button className="primary-action" type="button" disabled>确认兑换</Button>
  </div>
}
