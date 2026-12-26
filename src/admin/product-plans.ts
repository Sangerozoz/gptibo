const PLAN_ORDER: readonly string[] = [
  'zc-gpt-plus', 'zc-gpt-pro5x', 'zc-gpt-pro20x', 'zc-gpt-pro50x', 'zc-gpt-go',
  'zc-gpt-credit250', 'zc-gpt-credit500', 'zc-gpt-credit1000', 'zc-gpt-credit2500', 'zc-gpt-credit5000', 'zc-gpt-credit25000',
  'zc-grok-plus', 'zc-grok-premium', 'zc-grok-super', 'zc-grok-ultra',
]

export function selectProductPlans<TPlan extends { id?: string; product_id: string }>(
  productId: string,
  allPlans: readonly TPlan[],
): TPlan[] {
  const matched = allPlans.filter(plan => plan.product_id === productId)
  const hasDirect = matched.some(plan => typeof plan.id === 'string' && plan.id.startsWith('zc-'))
  const visible = hasDirect ? matched.filter(plan => typeof plan.id === 'string' && plan.id.startsWith('zc-')) : matched
  return [...visible].sort((a, b) => {
    const ia = typeof a.id === 'string' ? PLAN_ORDER.indexOf(a.id) : -1
    const ib = typeof b.id === 'string' ? PLAN_ORDER.indexOf(b.id) : -1
    if (ia === -1 && ib === -1) return 0
    if (ia === -1) return 1
    if (ib === -1) return -1
    return ia - ib
  })
}

export function parsePlanPrice(value: string): number | null {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) && cents >= 1 && cents <= 10000000 ? cents : null
}

export function planUpdateNote(original: { price_cents: number; enabled: number | boolean; display_label?: string }, next: { priceCents: number; enabled: boolean; displayLabel: string }): string {
  const changes: string[] = []
  if (original.price_cents !== next.priceCents) changes.push('调整售价')
  if (Boolean(original.enabled) !== next.enabled) changes.push(next.enabled ? '套餐上架' : '套餐下架')
  if ((original.display_label ?? '') !== next.displayLabel) changes.push(next.displayLabel ? '修改标签' : '清除标签')
  return changes.join('，')
}
