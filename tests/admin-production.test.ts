import assert from 'node:assert/strict'
import test from 'node:test'
import admin from '../worker/admin-production.ts'
import type { Env } from '../worker/platform.ts'

const origin = 'https://opensun-admin.sangerxo.workers.dev'
const limiter = { limit: async () => ({ success: true }) }
const env = { ORDER_TESTING_ENABLED: 'false', API_LIMITER: limiter, EXPENSIVE_LIMITER: limiter,
  ADMIN_EMAIL:'owner@example.com', ADMIN_USERNAME:'owner', ADMIN_TOTP_SECRET:'A'.repeat(32) } as unknown as Env
for (const [path, status] of [
  ['/api/admin/orders',401], ['/api/admin/customers',401], ['/api/admin/direct-store/sms-demo',404],
  ['/api/orders',404], ['/api/partner/session',404], ['/api/admin/payments/test',404],
  ['/api/direct-media/item',401], ['/api/admin/session',200], ['/api/orders/verification',200],
  ['http://opensun-admin.sangerxo.workers.dev/admin',403], ['https://shop.opensun.store/admin',403],
] as const) test(path, async () => {
  const response = await admin.fetch(new Request(new URL(path, origin)), env)
  assert.equal(response.status,status)
  assert.match(response.headers.get('Cache-Control')!, /no-store/)
  if (path.endsWith('admin/session')) assert.equal((await response.json()).authenticated,false)
})
test('Reject cross-origin login and unexpected testing mode', async () => {
  const req = new Request(origin+'/api/admin/login/email-code',{method:'POST',headers:{Origin:'https://shop.opensun.store'}})
  assert.equal((await admin.fetch(req,env)).status,403)
  assert.equal((await admin.fetch(new Request(origin+'/admin'),{...env,ORDER_TESTING_ENABLED:'true'})).status,403)
})
