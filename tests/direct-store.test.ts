import test from 'node:test'
import assert from 'node:assert/strict'
import { customerFixture } from './customer-fixture.ts'

test('direct catalog exposes owner brand, categories and existing products without changing partner catalogs', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const direct = await (await s.request('/api/catalog')).json()
  assert.deepEqual(direct.site, { nameZh: '硅基生物', nameEn: 'MEGHAN', logoUrl: null })
  assert.deepEqual(direct.categories.map((category: { id: string }) => category.id), ['ai', 'learning', 'mail', 'tool'])
  assert.equal(direct.products.find((product: { id: string }) => product.id === 'chatgpt').listed, true)
  assert.equal(direct.products.find((product: { id: string }) => product.id === 'codex-sms').categoryId, 'tool')
  const partner = await s.agent('Partner')
  const partnerCatalog = await (await s.request('/api/catalog?partner=' + partner.id.slice(0, 6))).json()
  assert.equal(partnerCatalog.site, undefined)
  assert.equal(partnerCatalog.categories, undefined)
})

test('owner site settings require authentication, same origin and current version', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const endpoint = '/api/admin/direct-store/site'
  assert.equal((await s.request(endpoint)).status, 401)
  const original = await (await s.request(endpoint, undefined, s.admin)).json()
  assert.equal(original.version, 0)
  const changed = { nameZh: '新店名', nameEn: '', logoMediaId: null, version: original.version }
  assert.equal((await s.request(endpoint, changed, s.admin, 'https://elsewhere.test')).status, 403)
  assert.equal((await s.request(endpoint, changed, s.admin)).status, 200)
  assert.deepEqual((await (await s.request('/api/catalog')).json()).site, { nameZh: '新店名', nameEn: '', logoUrl: null })
  assert.equal((await s.request(endpoint, changed, s.admin)).status, 409)
  assert.equal(s.db.prepare("SELECT count(*) n FROM admin_audit WHERE action='direct-site-update'").get()!.n, 1)
})

test('owner can create, reorder and deactivate categories without removing their products', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const list = '/api/admin/direct-store/categories'
  const createdResponse = await s.request(list, { nameZh: '新分类', nameEn: 'New category' }, s.admin)
  assert.equal(createdResponse.status, 201)
  const created = (await createdResponse.json()).category
  assert.match(created.id, /^[a-z0-9-]+$/)
  const productEndpoint = '/api/admin/direct-store/products/chatgpt'
  const product = (await (await s.request(productEndpoint, undefined, s.admin)).json()).product
  assert.equal((await s.request(productEndpoint, { ...product, categoryId: created.id }, s.admin)).status, 200)
  assert.equal((await s.request(list + '/' + created.id, { nameZh: '改名分类', nameEn: '', active: false, version: created.version }, s.admin)).status, 200)
  const publicCatalog = await (await s.request('/api/catalog')).json()
  assert.equal(publicCatalog.categories.find((category: { id: string }) => category.id === created.id).active, false)
  assert.equal(publicCatalog.products.find((item: { id: string }) => item.id === 'chatgpt').categoryId, created.id)
  const ids = publicCatalog.categories.map((category: { id: string }) => category.id).reverse()
  assert.equal((await s.request(list + '/order', { ids, version: 0 }, s.admin)).status, 200)
  assert.deepEqual((await (await s.request('/api/catalog')).json()).categories.map((category: { id: string }) => category.id), ids)
  assert.equal((await s.request(list + '/order', { ids, version: 0 }, s.admin)).status, 409)
})

test('new category accepts hidden state and is added after existing categories', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const response = await s.request('/api/admin/direct-store/categories', { nameZh: '暂不展示', nameEn: 'Hidden', active: false }, s.admin)
  assert.equal(response.status, 201)
  const created = (await response.json()).category
  assert.equal(created.active, false)
  const catalog = await (await s.request('/api/catalog')).json()
  assert.equal(catalog.categories.at(-1).id, created.id)
  assert.equal(catalog.categories.at(-1).active, false)
})

test('category table saves names, visibility and order together and rejects stale edits', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const endpoint = '/api/admin/direct-store/categories/batch'
  const initial = await (await s.request('/api/admin/direct-store/categories', undefined, s.admin)).json()
  const categories = initial.categories.map((item: { id: string; nameZh: string; nameEn: string; active: boolean; version: number }) => ({ ...item }))
  categories.reverse()
  categories[0].nameZh = '工具服务'
  categories[0].nameEn = 'Tools'
  categories[0].active = false
  const payload = { categories, orderVersion: initial.orderVersion }
  assert.equal((await s.request(endpoint, payload)).status, 401)
  assert.equal((await s.request(endpoint, payload, s.admin)).status, 200)
  const catalog = await (await s.request('/api/catalog')).json()
  assert.deepEqual(catalog.categories.map((item: { id: string }) => item.id), ['tool', 'mail', 'learning', 'ai'])
  assert.equal(catalog.categories[0].nameZh, '工具服务')
  assert.equal(catalog.categories[0].nameEn, 'Tools')
  assert.equal(catalog.categories[0].active, false)
  assert.equal(s.db.prepare("SELECT count(*) n FROM admin_audit WHERE action='direct-category-batch-update'").get()!.n, 1)
  assert.equal((await s.request(endpoint, payload, s.admin)).status, 409)
  const fresh = await (await s.request('/api/admin/direct-store/categories', undefined, s.admin)).json()
  const stale = fresh.categories.map((item: { id: string; nameZh: string; nameEn: string; active: boolean; version: number }) => ({ ...item }))
  stale[0].nameZh = '不应保存'
  stale[1].version -= 1
  assert.equal((await s.request(endpoint, { categories: stale, orderVersion: fresh.orderVersion }, s.admin)).status, 409)
  assert.equal((await (await s.request('/api/catalog')).json()).categories[0].nameZh, '工具服务')
  assert.equal(s.db.prepare("SELECT count(*) n FROM admin_audit WHERE action='direct-category-batch-update'").get()!.n, 1)
})

