// Direct-recharge order lifecycle: reserve (card -> order), credential submit
// (order -> ZovoCard order), status polling and reconciliation.
//
// The buyer never pays here. A card is a prepaid claim: redeeming it creates a
// live order with the same 'unpaid'/session shape as a 5SIM card order (the
// lock trigger requires unpaid), then the buyer submits their own AI account
// credential, then we charge the seller's ZovoCard card to top it up.
// All state transitions are version-guarded and lease-guarded so a refresh, a
// double submit, cron and a webhook cannot create two supplier orders.
import { ApiError, type Env } from './platform.ts'
import { getOrder, type Order } from './order-state.ts'
import { availableCard, dcPayment, dcPlanRoute, isDcPlan } from './dc-cards.ts'
import { activeZovoCardIds, activeZovoEnv, nextZovoCardIndex } from './channels.ts'
import {
  SANDBOX_BASE, PRODUCTION_BASE,
  createOrder, getOrder as getSupplierOrder, isSuccess, isTerminal,
  listCards, preflight, resolveCardId, zovoAuth,
  type Credential, type SupplierOrder, type ZovoCardInfo,
} from './zovocard/client.ts'

type DcOrderRow = {
  order_id: string; channel_id: string; phase: string
  supplier_order_id: string | null; supplier_status: string | null
  credential_mode: string | null; cost_cents: number | null
  attempt: number; checked_at: number | null; lease_until: number | null
  error_code: string | null
}

const stamp = 'updated_at=?,version=version+1,last_event_id=lower(hex(randomblob(16)))'

// Which channel/base an order must use. Sandbox for local/accept, production
// for the live store. The env flag is explicit — never infer from hostname.
export function dcBase(env: Env) {
  return env.ZOVO_ENV === 'production' ? PRODUCTION_BASE : SANDBOX_BASE
}

async function activeDcBase(env: Env) {
  return (await activeZovoEnv(env)) === 'production' ? PRODUCTION_BASE : SANDBOX_BASE
}

function isValidCardToken(raw: string) {
  return (/^[1-9]\d*$/.test(raw) && Number(raw) > 0) || /^[A-Za-z][A-Za-z0-9_-]{3,63}$/.test(raw)
}

async function configuredCardIds(env: Env) {
  const ids = await activeZovoCardIds(env)
  return ids.filter(isValidCardToken)
}

function isCardRetryableError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false
  // Only fall back to another card on explicit 4xx rejections (never 5xx/timeout,
  // where the first card might already have created an order).
  if (err.status < 400 || err.status >= 500) return false
  return /INSUFFICIENT|BALANCE|CARD_FROZEN|CARD_DISABLED|CARD_INACTIVE|CARD_CLOSED|CARD_EXPIRED|CARD_LIMIT|CARD_NOT_FOUND|CARD_UNAVAILABLE|CARD_DECLINED|余额不足|额度不足|限额|卡片.*(冻结|停用|禁用|关闭|过期|不可用|不存在|拒付)/i.test(err.message)
}

async function resolveCandidateCards(
  auth: Awaited<ReturnType<typeof zovoAuth>>,
  orderedRawIds: string[],
): Promise<number[]> {
  if (orderedRawIds.length === 1) {
    return [await resolveCardId(auth, orderedRawIds[0])]
  }
  let cards: ZovoCardInfo[] | null = null
  try {
    cards = await listCards(auth)
  } catch (e) {
    // If any ID is a vm_card_id we cannot resolve it without /cards.
    if (orderedRawIds.some(raw => !/^[1-9]\d*$/.test(raw))) throw e
  }
  const byId = new Map<string, ZovoCardInfo>()
  const byVm = new Map<string, ZovoCardInfo>()
  if (cards) {
    for (const c of cards) {
      byId.set(String(c.id), c)
      if (c.vmCardId) byVm.set(c.vmCardId, c)
    }
  }
  const candidates: number[] = []
  const seen = new Set<number>()
  let skippedUnavailable = 0
  for (const raw of orderedRawIds) {
    const info = byId.get(raw) ?? byVm.get(raw)
    if (info) {
      if (!info.active || (typeof info.balance === 'number' && info.balance <= 0)) {
        skippedUnavailable++
        continue
      }
      if (!seen.has(info.id)) {
        seen.add(info.id)
        candidates.push(info.id)
      }
      continue
    }
    if (/^[1-9]\d*$/.test(raw)) {
      const id = Number(raw)
      if (!seen.has(id)) {
        seen.add(id)
        candidates.push(id)
      }
    }
  }
  if (!candidates.length) {
    throw new ApiError(
      skippedUnavailable > 0
        ? '直充付款卡片余额不足或状态不可用，请检查卡片余额与状态。'
        : '未在直充账户中找到配置的付款卡片 ID。',
      409,
    )
  }
  return candidates
}

