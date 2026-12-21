import { useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, errorMessage } from '@/lib/api'

type Result = { connected: boolean; balance: number; saved?: boolean }

export function FiveSimService({ configured }: { configured?: boolean | null }) {
  const [key, setKey] = useState('')
  const [editing, edit] = useState(false)
  const [busy, setBusy] = useState('')
  const [verified, verify] = useState(false)
  const [current, setCurrent] = useState<Result>()
  const [failure, setFailure] = useState('')
  const [note, notify] = useState('')
  const ready = current?.connected ?? configured
  const status = busy === 'current' ? '检测中' : failure ? '连接异常' : current?.connected ? '已连接'
    : ready === undefined ? '读取中' : ready === null ? '配置异常' : ready ? '已配置，待检测' : '未配置'
  function reset() {
    setKey('')
    verify(false)
    notify('')
  }
  async function run(action: 'current' | 'check' | 'save') {
    if (busy) return
    setBusy(action)
    notify('')
    verify(false)
    try {
      const result = await api<Result>('/api/admin/fivesim/status',
        action === 'current' ? undefined : { action, key: key.trim() })
      if (action === 'check') {
        verify(result.connected)
        notify('新密钥连接成功，账户余额 ' + result.balance + '。尚未保存。')
      } else {
        setCurrent(result)
        setFailure('')
        if (result.saved) {
          reset()
          edit(false)
          notify('已验证并加密保存。')
        }
      }
    } catch (e) {
      if (action === 'current') setFailure(errorMessage(e))
      else notify(errorMessage(e))
    } finally { setBusy('') }
  }
  return <div style={{ flexWrap: 'wrap' }}>
    <div className="integration-service-icon"><MessageCircle size={19} /></div>
    <div className="integration-service-copy"><h3>Codex 接码 · 5SIM</h3>
      <p>{failure || (current?.connected ? '账户余额 ' + current.balance : '只读检测账户，不会取号或扣费')}</p>
    </div>
    <span role="status" className={'connection-state ' + (failure ? 'is-error' : current?.connected ? 'is-ready' : 'is-pending')}>{status}</span>
    <Button variant="outline" disabled={!!busy || ready === false} onClick={() => void run('current')}>测试当前连接</Button>
    <Button variant="outline" disabled={!!busy} onClick={() => { reset(); edit(!editing) }}>
      {editing ? '取消' : ready ? '更换 API 密钥' : '填写 API 密钥'}
    </Button>
    {editing && <div style={{ flexBasis: '100%', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <Input aria-label="5SIM API 密钥" type="password" autoComplete="new-password" maxLength={4096}
        style={{ flex: '1 1 220px' }} placeholder="输入新的 5SIM API 密钥" value={key} disabled={!!busy}
        onChange={e => { setKey(e.target.value); verify(false); notify('') }} />
      <Button variant="outline" disabled={!!busy || !key.trim()} onClick={() => void run('check')}>
        {busy === 'check' ? '测试中…' : '测试新密钥'}
      </Button>
      <Button disabled={!!busy || !verified} onClick={() => void run('save')}>
        {busy === 'save' ? '保存中…' : ready ? '确认更换' : '保存密钥'}
      </Button>
    </div>}
    {note && <p role="status" style={{ flexBasis: '100%' }}>{note}</p>}
  </div>
}
