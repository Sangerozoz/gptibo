import { SaxesParser } from 'saxes'
import { newsInterval, newsRetentionMs, type CodexResetEvent, type CodexResetRadar, type NewsFeed, type NewsItem, type ResetKind } from '../shared/ai-news.ts'
import { boundedResponseText } from './bounded-response.ts'

const agent = 'OpenSunNews/1.0 (+https://shop.opensun.store/news)'
const source = 'https://prodclub.ai/radar/feed.xml'
const radarSource = 'https://prodclub.ai/radar'

function summary(html: string) {
  return html.replace(/<p>\s*<(strong|a)\b[^>]*>[\s\S]*?<\/\1>\s*<\/p>/gi, '')
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 800)
}

export function filterRecentNews(items: NewsItem[], now = Date.now()): NewsItem[] {
  const cutoff = now - newsRetentionMs
  return items.filter(item => item.published >= cutoff)
}

export function parseNews(xml: string): NewsItem[] {
  const parser = new SaxesParser()
  const items = new Map<string, NewsItem>()
  const stack: string[] = []
  let fields: Record<string, string> = {}
  let text = ''
  parser.on('doctype', () => { throw new Error('Unexpected DTD') })
  parser.on('opentag', tag => {
    stack.push(tag.name)
    if (stack.length > 16) throw new Error('Excessive nesting')
    if (tag.name === 'item') fields = {}
    text = ''
  })
  parser.on('text', value => { text += value })
  parser.on('cdata', value => { text += value })
  parser.on('closetag', () => {
    const name = stack.pop()!
    if (stack.length === 3 && stack[2] === 'item' && ['title','pubDate','link','category','description'].includes(name)) {
      fields[name] ||= text.trim()
    }
    if (name !== 'item' || stack.length !== 2 || !fields.title) return
    const published = Date.parse(fields.pubDate)
    if (!Number.isFinite(published) || !URL.canParse(fields.link)) return
    const url = new URL(fields.link)
    if (url.origin !== 'https://prodclub.ai' || url.username || url.password || !url.pathname.startsWith('/radar/')) return
    if ((items.get(url.href)?.published ?? -Infinity) >= published) return
    items.set(url.href, { title: fields.title, published, link: url.href, category: fields.category || 'AI', summary: summary(fields.description || '') })
  })
  parser.write(xml).close()
  if (!items.size) throw new Error('Empty feed')
  return [...items.values()].sort((a,b) => b.published - a.published).slice(0, 100)
}

function decodeJsString(raw: string) {
  try { return JSON.parse('"' + raw + '"') as string }
  catch { return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') }
}

function safeStatusUrl(raw: string): string | undefined {
  if (!URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.origin !== 'https://x.com' || url.username || url.password) return undefined
  if (!/^\/\w+\/status\/\d+$/.test(url.pathname)) return undefined
  return url.origin + url.pathname
}

export function parseResetRadar(html: string): CodexResetRadar | undefined {
  const start = html.indexOf('resets:$R[')
  if (start === -1) return undefined
  const end = html.indexOf('queryKey:', start)
  const chunk = end === -1 ? html.slice(start, start + 120_000) : html.slice(start, end)
  const events = new Map<string, CodexResetEvent>()
  const pattern = /announced_at:"([^"]+)",id:"([^"]+)",observed:(?:!0|!1|true|false),text:"((?:\\.|[^"])*)",type:"([^"]+)",url:"([^"]+)"/g
  for (const match of chunk.matchAll(pattern)) {
    const announcedAt = Date.parse(match[1])
    if (!Number.isFinite(announcedAt)) continue
    const id = match[2]
    const text = decodeJsString(match[3]).replace(/https:\/\/t\.co\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 280)
    const type: ResetKind = match[4] === 'banked' ? 'banked' : 'regular'
    const url = safeStatusUrl(decodeJsString(match[5]))
    if (!events.has(id)) events.set(id, { id, announcedAt, type, text, url })
  }
  if (!events.size) return undefined
  const sorted = [...events.values()].sort((a, b) => b.announcedAt - a.announcedAt)
  const statAvg = Number(chunk.match(/avg_interval_days:([0-9.]+)/)?.[1])
  const computedAvg = sorted.length > 1
    ? (sorted[0].announcedAt - sorted[sorted.length - 1].announcedAt) / (sorted.length - 1) / 86_400_000
    : 0
  const avgIntervalDays = Number.isFinite(statAvg) && statAvg > 0
    ? Math.round(statAvg * 10) / 10
    : Math.round(computedAvg * 10) / 10
  const scheduledRaw = chunk.match(/scheduled_reset:[^}]*?(?:scheduled_at|at|time):"([^"]+)"/)?.[1]
  const scheduledAt = scheduledRaw ? Date.parse(scheduledRaw) : NaN
  return {
    avgIntervalDays,
    scheduledAt: Number.isFinite(scheduledAt) ? scheduledAt : undefined,
    events: sorted,
  }
}

const imagePath = /^(?:media\/\d{4}-\d{2}\/|avatars\/)[\w-]{1,120}\.webp$/

