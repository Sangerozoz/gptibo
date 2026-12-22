import test from 'node:test'
import assert from 'node:assert/strict'
import { aiNews, parseNews } from '../worker/ai-news.ts'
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
  t.mock.method(globalThis,'fetch',async (target: string) => {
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
