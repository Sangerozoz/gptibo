// ZovoCard universal callback webhook receiver for direct-recharge orders.
//
// Design rules (same pattern as rechargeWebhook / paymentNotification):
//   1. Verify X-Signature = hex(lowercase) HMAC-SHA256(webhook_secret, RAW body)
//      with a constant-time compare, BEFORE parsing anything.
//   2. Deduplicate by the stable event_id. Never double-apply a replay, and
//      reject the same event_id carrying a different body.
//   3. A notification is a hint, not the source of truth. Terminal events only
//      flag the matching dc_order for an authoritative GET re-check by cron /
//      the next order poll. We never mark an order successful from payload data.
//   4. Return 2xx fast; the heavy reconciliation is asynchronous.
//
// Compatible with both delivery modes in the vendor docs:
//   - account-level universal callback  (source=mall, carries product + event_id)
//   - per-API-key subscription          (source=api,  carries event_id)
// Both use the same type / event_id / client_request_id / order_id shape.
import { ApiError, hash, json, type Database, type Env } from '../platform.ts'

const encoder = new TextEncoder()
const GPT_EVENT = /^gpt_direct\.(completed|failed|cancelled|progress|event)$/
const TERMINAL = new Set(['gpt_direct.completed', 'gpt_direct.failed', 'gpt_direct.cancelled'])

type ZovoEvent = {
  type?: unknown
  event_id?: unknown
  order_id?: unknown
  client_request_id?: unknown
  source?: unknown
  product?: unknown
  status?: unknown
}

function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('')
}

async function signature(secret: string, raw: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(raw)))
}

// constant-time comparison of two 64-char lowercase hex strings
function equalHex(expected: string, got: string) {
  if (!/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9]{64}$/.test(got)) return false
  let diff = 0
  for (let i = 0; i < 64; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i)
  return diff === 0
}

// Read the raw bytes as text with a hard cap. TextDecoder is fatal so a byte
// mutation that would change the signature cannot be silently replaced.
async function readRaw(request: Request, limit = 100000) {
  const reader = request.body?.getReader()
  if (!reader) throw new ApiError('', 400)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) { await reader.cancel(); throw new ApiError('', 413) }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } catch (e) {
    if (e instanceof ApiError) throw e
    throw new ApiError('', 400)
  }
}

// Resolve a local direct-recharge order from the callback. The client_request_id
// we send on creation is our own order id (ZDC-...); order_id is the supplier's
// numeric id stored in dc_orders.supplier_order_id. A callback for an order we
// did not create (e.g. a mall order) is recorded but never touches our state.
async function locateOrder(db: Database, event: ZovoEvent) {
  const cri = event.client_request_id
  if (typeof cri === 'string' && /^ZDC-[A-Z0-9]{1,40}$/.test(cri)) {
    const row = await db.prepare('SELECT id FROM orders WHERE id=? AND dc_card_id IS NOT NULL')
      .bind(cri).first<{ id: string }>()
    if (row) return row.id
  }
  if (typeof event.order_id === 'number' && Number.isSafeInteger(event.order_id) && event.order_id > 0) {
    const row = await db.prepare('SELECT order_id FROM dc_orders WHERE supplier_order_id=?')
      .bind(String(event.order_id)).first<{ order_id: string }>()
    if (row) return row.order_id
  }
  return null
}

export async function zovoWebhook(request: Request, env: Env) {
  const reject = (status: number) => json({ error: '通知未通过验证。' }, status)
  try {
    if (request.method !== 'POST') return reject(405)
    const secret = env.ZOVO_WEBHOOK_SECRET
    if (!secret || secret.length > 256) return reject(503)
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return reject(415)

    const raw = await readRaw(request)
    const got = (request.headers.get('X-Signature') ?? '').toLowerCase()
    if (!equalHex(await signature(secret, raw), got)) return reject(401)

    let event: ZovoEvent
    try { event = JSON.parse(raw) as ZovoEvent } catch { return reject(400) }
    if (!event || typeof event !== 'object' || Array.isArray(event)) return reject(400)

    // Card / balance / fee events are not part of this product line. Acknowledge
    // them so the vendor stops retrying, but do no work.
    const type = typeof event.type === 'string' ? event.type : ''
    if (!GPT_EVENT.test(type)) return json({ ok: true, ignored: true })

    const eventId = typeof event.event_id === 'string' ? event.event_id : ''
    if (!eventId || eventId.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(eventId)) return reject(400)

    const db = env.INTEREST_DB
    const digest = await hash(raw)
    const prior = await db.prepare('SELECT body_hash FROM dc_webhooks WHERE event_id=?')
      .bind(eventId).first<{ body_hash: string }>()
    if (prior && prior.body_hash !== digest) return reject(409)

    if (!prior) {
      await db.prepare(
        'INSERT INTO dc_webhooks(event_id,event_type,body_hash,received_at) VALUES(?,?,?,?) ON CONFLICT(event_id) DO NOTHING',
      ).bind(eventId, type, digest, Date.now()).run()
    }

    // Only terminal events nudge reconciliation. Progress / timeline events are
    // recorded for idempotency but left to the normal minute-by-minute poll.
    if (TERMINAL.has(type)) {
      const orderId = await locateOrder(db, event)
      if (orderId) {
        await db.prepare(
          "UPDATE dc_orders SET updated_at=0,lease_until=0 WHERE order_id=? AND phase IN ('running','submitting')",
        ).bind(orderId).run()
        await db.prepare('UPDATE dc_webhooks SET order_id=? WHERE event_id=?').bind(orderId, eventId).run()
      }
    }
    return json({ ok: true })
  } catch {
    return reject(503)
  }
}
