import { useEffect, useState } from 'react'
import { api } from '@/lib/api'

type Quote = { enabled: boolean; stock: number; price: number | null }
export function SmsQuote({ id, version }: { id: string; version: number }) {
  const [message, show] = useState('正在查询 5SIM 公开库存…')
  const [revision, retry] = useState(0)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    show('正在查询 5SIM 公开库存…')
    api<Quote>(
      '/api/orders/' + id + '/demo-actions',
      { action: 'sms-quote', version },
      controller.signal,
    )
      .then((q) => {
        if (!controller.signal.aborted)
          show(
            !q.enabled
              ? ''
              : q.stock
                ? '5SIM · OpenAI 库存 ' +
                  q.stock +
                  ' · ' +
                  q.price +
                  ' 起（渠道原币）'
                : '5SIM · OpenAI 暂无库存',
          )
      })
      .catch(() => {
        if (!controller.signal.aborted)
          show('公开报价暂不可用，仍可领取测试号码。')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [id, version, revision])
  if (!message) return null
  return (
    <div
      className="inline-confirm"
      role="status"
      style={{ flexWrap: 'wrap', gap: 6 }}
    >
      <span>{message}</span>
      {!loading && (
        <button
          type="button"
          className="text-button"
          onClick={() => retry((v) => v + 1)}
        >
          刷新报价
        </button>
      )}
    </div>
  )
}
