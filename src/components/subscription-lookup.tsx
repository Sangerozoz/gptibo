import { useLayoutEffect, useRef } from 'react'
import form from './subscription-form.html?raw'
import { SubscriptionGuide } from './subscription-guide'
import './subscription-lookup.css'

const tokens = ['background','card','foreground','primary','primary-foreground','border','secondary','muted-foreground','panel-tint','font-sans'] as const

export function SubscriptionLookup({ english, dark }: { english: boolean; dark: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const title = english ? 'Subscription' : '订阅查询'
  // Only pass appearance settings into the form. Never copy the input into storefront state.
  useLayoutEffect(() => {
    const element = frame.current!
    const observer = new ResizeObserver(([entry]) => {
      element.style.height = Math.ceil(entry.contentRect.height) + 'px'
    })
    const sync = () => {
      if (document.documentElement.classList.contains('dark') !== dark) return
      const theme = getComputedStyle(element)
      const lang = english ? 'en' : 'zh-CN'
      // Seed the document before the browser parses it. A later theme change
      // must not reload the iframe or discard the user's input.
      if (element.dataset.lang !== lang) {
        const vars = tokens.map(name => '--' + name + ':' + theme.getPropertyValue('--' + name)).join(';')
        element.dataset.lang = lang
        element.srcdoc = form
          .replace('<html lang="zh-CN">', '<html lang="' + lang + '" class="' + (dark ? 'dark' : '') + '">')
          .replace('<style>', () => '<style>html{' + vars.replaceAll('<', '') + '}')
        return
      }
      const doc = element.contentDocument
      if (!doc?.body || doc.URL !== 'about:srcdoc') return
      doc.documentElement.classList.toggle('dark', dark)
      for (const name of tokens) {
        doc.documentElement.style.setProperty('--' + name, theme.getPropertyValue('--' + name))
      }
      observer.disconnect()
      observer.observe(doc.body)
    }
    // The parent applies its theme in a passive effect after the child effect.
    // Read the new palette only once the root class matches the selected mode.
    const appearance = new MutationObserver(sync)
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    element.addEventListener('load', sync)
    sync()
    return () => { appearance.disconnect(); observer.disconnect(); element.removeEventListener('load', sync) }
  }, [dark, english])
  return <section className="orders-page page-width reveal-in subscription-page">
    <div className="orders-heading"><div><span className="section-kicker">CHATGPT</span><h1>{title}</h1></div></div>
    <div className="subscription-grid">
      <iframe ref={frame} title={title} />
    </div>
    <SubscriptionGuide english={english} />
  </section>
}
