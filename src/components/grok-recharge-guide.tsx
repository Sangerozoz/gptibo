import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, ExternalLink, LockKeyhole, Pause, Play, RotateCcw } from 'lucide-react'
import { ProductLogo } from './brand'
import { Button } from './ui/button'
import '@/styles/recharge-guide.css'
import '@/styles/grok-recharge-guide.css'

const GROK_STEPS = [
  {
    title: '登录 Grok',
    short: '登录',
    sub: '第 1 步',
    description: '打开 grok.com，登录你要充值的 Grok 账号。',
    address: 'grok.com',
    duration: 5200,
  },
  {
    title: '按 F12 打开 Cookies',
    short: 'F12',
    sub: 'Application → Cookies',
    description: '在 grok.com 页面按 F12（Mac 按 ⌘ + ⌥ + I），切换到 Application → Cookies → https://grok.com。',
    address: 'grok.com · DevTools / Application',
    duration: 6200,
  },
  {
    title: '复制 sso 的值',
    short: '复制',
    sub: 'eyJ0eXAi… 开头',
    description: '找到名称为 sso 的 Cookie，只复制它的 Value（eyJ0eXAi… 开头）。cf_clearance 和 x-userid 不用给。',
    address: 'Cookies / https://grok.com',
    duration: 6800,
  },
  {
    title: '兑换卡密并粘贴 sso',
    short: '提交',
    sub: '输入卡密后粘贴',
    description: '返回本站输入 Grok 直充卡密，在账号授权框中粘贴刚才复制的 sso 值，勾选确认后提交充值。',
    address: '本站 / 连接 Grok 账号',
    duration: 6200,
  },
  {
    title: '等待直充到账',
    short: '到账',
    sub: '订单页实时可查',
    description: '系统自动完成月付直充。可在「我的订单」查看进度，完成后刷新 grok.com 即可生效。',
    address: '本站 / 充值结果',
    duration: 5200,
  },
] as const

const SAMPLE_SSO = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJzZXNzaW9uX2lkIjoiZ3Jva19kZW1vIn0.K9xQ2m...'

function GrokScene({ step }: { step: number }) {
  if (step === 0) {
    return <div className="grg-scene grg-login">
      <div className="grg-login-card">
        <ProductLogo productId="grok" />
        <strong>登录你的 Grok 账号</strong>
        <p>请确保在当前浏览器已登录要充值的 grok.com 账号</p>
        <div className="grg-login-pill"><Check size={13} /><span>已登录 · alex@example.com</span></div>
      </div>
    </div>
  }
  if (step === 1 || step === 2) {
    return <div className="grg-scene grg-devtools" data-copying={step === 2}>
      <div className="grg-dt-tabs">
        <span>Elements</span>
        <span>Console</span>
        <span>Network</span>
        <span className="grg-dt-active">Application</span>
        <span className="grg-dt-kbd"><kbd>F12</kbd></span>
      </div>
      <div className="grg-dt-body">
        <div className="grg-dt-tree">
          <div className="grg-dt-group">Storage</div>
          <div className="grg-dt-folder">▾ Cookies</div>
          <div className="grg-dt-origin">https://grok.com</div>
        </div>
        <div className="grg-dt-table">
          <div className="grg-dt-row grg-dt-head"><span>Name</span><span>Value</span></div>
          <div className="grg-dt-row grg-dt-skip">
            <span>cf_clearance</span>
            <span>不用给</span>
          </div>
          <div className="grg-dt-row grg-dt-hit">
            <span><strong>sso</strong></span>
            <span className="grg-sso-val"><code>{SAMPLE_SSO}</code>{step === 2 && <span className="grg-copied-chip"><Copy size={11} />已复制</span>}</span>
          </div>
          <div className="grg-dt-row grg-dt-skip">
            <span>x-userid</span>
            <span>不用给</span>
          </div>
        </div>
      </div>
    </div>
  }
  if (step === 3) {
    return <div className="grg-scene grg-submit">
      <div className="grg-form-card">
        <div className="grg-form-plan"><span>卡密对应套餐：</span><strong>Grok Super 月付</strong></div>
        <div className="grg-form-label">Grok 账号授权</div>
        <div className="grg-form-box"><code>{SAMPLE_SSO}</code></div>
        <div className="grg-form-btn">检测账号并充值</div>
      </div>
    </div>
  }
  return <div className="grg-scene grg-done">
    <div className="grg-done-card">
      <div className="grg-done-icon"><Check size={24} /></div>
      <strong>充值已完成</strong>
      <p>Grok 月付订阅已到账，刷新 grok.com 即可使用</p>
    </div>
  </div>
}

