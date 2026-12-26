import { credentialExpiryProblem } from '../../shared/credential-expiry.ts'

export type CredentialMode = 'session' | 'access_token' | 'cookie'

export const SANDBOX_DEMO_CODE = '8390'
export const SANDBOX_DEMO_SESSION = JSON.stringify({
  user: { email: 'demo8390@example.com' },
  accessToken: 'sandbox_demo_8390',
  expires: '2099-01-01T00:00:00.000Z',
})

function isLocalHost() {
  return typeof location !== 'undefined' && ['localhost', '127.0.0.1'].includes(location.hostname)
}

function parseSessionJson(raw: string): { parsed: { user?: { email?: unknown }; accessToken?: unknown; expires?: unknown }; normalized: string } | null {
  const cleaned = raw.replace(/[\uFEFF\u200B-\u200D\u2060]/g, '').trim()
  if (!cleaned) return null
  try {
    const parsed = JSON.parse(cleaned)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { parsed, normalized: cleaned }
  } catch { /* try extracting JSON object slice */ }
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const slice = cleaned.slice(start, end + 1)
    try {
      const parsed = JSON.parse(slice)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { parsed, normalized: slice }
    } catch { /* invalid JSON */ }
  }
  return null
}

// `mode='cookie'` is for Grok direct recharge, whose credential is the raw
// `sso` cookie value from grok.com (not a ChatGPT Session JSON). The other
// modes are unchanged and keep the existing recharge flow intact.
export function checkoutSession(
  value: string,
  retryMode?: CredentialMode | null,
  forcedMode?: CredentialMode,
) {
  const mode: CredentialMode = forcedMode ?? (retryMode === 'access_token' || retryMode === 'cookie' ? retryMode : 'session')
  const trimmed = value.trim()
  if (!trimmed) return { email: '', problem: '', credential: null, accessToken: '', isDemo: false }

  if (trimmed === SANDBOX_DEMO_CODE && isLocalHost()) {
    return {
      email: 'demo8390@example.com',
      problem: '',
      accessToken: '',
      isDemo: true,
      credential: mode === 'cookie'
        ? { mode: 'cookie' as const, session: 'sandbox_demo_8390' }
        : { mode: 'session' as const, session: SANDBOX_DEMO_SESSION },
    }
  }

  if (mode === 'cookie') {
    const cleaned = trimmed.replace(/^sso=/i, '').replace(/^['"]|['"]$/g, '').trim()
    if (cleaned.length > 65536) return { email: '', problem: '授权内容过长，请重新复制。', credential: null, accessToken: '', isDemo: false }
    if (cleaned.startsWith('{') || /cf_clearance|x-userid/i.test(cleaned)) {
      return { email: '', problem: '只需粘贴 sso 的值（eyJ0eXAi… 开头），cf_clearance 和 x-userid 不用给。', credential: null, accessToken: '', isDemo: false }
    }
    if (cleaned.length < 20) {
      return { email: '', problem: '请粘贴完整的 grok.com sso cookie 值（eyJ0eXAi… 开头）。', credential: null, accessToken: '', isDemo: false }
    }
    return { email: '', problem: '', credential: { mode: 'cookie' as const, session: cleaned }, accessToken: '', isDemo: false }
  }

  const extracted = parseSessionJson(value)
  if (!extracted) {
    return { email: '', problem: '请复制并粘贴完整的 Session JSON。', credential: null, accessToken: '', isDemo: false }
  }
  const { parsed: session, normalized } = extracted
  if (typeof session.user?.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(session.user.email) || typeof session.accessToken !== 'string' || !session.accessToken.trim()) {
    return { email: '', problem: 'Session 缺少账号信息，请重新获取完整内容。', credential: null, accessToken: '', isDemo: false }
  }
  // An unknown original request must retain its exact payload, even if it has
  // since expired. The server independently verifies the original key/hash.
  const problem = retryMode ? '' : credentialExpiryProblem(session.accessToken, session.expires)
  if (problem) return { email: session.user.email, problem, credential: null, accessToken: '', isDemo: false }
  // Recover an existing uncertain token submission without changing its request body.
  const credential = retryMode === 'access_token'
    ? { mode: 'access_token' as const, access_token: session.accessToken }
    : { mode: 'session' as const, session: retryMode ? value : normalized }
  return { email: session.user.email, problem: '', credential, accessToken: session.accessToken, isDemo: false }
}
