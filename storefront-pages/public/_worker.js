// Cloudflare Pages advanced mode. Forward same-origin requests to the existing
// Worker using its service binding, retaining URL, method, cookies and Origin.
export default {
  async fetch(request, env) {
    const { hostname, pathname } = new URL(request.url)
    const production = hostname === 'shop.opensun.store'
    const preview = hostname.endsWith('.opensun-storefront.pages.dev')
    if (!production && !preview) return new Response(null, { status: 404 })
    if (!production && !['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 405 })
    // Keep administration on the dedicated admin host.
    if (/^\/(api\/)?(admin|partner)(\/|$)/i.test(pathname))
      return new Response(null, { status: 404 })
    if (!env.STORE) return new Response('Store unavailable', { status: 503 })
    return env.STORE.fetch(request)
  },
}
