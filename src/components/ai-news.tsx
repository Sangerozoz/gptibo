import { useEffect, useState } from 'react'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { newsInterval, newsRetentionMs, type NewsFeed } from '../../shared/ai-news'
import { CodexResetRadarCard } from './codex-reset-radar'
import './ai-news.css'

const zone = 'Asia/Shanghai'
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone })

export function AiNews({ english }: { english: boolean }) {
  const [feed, setFeed] = useState<NewsFeed>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [revision, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let started = 0
    let timer: number
    async function update() {
      started = Date.now()
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { if (!document.hidden) void update() }, newsInterval)
      setBusy(true)
      try {
        const next = await api<NewsFeed>('/api/ai-news', undefined, signal)
        if (signal.aborted) return
        setFeed(old => old && next.checked < old.checked ? old : next)
        setFailed(!!next.stale)
      } catch { if (!signal.aborted) setFailed(true) }
      finally { if (!signal.aborted) setBusy(false) }
    }
    const resume = () => {
      if (!document.hidden && Date.now() - started >= newsInterval) void update()
    }
    void update()
    document.addEventListener('visibilitychange', resume)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [revision])
  const date = new Intl.DateTimeFormat(english ? 'en-US' : 'zh-CN', { timeZone: zone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' })
  const now = feed?.checked ?? 0
  const cutoff = now - newsRetentionMs
  const recentItems = feed ? feed.items.filter(item => item.published >= cutoff) : []
  const groups = new Map<string, NewsFeed['items']>()
  for (const item of recentItems) {
    const key = day.format(item.published)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  }
  return <section className="orders-page page-width reveal-in ai-news">
    <div className="orders-heading">
      <div><span className="section-kicker">PRODCLUB · AI RADAR</span><h1>{english ? 'AI News' : 'AI 资讯'}</h1></div>
      <Button variant="outline" disabled={busy} onClick={() => retry(v => v + 1)}>
        <RefreshCw size={15} className={busy ? 'animate-spin' : ''} />{english ? 'Refresh' : '刷新'}
      </Button>
    </div>
    <p className="news-info" role="status">
      {feed && <>{english ? 'Last checked ' : '上次检查 '}{clock.format(feed.checked)} · </>}
      {english ? 'Last 7 days · Beijing time · Refreshes every 5 minutes' : '仅保留近 7 天 · 北京时间 · 每 5 分钟自动刷新'}
    </p>
    {failed && <p className="news-alert" role="alert">{feed
      ? english ? 'Update failed. Showing previous stories.' : '刷新失败，已保留上次的资讯。'
      : english ? 'News unavailable. Please try again.' : '暂时无法获取资讯，请点击刷新重试。'}</p>}
    {!feed && busy && <p role="status">{english ? 'Loading news…' : '正在获取最新资讯…'}</p>}
    {feed?.resetRadar && <CodexResetRadarCard radar={feed.resetRadar} now={now} english={english} />}
    {feed && groups.size === 0 && <p className="news-empty">{english ? 'No stories in the last 7 days.' : '近 7 天暂无新资讯。'}</p>}
    {[...groups].map(([key, items]) => <section key={key} className="news-day">
      <h2><time dateTime={key}>{date.format(items[0].published)}</time></h2>
      <ol>{items.map(item => <li key={item.link}>
        <time dateTime={new Date(item.published).toISOString()}>{clock.format(item.published)}</time>
        <article>
          {item.image && <img key={item.image} className={item.avatar ? 'news-avatar' : 'news-cover'} src={item.image} loading="lazy" alt="" onError={e => { e.currentTarget.hidden = true }} />}
          <span className="news-category">{item.category}</span>
          <h3>{item.title}</h3>
          {item.summary && <p>{item.summary}</p>}
          {item.original && <a href={item.original} target="_blank" rel="noopener noreferrer" aria-label={(english ? 'Original post: ' : '查看原帖：') + item.title}>
            {english ? 'Original post on X' : '查看 X 原帖'} <ArrowUpRight size={14} aria-hidden="true" />
          </a>}
        </article>
      </li>)}</ol>
    </section>)}
  </section>
}
