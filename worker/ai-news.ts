import { SaxesParser } from 'saxes'
import { newsInterval, type NewsFeed, type NewsItem } from '../shared/ai-news.ts'
import { boundedResponseText } from './bounded-response.ts'

const agent = 'OpenSunNews/1.0 (+https://shop.opensun.store/news)'
const source = 'https://prodclub.ai/radar/feed.xml'

function summary(html: string) {
  return html.replace(/<p>\s*<(strong|a)\b[^>]*>[\s\S]*?<\/\1>\s*<\/p>/gi, '')
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 800)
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

async function sourcePage() {
  const r = await fetch('https://prodclub.ai/radar/news', {
    headers: { 'User-Agent': agent },
    redirect: 'manual', signal: AbortSignal.timeout(8000),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 300, '400-599': 0 } },
  } as RequestInit)
  return r.ok ? boundedResponseText(r, 2_000_000) : ''
}

async function refresh(): Promise<NewsFeed> {
  const page = sourcePage().catch(() => '')
  const response = await fetch(source, {
    redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': agent, Accept: 'application/rss+xml, application/xml' },
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 300, '400-599': 0 } },
  } as RequestInit)
  if (!response.ok) throw new Error('RSS unavailable')
  return { items: attachSources(parseNews(await boundedResponseText(response)), await page), checked: Date.now() }
}

let last: NewsFeed | undefined
export async function aiNews(request: Request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
  const image = new URL(request.url).searchParams.get('image')
  if (image !== null) return picture(image)
  try {
    if (!last || Date.now() - last.checked >= newsInterval) last = await refresh()
    return Response.json(last)
  } catch {
    if (last) return Response.json({ ...last, stale: true })
    return Response.json({ error: '资讯暂时无法更新' }, { status: 503 })
  }
}