// The one ZovoCard channel allowed for this environment. Exactly one, like
// 5SIM: two channels would make cost/routing ambiguous.
async function channel(env: Env) {
  const base = await activeDcBase(env)
  const { results } = await env.INTEREST_DB.prepare('SELECT id FROM api_channels WHERE base=? LIMIT 2')
    .bind(base).all<{ id: string }>()
  if (results.length !== 1) throw new ApiError('请先配置唯一的 ZovoCard 直充渠道。', 409)
  return results[0].id
}

async function event(env: Env, order: Order, action: string, from: string, to: string, note: string) {
  await env.INTEREST_DB.prepare(
    `INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at)
     SELECT lower(hex(randomblob(16))),id,'system',?,?,?,?,version,? FROM orders WHERE id=? AND version=?`,
  ).bind(action, from, to, note, Date.now(), order.id, order.version).run()
}

// Reserve: validate the card, create the live paid order, and lock the card in
// the same transaction. On any failure nothing is inserted (atomic batch via
// the trigger's RAISE + conflict on idempotency key).
export async function dcReserve(env: Env, owner: string, email: string, key: string, cdk: unknown) {
  if (!(await configuredCardIds(env)).length) throw new ApiError('直充取号暂未开放，卡密未核销。', 409)
  // Idempotency is keyed by (owner, request key), exactly like the rest of the
  // order flow. A retry with the same key returns the original order without
  // touching the card again.
  const existing = await env.INTEREST_DB.prepare(
    `SELECT o.* FROM orders o WHERE o.owner_hash=? AND o.idempotency_key=? AND o.dc_card_id IS NOT NULL`,
  ).bind(owner, key).first<Order>()
  if (existing) return existing

  const card = await availableCard(env, cdk)
  if (!isDcPlan(card.plan)) throw new ApiError('卡密档位无效，请联系商家。', 409)
  const id = 'ZDC-' + crypto.randomUUID().replaceAll('-', '').toUpperCase().slice(0, 20)
  const now = Date.now()
  await env.INTEREST_DB.prepare(
    `INSERT INTO orders(id,owner_hash,customer_email,idempotency_key,plan,plan_name,price_cents,mode,payment_status,status,
       created_at,updated_at,last_event_id,dc_card_id,version)
     SELECT ?,?,?,?,p.id,p.name,p.price_cents,'live','unpaid','session',?,?,?,?,0
     FROM catalog_plans p JOIN direct_products d ON d.id=p.product_id
     WHERE p.id=? AND p.enabled=1 AND d.listed=1
     ON CONFLICT(owner_hash,idempotency_key) DO NOTHING`,
  ).bind(id, owner, email, key, now, now, crypto.randomUUID(), card.id, card.plan).run()

  const order = await env.INTEREST_DB.prepare('SELECT * FROM orders WHERE id=?')
    .bind(id).first<Order>()
  if (!order) {
    // A concurrent retry with the same key returned the first order; fetch it.
    const prior = await env.INTEREST_DB.prepare(
      `SELECT o.* FROM orders o WHERE o.owner_hash=? AND o.idempotency_key=? AND o.dc_card_id IS NOT NULL`,
    ).bind(owner, key).first<Order>()
    if (prior) return prior
    throw new ApiError('卡密不可用，请核对后重试。', 409)
  }
  await env.INTEREST_DB.prepare(
    `INSERT INTO dc_orders(order_id,channel_id,phase,attempt,created_at,updated_at) VALUES(?,?,'ready',0,?,?)`,
  ).bind(order.id, await channel(env), now, now).run()
  return order
}