test('owner product edits and ordering reach the public catalog, and hidden products reject direct checkout', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const buyer = (await s.request('/api/orders/client', {})).headers.get('Set-Cookie')!.split(';')[0]
  const checkout = () => s.request('/api/orders', { email: 'buyer@example.test', plan: 'plus', expectedPrice: 13900, key: crypto.randomUUID() }, buyer)
  const existing = await checkout()
  assert.equal(existing.status, 201)
  const endpoint = '/api/admin/direct-store/products/chatgpt'
  const product = (await (await s.request(endpoint, undefined, s.admin)).json()).product
  assert.equal((await s.request(endpoint, { ...product, nameZh: '我的 AI 商品', nameEn: '', descriptionZh: '新的简介', listed: false }, s.admin)).status, 200)
  const catalog = await (await s.request('/api/catalog')).json()
  assert.equal(catalog.products.find((item: { id: string }) => item.id === 'chatgpt').nameZh, '我的 AI 商品')
  assert.equal(catalog.products.find((item: { id: string }) => item.id === 'chatgpt').listed, false)
  assert.equal((await checkout()).status, 409)
  assert.equal((await (await s.request('/api/orders', undefined, buyer)).json()).orders.length, 1)
  const order = catalog.products.map((item: { id: string }) => item.id).reverse()
  assert.equal((await s.request('/api/admin/direct-store/products/order', { ids: order, version: 0 }, s.admin)).status, 200)
  assert.deepEqual((await (await s.request('/api/catalog')).json()).products.map((item: { id: string }) => item.id), order)
  assert.equal((await s.request(endpoint, { ...product, nameZh: '陈旧更新' }, s.admin)).status, 409)
})

test('image upload is admin-only and public catalog exposes a served URL rather than embedded bytes', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/tc8AAAAASUVORK5CYII='
  const endpoint = '/api/admin/direct-store/media'
  assert.equal((await s.request(endpoint, { image: png })).status, 401)
  assert.equal((await s.request(endpoint, { image: 'data:image/png;base64,AAAA' }, s.admin)).status, 400)
  assert.equal((await s.request(endpoint, { image: png }, s.admin, 'https://elsewhere.test')).status, 403)
  const uploaded = await s.request(endpoint, { image: png }, s.admin)
  assert.equal(uploaded.status, 201)
  const { id, url } = await uploaded.json()
  assert.equal(url, '/api/direct-media/' + id)
  const image = await s.request(url)
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('Content-Type'), 'image/png')
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()).slice(0, 8), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
  assert.equal((await s.request('/api/direct-media/' + crypto.randomUUID())).status, 404)
  const site = await (await s.request('/api/admin/direct-store/site', undefined, s.admin)).json()
  assert.equal((await s.request('/api/admin/direct-store/site', { ...site, logoMediaId: id }, s.admin)).status, 200)
  const catalog = await (await s.request('/api/catalog')).json()
  assert.equal(catalog.site.logoUrl, url)
  assert.doesNotMatch(JSON.stringify(catalog), /iVBORw0KGgo/)
})

test('partner mode can be closed without removing its data or direct orders', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const partner = await s.agent('Former partner')
  const buyer = (await s.request('/api/orders/client', {})).headers.get('Set-Cookie')!.split(';')[0]
  const existing = await s.request('/api/orders', { email: 'buyer@example.test', plan: 'plus', expectedPrice: 13900, key: crypto.randomUUID() }, buyer)
  assert.equal(existing.status, 201)
  s.env.PARTNER_MODE_ENABLED = 'false'
  assert.equal((await s.request('/api/partner/auth/session')).status, 404)
  assert.equal((await s.request('/api/catalog?partner=' + partner.id.slice(0, 6))).status, 404)
  assert.equal((await s.request('/api/admin/partners', {}, s.admin)).status, 404)
  assert.equal((await s.request('/api/catalog')).status, 200)
  assert.equal((await (await s.request('/api/orders', undefined, buyer)).json()).orders.length, 1)
  s.env.PARTNER_MODE_ENABLED = 'true'
  assert.equal((await s.request('/api/partner/auth/session')).status, 200)
  assert.equal((await s.request('/api/catalog?partner=' + partner.id.slice(0, 6))).status, 200)
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM partners').get()!.n, 1)
})

test('product cards default by product and persist through admin edits', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  const read = async (id: string) => (await (await s.request('/api/admin/direct-store/products/' + id, undefined, s.admin)).json()).product
  for (const id of ['codex-sms', 'chatgpt', 'grok']) {
    const endpoint = '/api/admin/direct-store/products/' + id
    const original = await read(id)
    assert.equal(original.cardSize, id === 'grok' ? 'compact' : 'large')
    assert.equal((await s.request(endpoint, { ...original, cardSize: 'invalid' }, s.admin)).status, 400)
    for (const cardSize of ['compact', 'large']) {
      const product = await read(id)
      assert.equal((await s.request(endpoint, { ...product, cardSize }, s.admin)).status, 200)
      assert.equal((await read(id)).cardSize, cardSize)
      const catalog = await (await s.request('/api/catalog')).json()
      assert.equal(catalog.products.find((item: { id: string }) => item.id === id).cardSize, cardSize)
    }
  }
})
