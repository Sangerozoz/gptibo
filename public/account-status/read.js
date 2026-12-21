export function lookupSubscription(raw, now = Date.now(), english = false) {
  if (raw !== '8390321') return { demo: false, snapshot: readSnapshot(raw, now, english) }
  const sample = {
    user: { email: '8390321@gmail.com' },
    account: { planType: 'ChatGPT Plus' },
    expires: new Date(now + 30 * 86400000).toISOString(),
  }
  return { demo: true, snapshot: readSnapshot(JSON.stringify(sample), now, english) }
}

export function readSnapshot(raw, now = Date.now(), english = false) {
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
  const missing = english ? 'Not provided' : '未提供'
  const suffix = english ? (time <= now ? ' (expired)' : ' (not yet expired)') : (time <= now ? '（已过期）' : '（未到期）')
  return {
    email: address ?? missing,
    plan: tier ?? missing,
    expiry: Number.isFinite(time) ? new Date(time).toLocaleString(english ? 'en-US' : 'zh-CN', {timeZoneName:'short'}) + suffix : (english ? 'Missing or invalid' : '未提供或格式无效'),
  }
}