// Public projection used by the order page. Never exposes credentials or the
// supplier card. Maps supplier status into the existing fulfillment shape so
// the live order UI can render progress without a separate code path.
export async function dcSummary(env: Env, order: Order) {
  const row = await env.INTEREST_DB.prepare('SELECT * FROM dc_orders WHERE order_id=?')
    .bind(order.id).first<DcOrderRow>()
  if (!row) return null
  // Map into the fulfillment shape LiveCheckout already understands, so the
  // whole account-authorization UI is reused with no separate component.
  const phaseStatus = row.phase === 'ready' ? null
    : row.phase === 'submitting' ? 'queued'
      : row.phase === 'running' ? (row.supplier_status ?? 'running')
        : row.phase === 'used' ? 'completed'
          : 'failed'
  const card = await env.INTEREST_DB.prepare('SELECT state FROM dc_cards WHERE order_id=?')
    .bind(order.id).first<{ state: string }>()
  const cardState = card?.state ?? order.sms_card_state ?? 'enabled'
  const disabledCard = cardState === 'disabled'
  const bannedCard = cardState === 'banned'
  const canSubmit = row.phase === 'ready' && order.status === 'session' &&
    !disabledCard && !bannedCard &&
    !order.redemption_blocked && !order.refund_hold && order.refunded_cents < order.price_cents
  return {
    kind: 'zovocard',
    directRecharge: true,
    phase: row.phase,
    precheckRequired: row.phase === 'ready',
    paymentUrl: null,
    paymentQr: null,
    expiresAt: null,
    paymentExpired: false,
    rechargeStatus: phaseStatus,
    failureCode: row.error_code ?? undefined,
    resultCode: row.supplier_status ?? undefined,
    progressStage: row.phase,
    retryKey: null,
    retryMode: row.credential_mode === 'cookie' ? 'cookie' : 'session',
    canSubmit,
    message: disabledCard
      ? '该卡密已被管理员暂停使用，暂无法继续充值。恢复启用后刷新即可继续。'
      : bannedCard
        ? '该卡密已作废，无法继续充值。'
        : row.error_code
          ? failureMessage(row.error_code)
          : null,
    credentialMode: row.credential_mode === 'cookie' ? 'cookie' : 'session',
    supplierStatus: row.supplier_status ?? undefined,
    errorCode: row.error_code ?? undefined,
  }
}

function failureMessage(code: string) {
  const map: Record<string, string> = {
    GPT_PRICE_UNCONFIRMED: '价格待确认，请稍后刷新重试。',
    DIRECT_PRODUCT_DISABLED: '该商品暂时停售，请联系客服。',
    PREFLIGHT_REQUIRED: '账号预检未通过，请重新提交。',
    CREDENTIAL_REQUIRED: '请提交账号授权信息。',
    GPT_SESSION_INVALID: 'Session 无效或已失效，请重新登录 ChatGPT 复制完整 Session JSON 后重试。',
    session_invalid: '账号授权已失效，请重新获取后提交。',
    session_incomplete: '账号授权信息不完整，请提交完整内容。',
  }
  return map[code] ?? '直充未完成，请稍后刷新或联系客服。'
}

async function assertCardActive(env: Env, order: Order) {
  const card = await env.INTEREST_DB.prepare('SELECT state FROM dc_cards WHERE order_id=?')
    .bind(order.id).first<{ state: string }>()
  const state = card?.state ?? order.sms_card_state ?? 'enabled'
  if (state === 'banned' || order.redemption_blocked) {
    throw new ApiError('该卡密已作废，无法继续充值。', 409)
  }
  if (state === 'disabled') {
    throw new ApiError('该卡密已被暂停使用，暂无法充值，请联系客服。', 409)
  }
}

