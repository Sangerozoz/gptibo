import { ArrowUpRight, Clock } from 'lucide-react'
import type { CodexResetEvent, CodexResetRadar, ResetKind } from '../../shared/ai-news'

const zone = 'Asia/Shanghai'
const dayKeyFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })
const dateTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: zone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

function shanghaiMidnightUtc(ms: number) {
  const [y, m, d] = dayKeyFmt.format(ms).split('-').map(Number)
  return Date.UTC(y, m - 1, d) - 8 * HOUR_MS
}

function relativeDayLabel(targetMs: number, nowMs: number, english: boolean) {
  const diffDays = Math.round((shanghaiMidnightUtc(nowMs) - shanghaiMidnightUtc(targetMs)) / DAY_MS)
  if (english) {
    if (diffDays <= 0) return 'Announced today'
    if (diffDays === 1) return 'Announced yesterday'
    return `Announced ${diffDays}d ago`
  }
  if (diffDays <= 0) return '公告于 今天'
  if (diffDays === 1) return '公告于 昨天'
  if (diffDays === 2) return '公告于 前天'
  return `公告于 ${diffDays} 天前`
}

type DayCell = {
  key: string
  month: number
  isToday: boolean
  isFuture: boolean
  events: CodexResetEvent[]
  kind?: ResetKind
}

function buildCalendar(events: CodexResetEvent[], nowMs: number) {
  const byDay = new Map<string, CodexResetEvent[]>()
  for (const event of events) {
    const key = dayKeyFmt.format(event.announcedAt)
    const list = byDay.get(key)
    if (list) list.push(event)
    else byDay.set(key, [event])
  }

  const todayMidnight = shanghaiMidnightUtc(nowMs)
  const todayKey = dayKeyFmt.format(nowMs)
  const todayDow = (new Date(todayMidnight + 8 * HOUR_MS).getUTCDay() + 6) % 7 // Mon=0 .. Sun=6
  const endSunday = todayMidnight + (6 - todayDow) * DAY_MS
  const totalWeeks = 52
  const startMonday = endSunday - (totalWeeks * 7 - 1) * DAY_MS

  const weeks: DayCell[][] = []
  const monthLabels: { weekIndex: number; month: number }[] = []
  let lastMonth = -1
  let periodCount = 0

  for (let w = 0; w < totalWeeks; w++) {
    const col: DayCell[] = []
    for (let d = 0; d < 7; d++) {
      const cellMs = startMonday + (w * 7 + d) * DAY_MS
      const key = dayKeyFmt.format(cellMs)
      const month = Number(key.slice(5, 7))
      const dayEvents = byDay.get(key) ?? []
      if (cellMs <= todayMidnight) periodCount += dayEvents.length
      let kind: ResetKind | undefined
      if (dayEvents.length) {
        kind = dayEvents.some(e => e.type === 'regular') ? 'regular' : 'banked'
      }
      col.push({
        key,
        month,
        isToday: key === todayKey,
        isFuture: cellMs > todayMidnight,
        events: dayEvents,
        kind,
      })
    }
    const firstValid = col.find(c => !c.isFuture) ?? col[0]
    if (firstValid.month !== lastMonth) {
      if (monthLabels.length === 0 || w - monthLabels[monthLabels.length - 1].weekIndex >= 3) {
        monthLabels.push({ weekIndex: w, month: firstValid.month })
      }
      lastMonth = firstValid.month
    }
    weeks.push(col)
  }

  return { weeks, monthLabels, periodCount }
}

