import { Check, LoaderCircle, TriangleAlert, UserRound } from 'lucide-react'
import { AnimatedHeight } from './animated-height'
import '@/styles/interaction-polish.css'
import '@/styles/session-precheck.css'

export type SessionPrecheck = {
  state: 'eligible' | 'wait' | 'expired' | 'invalid' | 'ineligible' | 'unknown' | 'limited' | 'timeout' | 'recovery' | 'deferred'
  code: string; target: string; email?: string; eligibleAt?: string | null; checkedAt?: string; receipt?: string; pricingVersion?: number; message?: string
}
export type AccountSubscriptionStatus = {
  state: 'checking' | 'expired' | 'active' | 'session_expired' | 'unknown'
  email?: string | null
  until?: string | null
}
export type CheckPhase = 'idle' | 'checking' | 'submitting'

// The existing target-account card owns the entire check state, including errors.
export function SessionAccountCard({ email, accountStatus, phase, result }: { email: string | null; accountStatus?: AccountSubscriptionStatus | null; phase: CheckPhase; result: SessionPrecheck | null }) {
  const resolvedEmail = email || accountStatus?.email || result?.email || null
  if (!resolvedEmail && !accountStatus && phase === 'idle' && !result) return null
  const checking = phase === 'checking'
  const passed = !checking && result?.state === 'eligible'
  const failed = !checking && result && !['eligible', 'recovery', 'deferred'].includes(result.state)
  const copy: Record<SessionPrecheck['state'], [string, string]> = {
    eligible: ['检测通过', '检测通过，正在提交充值。'],
    wait: ['暂不可充值', result?.code === 'store_wait_72h' ? 'iOS／Google Play 订阅到期后等 72 小时。' : '网页订阅到期后可续费。'],
    expired: ['Session 已过期', '请重新获取并粘贴完整 Session。'],
    invalid: ['校验无效', '当前 Session 无效，请重新获取 Session 重试，或联系客服。'],
    ineligible: ['不符合升级条件', '您当前订阅的账单地区不符合升级条件。'],
    limited: ['查询繁忙', '查询限流，请稍后重试。'],
    timeout: ['检测超时', '检测超时，请重新检测。'],
    unknown: ['暂无法确认', '订阅或账单信息不全，请重试。'],
    deferred: ['继续提交', '正在提交充值，由充值服务继续核验。'],
    recovery: ['核对原提交', '正在核对原提交，请稍候。'],
  }

  let label: string
  let description: string
  let effectiveState: string
  if (checking) {
    label = '检测中'
    description = '正在检测，通过后自动充值。'
    effectiveState = 'checking'
  } else if (result) {
    label = copy[result.state][0]
    description = result.message || copy[result.state][1]
    effectiveState = passed ? 'passed' : failed ? 'failed' : result.state === 'deferred' ? 'deferred' : 'identified'
  } else if (accountStatus?.state === 'checking') {
    label = '查询中…'
    description = '正在查询账号订阅状态，请稍候…'
    effectiveState = 'checking'
  } else if (accountStatus?.state === 'expired') {
    label = '可充值'
    description = ''
    effectiveState = 'passed'
  } else if (accountStatus?.state === 'active') {
    label = '未过期'
    description = ''
    effectiveState = 'warning'
  } else if (accountStatus?.state === 'session_expired') {
    label = 'Session 已过期'
    description = '请重新登录 ChatGPT 获取新的 Session。'
    effectiveState = 'failed'
  } else {
    label = '已识别'
    description = ''
    effectiveState = 'identified'
  }

  const pending = checking || result?.state === 'deferred' || (!result && accountStatus?.state === 'checking')
  const isError = effectiveState === 'failed'
  const Icon = pending ? LoaderCircle : isError ? TriangleAlert : passed ? Check : UserRound
  const eligibleTime = result?.eligibleAt ? Date.parse(result.eligibleAt) : NaN
  const activeUntilMs = !result && !checking && accountStatus?.state === 'active' && accountStatus.until ? Date.parse(accountStatus.until) : NaN
  const showActiveUntil = Number.isFinite(activeUntilMs)
  const contentKey = checking ? 'checking' : result ? `${result.state}:${result.code}:${result.message ?? ''}` : (accountStatus?.state ?? 'identified')
  return <div className="live-account live-account-check state-enter" data-check-state={effectiveState} role="status" aria-live="polite" aria-atomic="true" aria-busy={checking}>
    <AnimatedHeight className="live-account-check-height">
    <div className="live-account-avatar"><Icon key={effectiveState} size={16} className={pending ? 'processing-spinner' : 'state-enter'} /></div>
    <div className="live-account-info"><span className="live-account-label">充值目标账号</span><strong className="live-account-email">{resolvedEmail || (accountStatus?.state === 'checking' ? '正在识别账号…' : '已提交的账号')}</strong></div>
    <span key={contentKey} className="live-account-badge state-enter">{!pending && !isError && effectiveState !== 'warning' && <Check size={12} strokeWidth={2.5} />}{label}</span>
    {(description || showActiveUntil) && <div key={`detail:${contentKey}`} className="live-account-check-detail state-enter">
      {description && <p>{description}</p>}
      {showActiveUntil && <p className="live-account-check-date"><span>到期时间</span><time dateTime={accountStatus!.until!}>{new Date(activeUntilMs).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</time></p>}
      {result?.state === 'wait' && !checking && Number.isFinite(eligibleTime) && <p className="live-account-check-date"><span>可充值时间</span><time dateTime={result.eligibleAt!}>{new Date(eligibleTime).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</time></p>}
    </div>}
    </AnimatedHeight>
  </div>
}