// Preflight: validates the credential against ZovoCard before charging, reusing
// the same credential shape the existing recharge flow collects.
export async function dcPrecheck(env: Env, order: Order, data: Record<string, unknown>) {
  if (!isDcPlan(order.plan)) throw new ApiError('该订单不是直充订单。', 409)
  await assertCardActive(env, order)
  const row = await env.INTEREST_DB.prepare('SELECT * FROM dc_orders WHERE order_id=?')
    .bind(order.id).first<DcOrderRow>()
  if (!row) throw new ApiError('订单状态异常。', 409)
  if (row.phase !== 'ready') throw new ApiError('该订单已提交，请刷新查看进度。', 409)
  const credential = normalizeCredential(data.credential)
  const route = dcPlanRoute(order.plan)
  const auth = await zovoAuth(env, row.channel_id, await activeDcBase(env))
  const result = await preflight(auth, credential, dcPayment(order.plan), { product: route.product, plan: route.tier })
  const eligible = result.eligible !== false && !result.blocking_reason
  return {
    precheck: {
      state: eligible ? 'deferred' : result.blocking_reason ? 'ineligible' : 'unknown',
      code: result.blocking_reason ?? '',
      target: order.plan,
      email: result.email ?? undefined,
      receipt: result.preflight_token ?? '',
      pricingVersion: result.pricing_version,
      plan: route.tier,
      currentPlan: result.currentPlan ?? undefined,
      promotions: result.promotions ?? undefined,
      warnings: result.warnings ?? undefined,
    },
    // Kept server-side only; returned to the submit step via a short-lived
    // sealed token is intentionally skipped — submit reuses the same credential
    // and ZovoCard re-validates. No pricing_version is stored here.
  }
}

function normalizeCredential(value: unknown): Credential {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('请提交账号授权信息。', 409)
  const c = value as Record<string, unknown>
  // Both ChatGPT Session JSON and a Grok sso cookie are sent to ZovoCard as
  // session mode; ZovoCard distinguishes them by `product`. Accept both
  // 'session' and 'cookie' from the client and normalize to 'session'.
  if ((c.mode !== 'session' && c.mode !== 'cookie') || typeof c.session !== 'string' || !c.session.trim() || c.session.length > 65536)
    throw new ApiError('请粘贴完整的账号授权内容。', 409)
  return { mode: 'session', session: c.session.trim() }
}

