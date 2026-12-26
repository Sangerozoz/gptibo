import type { Env } from './platform.ts'
import { requireAdmin } from './admin-auth.ts'
import { commerce } from './commerce.ts'
import { limitApi } from './rate-limit.ts'
import { secureResponse } from './security.ts'

const origin = 'https://opensun-admin.sangerxo.workers.dev'
const error = (status: number) => Response.json({ error: status === 401 ? '请先登录。' : '请求不可用。' }, { status })

async function handle(request: Request, env: Env) {
  const url = new URL(request.url)
  const path = url.pathname
  if (url.origin !== origin || env.ORDER_TESTING_ENABLED !== 'false') return error(403)
  const read = request.method === 'GET' || request.method === 'HEAD'
  if (!read && request.headers.get('Origin') !== origin) return error(403)
  if (path === '/') return Response.redirect(origin + '/admin', 302)
  if (read && (/^\/admin(?:\/[a-zA-Z0-9_-]*)*$/.test(path) || /^\/assets\/[\w.-]+\.(js|css|woff2|png|svg)$/.test(path) ||
      ['/email-logo.png','/favicon.svg','/logo.svg','/icons.svg','/brands/openai.svg','/brands/codex.svg','/brands/grok.svg'].includes(path))) {
    return env.ASSETS.fetch(request)
  }
  if (!path.startsWith('/api/')) return error(404)
  const limited = await limitApi(request, env, path)
  if (limited) return limited
  if (read && path === '/api/orders/verification') return Response.json({ enabled: false })
  if (read && path === '/api/catalog') return Response.json({ site: {} })
  if (!path.startsWith('/api/admin/') && !(read && path.startsWith('/api/direct-media/'))) return error(404)
  if (/\/(sms-demo|test|demo-actions)(\/|$)/.test(path)) return error(404)
  const login = (request.method === 'GET' && path === '/api/admin/session') ||
    (request.method === 'POST' && ['/api/admin/login/email-code','/api/admin/login'].includes(path))
  if (!login) {
    try { await requireAdmin(request, env) } catch { return error(401) }
  }
  return commerce(request, env)
}

export default {
  async fetch(request: Request, env: Env) {
    let result: Response
    try { result = await handle(request, env) } catch { result = error(503) }
    const response = secureResponse(request, result)
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('X-Robots-Tag', 'noindex, nofollow')
    response.headers.set('Cross-Origin-Resource-Policy', 'same-origin')
    return response
  },
}
