import { SaxesParser } from 'saxes'
import { newsInterval, type NewsFeed, type NewsItem } from '../shared/ai-news.ts'
import { boundedResponseText } from './bounded-response.ts'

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

async function refresh(): Promise<NewsFeed> {
  const response = await fetch(source, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/rss+xml, application/xml' },
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 300, '400-599': 0 } },
  } as RequestInit)
  if (!response.ok) throw new Error('RSS unavailable')
  return { items: parseNews(await boundedResponseText(response)), checked: Date.now() }
}

let last: NewsFeed | undefined
export async function aiNews(request: Request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
  try {
    if (!last || Date.now() - last.checked >= newsInterval) last = await refresh()
    return Response.json(last)
  } catch {
    if (last) return Response.json({ ...last, stale: true })
    return Response.json({ error: '资讯暂时无法更新' }, { status: 503 })
  }
}