// Submit: idempotent by client_request_id derived from the order id. A lease
// prevents concurrent submit / cron / refresh from opening two supplier orders.
export async function dcSubmit(env: Env, order: Order, data: Record<string, unknown>) {
  if (!isDcPlan(order.plan)) throw new ApiError('该订单不是直充订单。', 409)
  await assertCardActive(env, order)
  if (order.refund_hold || order.refunded_cents >= order.price_cents)
    throw new ApiError('订单正在售后，不能提交直充。', 409)
  if (data.customerConfirmedEmail !== true) throw new ApiError('请先确认账号信息。', 409)
  const now = Date.now()
  const row = await env.INTEREST_DB.prepare('SELECT * FROM dc_orders WHERE order_id=?')
    .bind(order.id).first<DcOrderRow>()
  if (!row) throw new ApiError('订单状态异常。', 409)
  if (row.phase !== 'ready') throw new ApiError('该订单已提交，请刷新查看进度。', 409)

  const credential = normalizeCredential(data.credential)
  const mode = credential.mode === 'session' && order.plan.startsWith('zc-grok') ? 'cookie' : 'session'
  // Claim the lease: only one caller may move ready -> submitting.
  const claimed = await env.INTEREST_DB.prepare(
    `UPDATE dc_orders SET phase='submitting',credential_mode=?,lease_until=?,attempt=attempt+1,checked_at=?,updated_at=?
     WHERE order_id=? AND phase='ready' AND (lease_until IS NULL OR lease_until<=?) RETURNING attempt`,
  ).bind(mode, now + 60000, now, now, order.id, now).first<{ attempt: number }>()
  if (!claimed) throw new ApiError('正在提交中，请稍后刷新。', 409)

  let supplier!: SupplierOrder
  try {
    const zovoMode = await activeZovoEnv(env)
    const rawCardIds = await configuredCardIds(env)
    if (!rawCardIds.length) throw new ApiError('直充渠道未配置。', 409)
    const startIndex = await nextZovoCardIndex(env, zovoMode, rawCardIds.length)
    const rotated = startIndex === 0
      ? rawCardIds
      : [...rawCardIds.slice(startIndex), ...rawCardIds.slice(0, startIndex)]
    const auth = await zovoAuth(env, row.channel_id, zovoMode === 'production' ? PRODUCTION_BASE : SANDBOX_BASE)
    const route = dcPlanRoute(order.plan)
    const candidates = await resolveCandidateCards(auth, rotated)
    const preflightToken = typeof data.precheckReceipt === 'string' && data.precheckReceipt.trim() ? data.precheckReceipt.trim() : undefined
    const pricingVersion = typeof data.pricingVersion === 'number' && Number.isFinite(data.pricingVersion) ? data.pricingVersion : undefined
    const payment = dcPayment(order.plan)
    let created: SupplierOrder | undefined
    for (let i = 0; i < candidates.length; i++) {
      const cardId = candidates[i]
      try {
        created = await createOrder(auth, {
          cardId,
          product: route.product,
          plan: route.tier,
          credential,
          clientRequestId: i === 0 ? order.id : `${order.id}-c${cardId}`,
          payment,
          preflightToken,
          pricingVersion,
        })
        break
      } catch (err) {
        if (i < candidates.length - 1 && isCardRetryableError(err)) continue
        throw err
      }
    }
    if (!created || !created.id || !Number.isFinite(created.id)) throw new ApiError('直充渠道返回异常。', 502)
    supplier = created
  } catch (e) {
    // Release the lease and return to ready so the buyer can retry safely with
    // the same client_request_id (ZovoCard dedupes it).
    await env.INTEREST_DB.prepare(
      "UPDATE dc_orders SET phase='ready',lease_until=0,error_code=?,updated_at=? WHERE order_id=? AND phase='submitting'",
    ).bind(e instanceof ApiError ? e.message.slice(0, 120) : 'submit_error', Date.now(), order.id).run()
    throw e
  }

  const phase = isTerminal(supplier.status)
    ? (isSuccess(supplier.status) ? 'used' : 'returned')
    : 'running'
  const nextOrderStatus = isSuccess(supplier.status) ? 'success' : isTerminal(supplier.status) ? 'failed' : 'processing'
  const updates = [
    env.INTEREST_DB.prepare(
      `UPDATE dc_orders SET phase=?,supplier_order_id=?,supplier_status=?,lease_until=NULL,error_code=?,updated_at=?
       WHERE order_id=? AND phase='submitting'`,
    ).bind(phase, String(supplier.id), supplier.status ?? null, phase === 'returned' ? (supplier.status ?? 'rejected') : null, Date.now(), order.id),
    env.INTEREST_DB.prepare(
      `UPDATE orders SET status=?,outcome=?,${stamp} WHERE id=? AND version=?`,
    ).bind(nextOrderStatus, nextOrderStatus === 'success' ? 'success' : nextOrderStatus === 'failed' ? 'failed' : null, Date.now(), order.id, order.version),
  ]
  if (phase === 'used') {
    updates.push(
      env.INTEREST_DB.prepare("UPDATE dc_cards SET status='used' WHERE order_id=? AND status='locked'").bind(order.id),
    )
  }
  await env.INTEREST_DB.batch(updates)
  await event(
    env,
    order,
    'dc-submit',
    order.status,
    nextOrderStatus,
    nextOrderStatus === 'success' ? '直充已完成' : nextOrderStatus === 'failed' ? '直充未完成，请联系客服核销卡密' : '已提交账号授权，正在直充',
  )
  return getOrder(env, order.id)
}

