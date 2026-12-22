export function lookupSubscription(raw, now = Date.now(), english = false) {
  if (raw !== '8390321') return { demo: false, snapshot: readSnapshot(raw, now, english) }
  const sample = {
    user: { email: '8390321@gmail.com', name: 'Demo', createdAt: '2023-02-08' },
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
  const name = typeof data?.user?.name === 'string' ? data.user.name.trim() : ''
  const username = name && name.length <= 128 ? name : null
  const created = registration(data?.user?.createdAt ?? data?.user?.created_at, now, english)
  if (!address && !tier && !Number.isFinite(time) && !username && !created) return null
  const missing = english ? 'Not provided' : '未提供'
  return {
    username: username ?? missing,
    created: created?.date ?? missing,
    age: created?.age ?? '',
    email: address ?? missing,
    plan: tier ?? missing,
    status: !Number.isFinite(time) ? 'unknown' : time <= now ? 'expired' : 'active',
    expiry: Number.isFinite(time) ? new Date(time).toLocaleString(english ? 'en-US' : 'zh-CN', {timeZoneName:'short'}) : (english ? 'Missing or invalid' : '未提供或格式无效'),
  }
}

// Only accept explicit user creation dates. Workspace and session dates may differ.
function registration(value, now, english) {
  let timestamp
  const raw = String(typeof value === 'string' || typeof value === 'number' ? value : '')
  if (/^\d{10}(?:\d{3})?$/.test(raw)) {
    timestamp = Number(raw) * (raw.length === 10 ? 1000 : 1)
  } else {
    if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(raw)) return null
    const day = new Date(raw.slice(0, 10))
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== raw.slice(0, 10)) return null
    timestamp = Date.parse(raw)
  }
  if (!Number.isFinite(timestamp) || timestamp > now) return null
  const start = new Date(timestamp)
  const end = new Date(now)
  const days = Math.floor(now / 86400000) - Math.floor(timestamp / 86400000)
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth()
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate()
  if (end.getUTCDate() < Math.min(start.getUTCDate(), lastDay)) months--
  const units = months > 0
    ? [[Math.floor(months / 12), 'year', '年'], [months % 12, 'month', '个月']]
    : [[days, 'day', '天']]
  const duration = units.filter(([n]) => n).map(([n, en, zh]) =>
    english ? n + ' ' + en + (n === 1 ? '' : 's') : n + ' ' + zh).join(' ')
  const age = days === 0 ? (english ? 'Today' : '今天') : duration + (english ? ' ago' : '前')
  return { date: start.toISOString().slice(0, 10).replaceAll('-', '/'), age }
}