export function GrokRechargeGuide() {
  const root = useRef<HTMLElement>(null)
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [visible, setVisible] = useState(false)
  const [foreground, setForeground] = useState(!document.hidden)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [elapsed, setElapsed] = useState(0)
  const running = playing && visible && foreground && !reduced

  const select = useCallback((index: number) => {
    setStep(index)
    setElapsed(0)
  }, [])

  useEffect(() => {
    const player = root.current?.querySelector('.rg-browser')
    if (!player) return
    const updateVisibility = () => {
      const rect = player.getBoundingClientRect()
      const overlap = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0))
      setVisible(overlap >= Math.min(rect.height, innerHeight) * .2)
    }
    const observer = new IntersectionObserver(updateVisibility, { threshold: [0, .2, 1] })
    observer.observe(player)
    window.addEventListener('scroll', updateVisibility, { passive: true })
    window.addEventListener('resize', updateVisibility)
    updateVisibility()
    const pref = matchMedia('(prefers-reduced-motion: reduce)')
    const onPref = () => setReduced(pref.matches)
    const onVis = () => setForeground(!document.hidden)
    pref.addEventListener('change', onPref)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', updateVisibility)
      window.removeEventListener('resize', updateVisibility)
      pref.removeEventListener('change', onPref)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  useEffect(() => {
    if (!running) return
    let last = performance.now()
    const timer = window.setInterval(() => {
      const now = performance.now()
      const delta = now - last
      last = now
      setElapsed(value => Math.min(value + delta, GROK_STEPS[step].duration))
    }, 100)
    return () => clearInterval(timer)
  }, [running, step])

  useEffect(() => {
    if (elapsed < GROK_STEPS[step].duration) return
    const frame = requestAnimationFrame(() => {
      if (step === GROK_STEPS.length - 1) setPlaying(false)
      else select(step + 1)
    })
    return () => cancelAnimationFrame(frame)
  }, [elapsed, step, select])

  const replay = () => { select(0); setPlaying(true) }
  const toggle = () => { if (step === GROK_STEPS.length - 1 && elapsed >= GROK_STEPS[step].duration) replay(); else setPlaying(v => !v) }

  return <section ref={root} id="how-it-works" className="recharge-guide page-width" aria-labelledby="grok-guide-title" data-running={running} data-reduced={reduced}>
    <header className="rg-heading">
      <div>
        <span className="section-kicker">从获取到到账</span>
        <h2 id="grok-guide-title">Grok 充值流程</h2>
        <p>在 grok.com 按 F12 复制 sso Cookie（eyJ0eXAi… 开头），再兑换卡密提交即可。</p>
      </div>
      <div className="rg-controls">
        {!reduced && <Button className="rg-play-toggle" variant="outline" size="icon" onClick={toggle} aria-label={playing ? '暂停流程动画' : '播放流程动画'}>{playing ? <Pause size={16} /> : <Play size={16} />}</Button>}
        <Button className="rg-replay-button" variant="ghost" onClick={replay} aria-label={reduced ? '回到第一步' : '重播'}><RotateCcw size={14} /><span>{reduced ? '回到开始' : '重播'}</span></Button>
      </div>
    </header>
    <div className="rg-layout">
      <ol className="rg-step-list" aria-label="Grok 充值步骤">
        {GROK_STEPS.map((item, index) => <li key={item.title}>
          <button onClick={() => select(index)} aria-current={step === index ? 'step' : undefined} className={step === index ? 'rg-active' : ''}>
            <span className="rg-step-number">{index < step ? <Check size={15} /> : `0${index + 1}`}</span>
            <span className="rg-step-label"><strong>{item.title}</strong><small>{item.sub}</small></span>
            <span className="rg-step-short">{item.short}</span>
            <ChevronRight size={14} className="rg-step-chevron" />
          </button>
        </li>)}
      </ol>
      <div className="rg-player">
        <div className="rg-browser">
          <div className="rg-browser-bar">
            <div className="rg-window-dots"><i /><i /><i /></div>
            <div className="rg-address"><LockKeyhole size={11} /><span key={step}>{GROK_STEPS[step].address}</span></div>
          </div>
          <div className="rg-scene-viewport grg-viewport" data-step={step}>
            <GrokScene key={step} step={step} />
          </div>
          <div className="rg-progress"><span style={{ width: `${elapsed / GROK_STEPS[step].duration * 100}%` } as CSSProperties} /></div>
        </div>
        <div className="rg-caption">
          <div key={step} className="rg-caption-copy" aria-live={playing && !reduced ? 'off' : 'polite'}>
            <span>0{step + 1} / 0{GROK_STEPS.length}</span>
            <h3>{GROK_STEPS[step].title}</h3>
            <p>{GROK_STEPS[step].description}</p>
          </div>
          <div className="rg-navigation">
            <Button variant="ghost" size="icon" disabled={step === 0} onClick={() => select(step - 1)} aria-label="上一步"><ChevronLeft size={18} /></Button>
            <Button variant="ghost" size="icon" disabled={step === GROK_STEPS.length - 1} onClick={() => select(step + 1)} aria-label="下一步"><ChevronRight size={18} /></Button>
          </div>
        </div>
        {step <= 2 && <a className="rg-external" href="https://grok.com" target="_blank" rel="noreferrer">打开 grok.com<ExternalLink size={13} /></a>}
      </div>
    </div>
    <p className="rg-scope">适用于 Grok Plus、Premium、Super、Ultra 月付直充。仅需 sso Cookie 值（eyJ0eXAi… 开头），cf_clearance 和 x-userid 不用提供。</p>
  </section>
}
