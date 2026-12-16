import { boundedResponseText } from './bounded-response.ts'
import { ApiError, type Env } from './platform.ts'

export const resendConfigured = (env: Env) => Boolean(env.RESEND_API_KEY?.trim() && env.RESEND_FROM?.trim())

export async function resendStatus(env: Env) {
  if (!resendConfigured(env)) return { configured: false, connected: false }
  try {
    const response = await fetch('https://api.resend.com/domains?limit=1', {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY!.trim(), Accept: 'application/json' },
    })
    const result = JSON.parse(await boundedResponseText(response, 32000))
    if (response.status === 401 && result?.name === 'restricted_api_key')
      return { configured: true, connected: false, restricted: true }
    if (response.status === 401 || response.status === 403)
      throw new ApiError('Resend 拒绝访问，请检查密钥及权限。', 502)
    if (response.ok && Array.isArray(result?.data)) return { configured: true, connected: true }
  } catch (error) {
    if (error instanceof ApiError) throw error
  }
  throw new ApiError('Resend 只读检测失败，请稍后重试。', 502)
}
