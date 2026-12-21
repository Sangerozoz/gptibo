export function readSnapshot(raw, now = Date.now()) {
  if (raw.length > 131072) return null
  let data
  try { data = JSON.parse(raw) } catch { return null }
  const email = data?.user?.email
  const plan = data?.account?.planType
  const expires = data?.expires
  const address = typeof email === 'string' && email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null
  const tier = typeof plan === 'string' && /^[a-z][a-z0-9 _-]{0,31}$/i.test(plan) ? plan : null
  const time = typeof expires === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(expires) ? Date.parse(expires) : NaN
  if (!address && !tier && !Number.isFinite(time)) return null
  return {
    email: address ?? '未提供',
    plan: tier ?? '未提供',
    expiry: Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN', {timeZoneName:'short'}) + (time <= now ? '（已过期）' : '（未到期）') : '未提供或格式无效',
  }
}
