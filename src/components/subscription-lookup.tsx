import { useEffect, useRef } from 'react'
import { ShieldCheck } from 'lucide-react'
import form from './subscription-form.html?raw'
import './subscription-lookup.css'

export function SubscriptionLookup({ english, dark }: { english: boolean; dark: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const title = english ? 'Subscription' : '订阅查询'
  // Only pass appearance settings into the form. Never copy the input into storefront state.
  useEffect(() => {
    const element = frame.current!
    const observer = new ResizeObserver(([entry]) => {
      element.style.height = Math.ceil(entry.contentRect.height) + 'px'
    })
    const sync = () => {
      const doc = element.contentDocument
      if (!doc?.body) return
      doc.documentElement.classList.toggle('dark', dark)
      const theme = getComputedStyle(element)
      for (const name of ['card','foreground','primary','primary-foreground','border','secondary','muted-foreground','panel-tint','font-sans']) {
        doc.documentElement.style.setProperty('--' + name, theme.getPropertyValue('--' + name))
      }
      observer.disconnect()
      observer.observe(doc.body)
    }
    sync()
    element.addEventListener('load', sync)
    return () => { observer.disconnect(); element.removeEventListener('load', sync) }
  }, [dark, english])
  return <section className="orders-page page-width reveal-in subscription-page">
    <div className="orders-heading"><div><span className="section-kicker">CHATGPT</span><h1>{title}</h1></div></div>
    <div className="subscription-grid">
      <iframe ref={frame} title={title} srcDoc={form.replace('lang="zh-CN"', english ? 'lang="en"' : 'lang="zh-CN"')} />
      <aside>
        <h2><ShieldCheck size={20} />{english ? 'On this device only' : '仅在本机解析'}</h2>
        <p>{english ? 'The form clears your input after each check. It never uploads or stores it.' : '查询后自动清空原文，不上传、不保存。'}</p>
        <p>{english ? 'You can remove all tokens. Only user.email, account.planType and expires are read.' : '可先移除所有令牌。只读取 user.email、account.planType 和 expires。'}</p>
        <p>{english ? 'Results reflect the snapshot. Session expiry is not your subscription renewal date.' : '结果仅反映生成 Session 时的记录，无法确认实时订阅状态。会话到期时间与会员到期时间不同。'}</p>
      </aside>
    </div>
  </section>
}