export function CodexResetRadarCard({
  radar,
  now,
  english,
}: {
  radar: CodexResetRadar
  now: number
  english: boolean
}) {
  const latest = radar.events[0]
  if (!latest) return null

  const elapsedMs = Math.max(0, now - latest.announcedAt)
  const elapsedDays = elapsedMs / DAY_MS
  const elapsedWholeDays = Math.floor(elapsedDays)
  const elapsedHours = Math.floor((elapsedMs % DAY_MS) / HOUR_MS)

  const avg = radar.avgIntervalDays > 0 ? radar.avgIntervalDays : 6
  const ratio = elapsedDays / avg
  const pct = Math.min(100, Math.round(ratio * 100))
  const remainingDays = avg - elapsedDays
  const overdue = remainingDays < 0

  const total = radar.events.length
  const regularCount = radar.events.filter(e => e.type === 'regular').length
  const bankedCount = total - regularCount
  const regularPct = total > 0 ? (regularCount / total) * 100 : 100

  const last30 = radar.events.filter(e => now - e.announcedAt <= 30 * DAY_MS).length
  const prev30 = radar.events.filter(e => {
    const age = now - e.announcedAt
    return age > 30 * DAY_MS && age <= 60 * DAY_MS
  }).length

  const { weeks, monthLabels, periodCount } = buildCalendar(radar.events, now)

  const ringRadius = 38
  const ringCircumference = 2 * Math.PI * ringRadius
  const ringOffset = ringCircumference * (1 - Math.min(1, ratio))

  const barFillPct = Math.min(100, (elapsedDays / (avg * 1.4)) * 100)
  const barAvgMarkerPct = (1 / 1.4) * 100

  const monthsEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const weekdays = english ? ['Mon', '', 'Wed', '', 'Fri', '', ''] : ['一', '', '三', '', '五', '', '']

  const kindLabel = (kind: ResetKind) =>
    kind === 'banked'
      ? (english ? 'Reset card' : '重置卡')
      : (english ? 'Global reset' : '全员重置')

  return (
    <section className="codex-radar" aria-label={english ? 'Codex Reset Tracker' : 'Codex 重置统计与预告'}>
      <div className="radar-hero">
        <div className="radar-hero-main">
          <div className="radar-heading-row">
            <span className="news-category">TIBO · @thsottiaux</span>
            <span className="radar-live-note">
              {english ? 'Tracks official Codex resets' : '实时追踪 Codex 额度重置'}
            </span>
          </div>
          <h2>{english ? 'Codex Reset Tracker' : 'Codex 额度重置统计'}</h2>
          <p className="radar-desc">
            {english
              ? 'OpenAI periodically resets Codex quota for paid users or grants a banked reset card. Stats and next-reset estimates are calculated from official announcements.'
              : 'OpenAI 会不定期为付费用户重置 Codex 额度或发放重置卡。这里追踪 Tibo 官方公告，统计历次重置次数并按平均间隔推算下次参考时间。'}
          </p>

          <figure className="radar-latest">
            <figcaption className="radar-latest-meta">
              <div className="radar-latest-left">
                <span className={`radar-badge radar-badge-${latest.type}`}>{kindLabel(latest.type)}</span>
                <span className="radar-relative">{relativeDayLabel(latest.announcedAt, now, english)}</span>
              </div>
              {latest.url && (
                <a href={latest.url} target="_blank" rel="noopener noreferrer">
                  {english ? 'Original post' : '查看原帖'} <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              )}
            </figcaption>
            {latest.text && <blockquote lang="en">{latest.text}</blockquote>}
          </figure>
        </div>

        <div className="radar-hero-side">
          <div className="radar-elapsed">
            <span className="radar-metric-label">{english ? 'Since last reset' : '距上次重置已过'}</span>
            <p className="radar-elapsed-value">
              <strong>{elapsedWholeDays}</strong>
              <span>{english ? 'd' : '天'}</span>
              <strong>{elapsedHours}</strong>
              <span>{english ? 'h' : '时'}</span>
            </p>
            <p className="radar-elapsed-time">
              <Clock size={13} aria-hidden="true" />
              <span>
                {english ? 'Last: ' : '上次重置 '}
                {dateTimeFmt.format(latest.announcedAt)}
              </span>
            </p>
          </div>

          <div className="radar-gauge" aria-label={english ? `${pct}% of average interval` : `占平均间隔 ${pct}%`}>
            <svg viewBox="0 0 92 92" width="88" height="88" aria-hidden="true">
              <circle className="radar-gauge-track" cx="46" cy="46" r={ringRadius} />
              <circle
                className="radar-gauge-fill"
                cx="46"
                cy="46"
                r={ringRadius}
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
              />
            </svg>
            <div className="radar-gauge-center">
              <strong>{pct}%</strong>
            </div>
            <span className="radar-gauge-caption">
              {english ? `of ${avg.toFixed(1)}d avg` : `占平均间隔 (${avg.toFixed(1)}天)`}
            </span>
          </div>
        </div>
      </div>

      <div className="radar-metrics">
        <article className="radar-card radar-card-forecast">
          <div className="radar-card-head">
            <span className="radar-metric-label">
              {radar.scheduledAt && radar.scheduledAt > now
                ? (english ? 'Scheduled next reset' : '官方已预告下次重置')
                : overdue
                  ? (english ? 'Past average interval by' : '已超出平均间隔')
                  : (english ? 'Estimated next reset in' : '按平均间隔，还差')}
            </span>
            <span className="radar-card-sub">
              {english ? `Avg every ${avg.toFixed(1)}d` : `平均每 ${avg.toFixed(1)} 天一次`}
            </span>
          </div>
          {radar.scheduledAt && radar.scheduledAt > now ? (
            <p className="radar-big-num radar-big-date">{dateTimeFmt.format(radar.scheduledAt)}</p>
          ) : (
            <p className="radar-big-num">
              <strong>{Math.abs(remainingDays).toFixed(1)}</strong>
              <span>{english ? 'days' : '天'}</span>
            </p>
          )}
          <div className="radar-track" aria-hidden="true">
            <div className={`radar-track-fill${overdue ? ' is-overdue' : ''}`} style={{ width: `${barFillPct}%` }} />
            <span className="radar-track-avg" style={{ left: `${barAvgMarkerPct}%` }}>
              <i>{english ? 'Avg' : '平均'}</i>
            </span>
          </div>
          <p className="radar-card-foot">
            {english
              ? `${elapsedDays.toFixed(1)} days since last reset`
              : `距上次重置已过 ${elapsedDays.toFixed(1)} 天`}
          </p>
        </article>

        <article className="radar-card">
          <div className="radar-card-head">
            <span className="radar-metric-label">{english ? 'Total resets' : '累计重置'}</span>
          </div>
          <p className="radar-big-num">
            <strong>{total}</strong>
            <span>{english ? 'times' : '次'}</span>
          </p>
          <div className="radar-split-bar" aria-hidden="true">
            <span className="radar-split-regular" style={{ width: `${regularPct}%` }} />
            {bankedCount > 0 && <span className="radar-split-banked" style={{ width: `${100 - regularPct}%` }} />}
          </div>
          <p className="radar-card-foot radar-legend">
            <span><i className="radar-dot radar-dot-regular" />{english ? `Global ${regularCount}` : `全员重置 ${regularCount}`}</span>
            <span><i className="radar-dot radar-dot-banked" />{english ? `Card ${bankedCount}` : `重置卡 ${bankedCount}`}</span>
          </p>
        </article>

        <article className="radar-card">
          <div className="radar-card-head">
            <span className="radar-metric-label">{english ? 'Last 30 days' : '近 30 天'}</span>
          </div>
          <p className="radar-big-num">
            <strong>{last30}</strong>
            <span>{english ? 'times' : '次'}</span>
          </p>
          <p className="radar-card-foot radar-card-foot-bottom">
            {english ? `Previous 30 days: ${prev30}` : `再往前 30 天是 ${prev30} 次`}
          </p>
        </article>
      </div>

      <div className="radar-card radar-calendar-card">
        <div className="radar-calendar-head">
          <div>
            <h3>{english ? 'Reset calendar' : '重置日历'}</h3>
            <p>{english ? 'Days with recorded Codex resets over the past year' : '有记录以来，近一年哪些天有重置'}</p>
          </div>
        </div>
        <div className="radar-calendar-scroll">
          <div className="radar-calendar-inner">
            <div className="radar-cal-months" style={{ gridTemplateColumns: `repeat(${weeks.length}, 1fr)` }}>
              {monthLabels.map(m => (
                <span key={`${m.weekIndex}-${m.month}`} style={{ gridColumnStart: m.weekIndex + 1 }}>
                  {english ? monthsEn[m.month - 1] : `${m.month}月`}
                </span>
              ))}
            </div>
            <div className="radar-cal-body">
              <div className="radar-cal-weekdays" aria-hidden="true">
                {weekdays.map((label, idx) => <span key={idx}>{label}</span>)}
              </div>
              <div className="radar-cal-grid" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}>
                {weeks.map((col, w) => (
                  <div key={w} className="radar-cal-col">
                    {col.map(cell => {
                      const tip = cell.events.length
                        ? `${cell.key} · ${cell.events.map(e => kindLabel(e.type)).join(' / ')}`
                        : cell.key
                      const cls = [
                        'radar-cal-cell',
                        cell.kind ? `is-${cell.kind}` : '',
                        cell.isToday ? 'is-today' : '',
                        cell.isFuture ? 'is-future' : '',
                      ].filter(Boolean).join(' ')
                      return <span key={cell.key} className={cls} title={tip} />
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div className="radar-calendar-foot">
          <span>{english ? `${periodCount} resets in this period` : `这段时间重置了 ${periodCount} 次`}</span>
          <span className="radar-legend">
            <span><i className="radar-dot radar-dot-regular" />{english ? 'Global reset' : '全员重置'}</span>
            <span><i className="radar-dot radar-dot-banked" />{english ? 'Reset card' : '重置卡'}</span>
          </span>
        </div>
      </div>
    </section>
  )
}
