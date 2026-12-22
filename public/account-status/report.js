// Pure presentation helpers for the subscription lookup form. No DOM, no network.

const STRINGS = {
  zh: {
    plans: { free: '免费版', plus: 'Plus', pro: 'Pro', go: 'Go', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' },
    planUnknown: '未知套餐',
    sources: { web: '网页订阅', ios: 'iOS 内购', android: '安卓内购', none: '从未订阅' },
    verdicts: { open: '可以开通', subscribed: '已有订阅', blocked: '暂时开不了', unknown: '这次没查到', expired: 'Session 已失效' },
    notes: {
      open: '免费账号，挑一个套餐付款后贴这个号的 Session 就能开。',
      subscribed: '当前套餐是 {plan}，已有生效订阅，到期后再开通。',
      blockedWorkspace: '团队、企业工作区的账号开不了个人订阅，请换一个个人账号。',
      blockedOther: '这个账号当前不能开通，请换一个免费账号再查。',
      unknown: 'ChatGPT 没有返回可识别的订阅信息，请稍后重试。',
    },
    labels: { plan: '当前套餐', source: '订阅渠道', region: '账单地区', until: '到期', renew: '续费', name: '用户名', created: '账号创建时间', way: '开通方式', previous: '之前的订阅' },
    renewOn: '会自动续费', renewOff: '已关闭自动续费',
    periodMonthly: '月付', periodYearly: '年付', periodJoin: ' · ',
    wayOpen: '直接开通 Plus、Pro',
    expired: '已过期 {age}',
    ago: '{age}前',
    today: '今天',
    underMonth: '不到 1 个月',
    years: '{n} 年', months: '{n} 个月', days: '{n} 天', hours: '{n} 小时', minutes: '{n} 分钟',
    checked: '北京时间 {time} 查',
    footnote: '只读查询，不改动账号，不保存 Session。查完回 ChatGPT 刷新 Session 页，这份就失效了。',
    demoNote: '演示结果（测试码）。',
    notProvided: '未提供',
  },
  en: {
    plans: { free: 'Free', plus: 'Plus', pro: 'Pro', go: 'Go', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' },
    planUnknown: 'Unknown plan',
    sources: { web: 'Web subscription', ios: 'iOS in-app', android: 'Android in-app', none: 'Never subscribed' },
    verdicts: { open: 'Can open', subscribed: 'Subscribed', blocked: 'Unavailable', unknown: 'No result', expired: 'Session expired' },
    notes: {
      open: 'Free account — pick a plan and submit this Session after payment.',
      subscribed: 'Current plan is {plan}. Wait until it expires before opening a new subscription.',
      blockedWorkspace: 'Team and enterprise workspaces cannot open a personal subscription. Use a personal account.',
      blockedOther: 'This account cannot be opened right now. Try a free account.',
      unknown: 'ChatGPT did not return recognisable subscription details. Try again later.',
    },
    labels: { plan: 'Current plan', source: 'Purchase channel', region: 'Billing region', until: 'Expires', renew: 'Renewal', name: 'Username', created: 'Account created', way: 'How to open', previous: 'Previous subscription' },
    renewOn: 'Renews automatically', renewOff: 'Auto-renew off',
    periodMonthly: 'Monthly', periodYearly: 'Yearly', periodJoin: ' · ',
    wayOpen: 'Open Plus / Pro directly',
    expired: 'Expired {age} ago',
    ago: '{age} ago',
    today: 'Today',
    underMonth: 'Less than a month',
    years: '{n} year', months: '{n} month', days: '{n} day', hours: '{n} hour', minutes: '{n} min',
    checked: 'Checked at {time} (Beijing)',
    footnote: 'Read-only lookup. We do not change your account or store the Session. Refresh the Session page in ChatGPT afterwards to invalidate it.',
    demoNote: 'Demo result (test code).',
    notProvided: 'Not provided',
  },
}

/** Pulls the accessToken out of a pasted chatgpt.com/api/auth/session JSON body. */
export function extractAccessToken(raw) {
  if (typeof raw !== 'string' || raw.length > 131072) return null
  let data
  try { data = JSON.parse(raw) } catch { return null }
  const token = data?.accessToken
  if (typeof token !== 'string' || token.length < 40 || token.length > 16384) return null
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ? token : null
}

function formatDate(value, english) {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return ''
  return new Intl.DateTimeFormat(english ? 'en-US' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai',
  }).format(new Date(time))
}

function formatClock(time, english) {
  return new Intl.DateTimeFormat(english ? 'en-US' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai',
  }).format(new Date(time))
}

function duration(ms, t) {
  const minutes = Math.max(1, Math.floor(ms / 60000))
  if (minutes < 60) return t.minutes.replace('{n}', String(minutes))
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return t.hours.replace('{n}', String(hours))
  const days = Math.floor(hours / 24)
  if (days < 60) return t.days.replace('{n}', String(days))
  const months = Math.max(1, Math.floor(days / 30))
  return t.months.replace('{n}', String(months))
}

function elapsedHint(value, now, t) {
  const time = Date.parse(value)
  if (!Number.isFinite(time) || time >= now) return ''
  return t.expired.replace('{age}', duration(now - time, t))
}