export function attachSources(items: NewsItem[], html: string) {
  const entries = new Map<string, string>()
  for (const match of html.matchAll(/<li\s+id="(rnw_[\w-]+)"[^>]*>([\s\S]*?)<\/li>/g)) {
    entries.set('#' + match[1], match[2])
  }
  return items.map(item => {
    const entry = entries.get(new URL(item.link).hash) || ''
    const original = entry.match(/<a\s+href="(https:\/\/x\.com\/\w+\/status\/\d+)"[^>]*>\s*<span>查看 X 原帖<\/span>/)?.[1]
    const pictures = Array.from(entry.matchAll(/<img\b[^>]*\bsrc="https:\/\/media\.prodclub\.ai\/radar\/([^"]+)"/g), m => m[1]).filter(p => imagePath.test(p))
    const cover = pictures.find(p => p.startsWith('media/'))
    const picture = cover || pictures.find(p => p.startsWith('avatars/'))
    return { ...item, original, image: picture ? '/api/ai-news?image=' + encodeURIComponent(picture) : undefined, avatar: !cover }
  })
}

async function picture(path: string) {
  if (!imagePath.test(path)) return new Response(null, { status: 404 })
  try {
    const r = await fetch('https://media.prodclub.ai/radar/' + path, {
      headers: { 'User-Agent': agent }, redirect: 'manual', signal: AbortSignal.timeout(10000),
      cf: { cacheEverything: true, cacheTtl: 86400 },
    } as RequestInit)
    if (!r.ok || r.headers.get('content-type')?.split(';')[0] !== 'image/webp') throw new Error('Image unavailable')
    return new Response(r.body, { headers: { 'Content-Type': 'image/webp' } })
  } catch { return new Response(null, { status: 502 }) }
}

async function fetchHtml(target: string) {
  const r = await fetch(target, {
    headers: { 'User-Agent': agent },
    redirect: 'manual', signal: AbortSignal.timeout(8000),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 300, '400-599': 0 } },
  } as RequestInit)
  return r.ok ? boundedResponseText(r, 2_000_000) : ''
}

function decodeHtml(raw: string) {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseNewsFromHtml(html: string): NewsItem[] {
  const items = new Map<string, NewsItem>()
  for (const match of html.matchAll(/<li\s+id="(rnw_[\w-]+)"[^>]*>([\s\S]*?)<\/li>/g)) {
    const id = match[1]
    const body = match[2]
    const timeRaw = body.match(/<time\b[^>]*\bdateTime="([^"]+)"/i)?.[1]
    const published = timeRaw ? Date.parse(timeRaw) : NaN
    const titleRaw = body.match(/<h2\b[^>]*class="[^"]*radar-entry-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i)?.[1]
    const title = titleRaw ? decodeHtml(titleRaw) : ''
    if (!Number.isFinite(published) || !title) continue
    const summaryRaw = body.match(/<p\b[^>]*class="[^"]*radar-entry-copy[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1]
    const categoryRaw = body.match(/<aside\b[\s\S]*?<img\b[^>]*><span>([^<]+)<\/span>/i)?.[1]
    const link = 'https://prodclub.ai/radar/news#' + id
    if ((items.get(link)?.published ?? -Infinity) >= published) continue
    items.set(link, {
      title,
      published,
      link,
      category: categoryRaw ? decodeHtml(categoryRaw) : 'AI',
      summary: summaryRaw ? decodeHtml(summaryRaw).slice(0, 800) : '',
    })
  }
  return [...items.values()].sort((a, b) => b.published - a.published).slice(0, 100)
}

async function refresh(previousRadar?: CodexResetRadar): Promise<NewsFeed> {
  const pagePromise = fetchHtml('https://prodclub.ai/radar/news').catch(() => '')
  const radarPromise = fetchHtml(radarSource).catch(() => '')
  const response = await fetch(source, {
    redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': agent, Accept: 'application/rss+xml, application/xml' },
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 300, '400-599': 0 } },
  } as RequestInit).catch(() => null)
  const [pageHtml, radarHtml] = await Promise.all([pagePromise, radarPromise])
  let parsed: NewsItem[] = []
  if (response?.ok) {
    try { parsed = parseNews(await boundedResponseText(response)) }
    catch { parsed = [] }
  }
  if (!parsed.length && pageHtml) {
    parsed = parseNewsFromHtml(pageHtml)
  }
  const resetRadar = parseResetRadar(radarHtml) ?? previousRadar
  if (!parsed.length && !resetRadar) throw new Error('RSS unavailable')
  const now = Date.now()
  const items = filterRecentNews(attachSources(parsed, pageHtml), now)
  return { items, checked: now, resetRadar }
}

let last: NewsFeed | undefined
export async function aiNews(request: Request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
  const image = new URL(request.url).searchParams.get('image')
  if (image !== null) return picture(image)
  const now = Date.now()
  try {
    if (!last || now - last.checked >= newsInterval) last = await refresh(last?.resetRadar)
    return Response.json({ ...last, items: filterRecentNews(last.items, now) })
  } catch {
    if (last) return Response.json({ ...last, items: filterRecentNews(last.items, now), stale: true })
    return Response.json({ error: '资讯暂时无法更新' }, { status: 503 })
  }
}
