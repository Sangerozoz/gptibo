import type { Database, Env } from './platform.ts'
import type { DirectCategory, DirectProduct } from '../shared/direct-store.ts'

type Bindings = { CATALOG: Database; READ_LIMIT: Env['API_LIMITER'] }
type Product = Omit<DirectProduct, 'listed' | 'imageUrl'> & { media: string | null }
type Offer = { id: string; product_id: string; name: string; price_cents: number; enabled: number; display_label: string; renewal_only: number; gb_cents: number | null; mx_cents: number | null }
const origin = 'https://opensun-catalog.sangerxo.workers.dev'
const visible = 'direct_products p JOIN direct_categories c ON p.category_id=c.id AND c.active=1 AND p.listed=1'

async function catalog(db: Database) {
  // One snapshot; never serialize private columns, hidden products or delivery instructions.
  const [categories, products, plans] = await db.batch([
    db.prepare(`SELECT DISTINCT c.id,c.name_zh nameZh,c.name_en nameEn,c.sort_order sortOrder FROM ${visible} ORDER BY c.sort_order,c.id`),
    db.prepare(`SELECT p.id,p.name_zh nameZh,p.name_en nameEn,p.description_zh descriptionZh,p.description_en descriptionEn,
      p.category_id categoryId,p.sort_order sortOrder,p.card_size cardSize,p.image_media_id media FROM ${visible} ORDER BY p.sort_order,p.id`),
    db.prepare(`SELECT a.id,a.product_id,a.name,a.price_cents,a.enabled,a.renewal_only,a.display_label,a.gb_cents,a.mx_cents
      FROM ${visible} JOIN catalog_plans a ON a.product_id=p.id ORDER BY a.rowid`),
  ]) as [{results: DirectCategory[]},{results: Product[]},{results: Offer[]}]
  return Response.json({
    categories: categories.results.map(c => ({...c, active:true})),
    products: products.results.map(({media,...p}) => ({...p,listed:true,imageUrl:media ? origin+'/images/'+media : null})),
    plans: plans.results.map(({gb_cents,mx_cents,...p}) => p.id === 'codex-sms-once'
      ? {...p,smsPrices:{GB:gb_cents,MX:mx_cents}} : p),
  })
}

async function read(request: Request, env: Bindings) {
  if (request.method !== 'GET') return new Response(null,{status:405})
  const url = new URL(request.url)
  const id = url.pathname.match(/^\/images\/([a-f0-9-]{36})$/)?.[1]
  if (!id && url.pathname !== '/catalog') return new Response(null,{status:404})
  if (!(await env.READ_LIMIT.limit({key:request.headers.get('CF-Connecting-IP') || 'local'})).success)
    return new Response(null,{status:429})
  if (!id) return catalog(env.CATALOG)
  const image = await env.CATALOG.prepare(`SELECT m.mime,m.base64 FROM ${visible}
    JOIN direct_media m ON p.image_media_id=m.id WHERE m.id=? LIMIT 1`).bind(id).first<{mime:string;base64:string}>()
  if (!image || !['image/png','image/jpeg'].includes(image.mime)) return new Response(null,{status:404})
  return new Response(Uint8Array.from(atob(image.base64), c => c.charCodeAt(0)), {headers:{'Content-Type': image.mime}})
}

export default {
  async fetch(request: Request, env: Bindings) {
    const result = await read(request, env).catch(() => new Response(null,{status:503}))
    result.headers.set('Cache-Control','no-store')
    result.headers.set('X-Content-Type-Options','nosniff')
    result.headers.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'")
    // Public catalog only. No cookies or authenticated requests.
    result.headers.set('Access-Control-Allow-Origin','*')
    return result
  },
}