// Poll one supplier order and fold its status into our state machine.
export async function dcCheck(env: Env, order: Order) {
  const row = await env.INTEREST_DB.prepare('SELECT * FROM dc_orders WHERE order_id=?')
    .bind(order.id).first<DcOrderRow>()
  if (!row || !row.supplier_order_id || ['ready', 'used', 'returned'].includes(row.phase)) return order
  const now = Date.now()
  if (row.lease_until && row.lease_until > now) return order
  const claimed = await env.INTEREST_DB.prepare(
    'UPDATE dc_orders SET lease_until=?,checked_at=?,updated_at=? WHERE order_id=? AND (lease_until IS NULL OR lease_until<=?) RETURNING order_id',
  ).bind(now + 30000, now, now, order.id, now).first()
  if (!claimed) return order
  let status: string | undefined
  try {
    const auth = await zovoAuth(env, row.channel_id, await activeDcBase(env))
    const detail = await getSupplierOrder(auth, Number(row.supplier_order_id))
    status = detail.order?.status ?? undefined
  } catch {
    await env.INTEREST_DB.prepare('UPDATE dc_orders SET lease_until=0 WHERE order_id=?').bind(order.id).run()
    return order
  }
  if (!status || status === row.supplier_status) {
    await env.INTEREST_DB.prepare('UPDATE dc_orders SET lease_until=0,updated_at=? WHERE order_id=?').bind(now, order.id).run()
    return order
  }
  const phase = isSuccess(status) ? 'used' : isTerminal(status) ? 'returned' : 'running'
  await env.INTEREST_DB.prepare(
    'UPDATE dc_orders SET supplier_status=?,phase=?,lease_until=0,error_code=?,updated_at=? WHERE order_id=?',
  ).bind(status, phase, phase === 'returned' ? status : null, now, order.id).run()
  if (phase === 'used' && order.status !== 'success') {
    await env.INTEREST_DB.batch([
      env.INTEREST_DB.prepare(`UPDATE orders SET status='success',outcome='success',${stamp} WHERE id=? AND version=?`)
        .bind(now, order.id, order.version),
      env.INTEREST_DB.prepare("UPDATE dc_cards SET status='used' WHERE order_id=? AND status='locked'").bind(order.id),
    ])
    await event(env, order, 'dc-success', order.status, 'success', '直充已确认开通')
  } else if (phase === 'returned' && order.status === 'processing') {
    await env.INTEREST_DB.prepare(`UPDATE orders SET status='failed',outcome='failed',${stamp} WHERE id=? AND version=?`)
      .bind(now, order.id, order.version).run()
    await event(env, order, 'dc-failed', order.status, 'failed', '直充失败，请联系客服核销卡密')
  }
  return getOrder(env, order.id)
}

// Cron reconciliation. Bounded batch; failures are retried next minute.
export async function reconcileDc(env: Env) {
  const now = Date.now()
  const rows = await env.INTEREST_DB.prepare(
    `SELECT o.* FROM dc_orders d JOIN orders o ON o.id=d.order_id
     WHERE d.phase IN ('running','submitting') AND (d.lease_until IS NULL OR d.lease_until<=?)
     ORDER BY d.updated_at LIMIT 15`,
  ).bind(now).all<Order>()
  for (const row of rows.results) {
    // submitting with no supplier id means a submit died mid-flight: fall back
    // to ready so the buyer can retry with the same idempotency key.
    const d = await env.INTEREST_DB.prepare('SELECT supplier_order_id,phase FROM dc_orders WHERE order_id=?')
      .bind(row.id).first<{ supplier_order_id: string | null; phase: string }>()
    if (d?.phase === 'submitting' && !d.supplier_order_id) {
      await env.INTEREST_DB.prepare("UPDATE dc_orders SET phase='ready',lease_until=0 WHERE order_id=? AND phase='submitting'")
        .bind(row.id).run()
      continue
    }
    await dcCheck(env, row).catch(e => console.error('直充订单重查失败', row.id, e))
  }
}

export async function dcAction(env: Env, order: Order, action: string, data: Record<string, unknown>) {
  if (!isDcPlan(order.plan)) throw new ApiError('该订单不是直充订单。', 409)
  if (action === 'submit') return dcSubmit(env, order, data)
  if (action === 'check') return dcCheck(env, order)
  throw new ApiError('无效操作。', 409)
}
