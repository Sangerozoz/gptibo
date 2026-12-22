import { useEffect, useRef } from 'react'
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
      if (!doc?.body || document.documentElement.classList.contains('dark') !== dark) return
      doc.documentElement.classList.toggle('dark', dark)
      const theme = getComputedStyle(element)
      for (const name of ['background','card','foreground','primary','primary-foreground','border','secondary','muted-foreground','panel-tint','font-sans']) {
        doc.documentElement.style.setProperty('--' + name, theme.getPropertyValue('--' + name))
      }
      observer.disconnect()
      observer.observe(doc.body)
    }
    // The parent applies its theme in a passive effect after the child effect.
    // Read the new palette only once the root class matches the selected mode.
    const appearance = new MutationObserver(sync)
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    sync()
    element.addEventListener('load', sync)
    return () => { appearance.disconnect(); observer.disconnect(); element.removeEventListener('load', sync) }
  }, [dark, english])
  return <section className="orders-page page-width reveal-in subscription-page">
    <div className="orders-heading"><div><span className="section-kicker">CHATGPT</span><h1>{title}</h1></div></div>
    <div className="subscription-grid">
      <iframe ref={frame} title={title} srcDoc={form.replace('lang="zh-CN"', english ? 'lang="en"' : 'lang="zh-CN"')} />
    </div>
  </section>
}