function accountAge(value, now, t) {
  const time = Date.parse(value)
  if (!Number.isFinite(time) || time > now) return ''
  const start = new Date(time)
  const end = new Date(now)
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth()
  if (end.getUTCDate() < start.getUTCDate()) months--
  if (months <= 0) {
    const days = Math.floor((now - time) / 86400000)
    return days === 0 ? t.today : t.ago.replace('{age}', t.days.replace('{n}', String(days)))
  }
  const years = Math.floor(months / 12)
  const rest = months % 12
  const parts = []
  if (years) parts.push(t.years.replace('{n}', String(years)))
  if (rest) parts.push(t.months.replace('{n}', String(rest)))
  if (!parts.length) return t.underMonth
  return t.ago.replace('{age}', parts.join(' '))
}

function regionLabel(region, currency, english) {
  let name = ''
  if (region) {
    if (region === 'TW') name = english ? 'Taiwan, China' : '中国台湾'
    else if (region === 'HK') name = english ? 'Hong Kong, China' : '中国香港'
    else if (region === 'MO') name = english ? 'Macao, China' : '中国澳门'
    else {
      try { name = new Intl.DisplayNames([english ? 'en' : 'zh-CN'], { type: 'region' }).of(region) || '' } catch { name = '' }
    }
  }
  if (name && currency) return `${name} ${currency}`
  return name || currency || ''
}

function sourceLabel(source, t) {
  return source && Object.prototype.hasOwnProperty.call(t.sources, source) ? t.sources[source] : ''
}

function renewLabel(willRenew, period, t) {
  if (typeof willRenew !== 'boolean') return ''
  let label = willRenew ? t.renewOn : t.renewOff
  if (willRenew) {
    const part = period === 'yearly' ? t.periodYearly : period === 'monthly' ? t.periodMonthly : ''
    if (part) label += t.periodJoin + part
  }
  return label
}

/** Turns the Worker /api/account-status payload into ready-to-render text. */
export function buildReport(result, now = Date.now(), english = false) {
  const t = english ? STRINGS.en : STRINGS.zh
  if (!result || result.ok !== true || !result.plan) return null
  const code = result.plan.code
  const planLabel = code === 'free'
    ? t.plans.free
    : (t.plans[code] || (typeof result.plan.raw === 'string' && result.plan.raw) || t.planUnknown)

  const answer = typeof result.answer === 'string' && STRINGS.zh.verdicts[result.answer] ? result.answer : 'unknown'
  let verdictNote = t.notes.unknown
  if (answer === 'open') verdictNote = t.notes.open
  else if (answer === 'subscribed') verdictNote = t.notes.subscribed.replace('{plan}', planLabel)
  else if (answer === 'blocked') verdictNote = result.plan.kind === 'workspace' ? t.notes.blockedWorkspace : t.notes.blockedOther

  const rows = []
  const push = (label, value, hint) => { if (value) rows.push({ label, value, hint: hint || '' }) }
  push(t.labels.plan, planLabel)

  const paid = result.plan.kind === 'paid'
  if (paid) {
    const billing = result.billing || {}
    push(t.labels.source, sourceLabel(result.source, t))
    push(t.labels.region, regionLabel(billing.region, billing.currency, english))
    push(t.labels.until, formatDate(billing.until, english), elapsedHint(billing.until, now, t))
    push(t.labels.renew, renewLabel(billing.willRenew, billing.period, t))
  }
  push(t.labels.name, typeof result.account?.name === 'string' ? result.account.name : '')
  push(t.labels.created, formatDate(result.account?.createdAt, english), accountAge(result.account?.createdAt, now, t))

  let previous = null
  if (!paid && result.previous) {
    const prev = result.previous
    const list = []
    const add = (label, value, hint) => { if (value) list.push({ label, value, hint: hint || '' }) }
    add(t.labels.source, sourceLabel(prev.source, t))
    add(t.labels.region, regionLabel(prev.region, prev.currency, english))
    add(t.labels.until, formatDate(prev.until, english), elapsedHint(prev.until, now, t))
    if (list.length) previous = list
  }

  const way = answer === 'open' && result.way === 'open' ? { label: t.labels.way, value: t.wayOpen, hint: '' } : null

  return {
    answer,
    verdict: t.verdicts[answer],
    verdictNote,
    email: typeof result.account?.email === 'string' ? result.account.email : '',
    rows,
    previousTitle: t.labels.previous,
    previous,
    way,
    checked: t.checked.replace('{time}', formatClock(now, english)),
    footnote: t.footnote,
  }
}

/** Minimal local report for the 8390321 demo code (no network call). */
export function buildDemoReport(snapshot, now = Date.now(), english = false) {
  const t = english ? STRINGS.en : STRINGS.zh
  const label = typeof snapshot?.plan === 'string' && snapshot.plan ? snapshot.plan : t.plans.free
  const rows = [{ label: t.labels.plan, value: label, hint: '' }]
  if (snapshot?.username && snapshot.username !== t.notProvided) rows.push({ label: t.labels.name, value: snapshot.username, hint: '' })
  if (snapshot?.created && snapshot.created !== t.notProvided) rows.push({ label: t.labels.created, value: snapshot.created, hint: snapshot.age || '' })
  return {
    answer: 'subscribed',
    verdict: t.verdicts.subscribed,
    verdictNote: english ? `Demo account plan: ${label}.` : `演示账号当前套餐：${label}。`,
    email: typeof snapshot?.email === 'string' ? snapshot.email : '',
    rows,
    previousTitle: t.labels.previous,
    previous: null,
    way: null,
    checked: t.checked.replace('{time}', formatClock(now, english)),
    footnote: t.demoNote,
  }
}

export function verdictOnly(answer, english = false) {
  const t = english ? STRINGS.en : STRINGS.zh
  return t.verdicts[answer] || t.verdicts.unknown
}
