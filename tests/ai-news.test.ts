import test from 'node:test'
import assert from 'node:assert/strict'
import { aiNews, parseNews, attachSources } from '../worker/ai-news.ts'
import { readStorefrontPage, storefrontHref } from '../src/lib/storefront-routing.ts'

const wrap = (items: string) => '<rss><channel>' + items + '</channel></rss>'
const story = (link: string, hour: number) => `<item><title>AI &amp; Tools</title><link>${link}</link>
  <pubDate>Tue, 22 Dec 2026 0${hour}:00:00 +0000</pubDate><category>OpenAI</category><category>AI</category>
  <description><![CDATA[<p><strong>Source</strong></p><p>Update</p><p><a href="#">More</a></p>]]></description></item>`
const url = 'https://prodclub.ai/radar/news#one'
test('orders and deduplicates safe stories, strips markup and source footer', () => {
  const items = parseNews(wrap(story(url, 1) + story(url + '2', 2) + story(url, 3) + story('https://prodclub.ai.evil.invalid/radar/',4)))
  assert.deepEqual(items.map(i => i.link), [url,url+'2'])
  assert.equal(items[0].summary,'Update')
  assert.equal(items[0].category,'OpenAI')
  assert.equal(items[0].title,'AI & Tools')
  assert.throws(() => parseNews('<!DOCTYPE rss>' + wrap(story(url, 1))))
  assert.throws(() => parseNews(wrap('')))
})
test('news route supports direct and scoped storefronts', () => {
  for (const path of ['', '/s/example']) {
    const current = { pathname: path + '/news', search: '?lang=en', hash: '' }
    assert.equal(readStorefrontPage(current),'news')
    assert.equal(storefrontHref('news',current),current.pathname + current.search)
  }
})
test('read-only fixed feed refreshes at five minutes and retains previous stories on failure', async t => {
  let now = Date.now(), calls = 0
  t.mock.method(Date,'now',() => now)
  t.mock.method(globalThis,'fetch',async (target: string, options: RequestInit) => {
    assert.equal(options.redirect, 'manual')
    if (target === 'https://prodclub.ai/radar/news') return new Response('')
    assert.equal(target,'https://prodclub.ai/radar/feed.xml')
    calls++
    return calls === 2 ? new Response('',{status:503}) : new Response(wrap(story(url,1)))
  })
  const endpoint = 'https://example.org/api/ai-news'
  const read = async () => (await aiNews(new Request(endpoint))).json()
  assert.equal((await aiNews(new Request(endpoint,{method:'POST'}))).status,405)
  assert.equal((await read()).items.length,1)
  now += 299999
  await read()
  assert.equal(calls,1)
  now++
  const stale = await read()
  assert.equal(calls,2)
  assert.equal(stale.stale,true)
  assert.equal(stale.items.length,1)
  assert.equal((await read()).checked,now)
})

test('matches original posts by RSS ID and prefers article media over profile images', async () => {
  const stories = parseNews(wrap(story('https://prodclub.ai/radar/news#rnw_test',1)))
  const html = '<li id="rnw_test"><img src="https://media.prodclub.ai/radar/avatars/person.webp"><img src="https://media.prodclub.ai/radar/media/2026-12/pic.webp"><a href="https://x.com/user/status/123"><span>查看 X 原帖</span></a></li>'
  const [item] = attachSources(stories,html)
  assert.equal(item.original,'https://x.com/user/status/123')
  assert.equal(item.image,'/api/ai-news?image=media%2F2026-12%2Fpic.webp')
  assert.equal(item.avatar,false)
  assert.equal(attachSources(stories,'')[0].original,undefined)
  assert.equal(attachSources(stories,html.replace('x.com','evil.invalid'))[0].original,undefined)
  assert.equal((await aiNews(new Request('https://example.org/api/ai-news?image=../other'))).status,404)
})
