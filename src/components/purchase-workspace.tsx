import { useState } from 'react'
import { api, errorMessage } from '@/lib/api'
import { countryLabel, smsCountries, smsCountryCodes } from '@/lib/sms-country'
import { SmsCodeForm } from './cdk-payment'
import { MembershipScene } from './membership-scene'
import { ArrowDown, ArrowRight, Check, ChevronRight, CircleHelp, LockKeyhole, ShieldCheck, UserRound, Wallet } from 'lucide-react'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'
import { ProductMark } from './brand'
import type { PRODUCTS, productPlans } from '@/lib/products'
import type { PlanId } from '@/lib/demo-orders'
import type { useStore } from '@/lib/use-store'

export type PurchasePlan = Omit<ReturnType<typeof productPlans>[number], 'price' | 'name'> & { name: string; price: number; enabled: boolean; displayLabel: string }
type Props = {
  onRedeem?: (code: string) => void
  product: Pick<typeof PRODUCTS[number], 'id'> & { name: string; tagline: string; badge: string; pitch: string; quantity: string; unit: string; method: string }; plans: PurchasePlan[]; plan: PurchasePlan; selected: PlanId
  store: Pick<ReturnType<typeof useStore>, 'busy' | 'ready' | 'checkoutEnabled'> & Partial<Pick<ReturnType<typeof useStore>, 'catalog' | 'testingEnabled'>>
  setSelected: (id: PlanId) => void; beginPurchase: () => void; help: () => void; onGuide: () => void
}

export function PurchaseWorkspace({ onRedeem, product, plans, plan, selected, store, setSelected, beginPurchase, help, onGuide }: Props) {
  const [dcVerifying, setDcVerifying] = useState(false)
  const [dcError, setDcError] = useState('')
  const isXGift = product.id === 'x-premium'
  const isGmail = product.id === 'gmail'
  const isEmail = product.id === 'gemini' || product.id === 'duolingo' || isGmail
  const isDcPlan = plan.id.startsWith('zc-')
  const purchaseNote = store.catalog?.find(p => p.id === plan.id)?.purchase_note
  async function verifyAndRedeemDc(code: string) {
    if (!onRedeem) return false
    setDcVerifying(true)
    setDcError('')
    try {
      await api<{ ok: true; plan: string; planName: string }>('/api/dc-cards/verify', { code })
      onRedeem(code)
      return true
    } catch (err) {
      setDcError(errorMessage(err))
      return false
    } finally {
      setDcVerifying(false)
    }
  }
  if (isDcPlan) {
    const dcPlans = plans.filter(p => p.id.startsWith('zc-'))
    const anyEnabled = dcPlans.some(p => p.enabled)
    const available = onRedeem && anyEnabled && store.checkoutEnabled
    return <section className="purchase-workspace page-width reveal-in delay-1" aria-label="直充卡密兑换" id="subscriptions">
      <div className="product-area">
        <div className="product-topline"><span className="section-kicker">01 / 支持套餐</span><span className="availability"><span />{!anyEnabled ? '暂停兑换' : store.checkoutEnabled ? '可兑换' : '待开放'}</span></div>
        <div className="product-heading"><ProductMark productId={product.id} /><div><h2>{product.name}</h2><p>{product.tagline}</p></div></div>
        <div className="product-pitch"><h3>输入卡密，自动匹配对应套餐</h3><p>本站不直接售卖。粘贴已获取的卡密兑换，系统会自动识别该卡密对应的套餐并引导提交账号完成直充。</p></div>
        <div className="plan-label"><span>支持兑换的套餐类型</span><span>以卡密绑定档位为准</span></div>
        <div className="plan-options subscription-plans dc-plan-list" role="list" aria-label="支持兑换的套餐">
          {dcPlans.map(p => <div key={p.id} role="listitem" className="plan-option">
            <div className="plan-option-top"><span>{p.name}</span>{!p.enabled && <Badge variant="outline" className="renewal-badge">暂停兑换</Badge>}</div>
            <p>{p.enabled ? p.description : '暂停兑换'}</p>
          </div>)}
        </div>
        <div className="product-bottom"><ShieldCheck size={15} /><span>自有账号直充</span><span className="dot-separator">·</span><span>订单进度可查</span><button className="text-button" onClick={help}>兑换须知 <ChevronRight size={13} /></button></div>
      </div>
      <aside className="order-summary" aria-label="卡密兑换">
        <div className="summary-title"><h2>卡密兑换</h2><LockKeyhole size={18} /></div>
        <div className="my-6"><SmsCodeForm fieldLabel="直充卡密" placeholder="请输入直充卡密" error={dcError} onClearError={() => setDcError('')} hint="输入卡密点击兑换，先校验有效性再填写邮箱。" redeem={verifyAndRedeemDc} disabled={!available || dcVerifying || store.busy || !store.ready} label={dcVerifying ? '正在校验卡密…' : !store.ready ? '正在读取商品' : !anyEnabled ? '暂停兑换' : !available ? '暂未开放兑换' : '立即兑换'} /></div>
        <div className="summary-footnote"><CircleHelp size={15} /><p>第一次使用？<button onClick={help}>查看兑换须知</button></p><ArrowDown size={14} /></div>
      </aside>
    </section>
  }
  if (product.id === 'codex-sms') {
    const {singleTest,trialClosed,cardOnly}=store.catalog?.find(p=>p.id===plan.id) ?? {}
    const rules = store.catalog?.find(p => p.id === plan.id)?.smsRules
    const available = onRedeem && plan.enabled && store.checkoutEnabled && (cardOnly || store.testingEnabled && rules && ['localhost','127.0.0.1'].includes(location.hostname))
    return <section className="purchase-workspace page-width reveal-in delay-1" aria-label="接码卡密兑换" id="subscriptions">
      <div className="product-area">
        <div className="product-heading"><ProductMark productId={product.id} /><div><h2>{product.name}</h2><p>单次短信接码</p></div></div>
        <div className="product-pitch"><h3>一次接码，清楚明了。</h3><p>{singleTest ? '输入卡密后自动匹配国家，验卡通过后手动取号。' : '输入卡密后自动匹配国家，在订单中获取手机号和验证码。'}</p></div>
        <div className="plan-label"><span>{singleTest ? '卡密国家' : '支持国家'}</span><span>无需手动选择</span></div>
        <div className="sms-countries">
          {smsCountryCodes.slice(0,-1).map(code => <div key={code}><strong>{countryLabel(code)}</strong></div>)}
          <div className="sms-flag-row" role="img" aria-label={'更多国家，'+smsCountryCodes.map(code=>smsCountries[code].name).join('、')} title={smsCountryCodes.map(code=>smsCountries[code].name).join('、')}>
            <strong>更多</strong>
            {(['FR','DE','US','BR','IN'] as const).map(code=><span key={code} aria-hidden="true">{smsCountries[code].flag}</span>)}
          </div>
        </div>
        {!singleTest && rules && <div className="plan-features"><span><Check size={14} />单号 {rules.phoneMinutes} 分钟</span><span><Check size={14} />整单 {rules.minutes} 分钟</span><span><Check size={14} />最多换号 {rules.swaps} 次</span></div>}
        <div className="product-bottom"><ShieldCheck size={15} /><span>订单进度可查</span><button className="text-button" onClick={help}>兑换须知 <ChevronRight size={13} /></button></div>
      </div>
      <aside className="order-summary" aria-label="卡密兑换">
        <div className="summary-title"><h2>卡密兑换</h2><LockKeyhole size={18} /></div>
        <div className="my-6">{trialClosed ? <ReturnedCardForm /> : <SmsCodeForm hint={cardOnly?'确认兑换后自动取号，未收码可换号，收到验证码后核销。':undefined} singleTest={singleTest||cardOnly} redeem={onRedeem ?? (() => {})} disabled={!available || store.busy || !store.ready} label={!store.ready ? '正在读取商品' : !plan.enabled ? '暂停兑换' : !available ? '暂未开放兑换' : '立即兑换'} />}</div>
        <div className="summary-footnote"><CircleHelp size={15} /><p>第一次使用？<button onClick={singleTest||cardOnly?help:onGuide}>{singleTest||cardOnly?'查看兑换须知':'看看如何接码'}</button></p><ArrowDown size={14} /></div>
      </aside>
    </section>
  }
  return (<section className="purchase-workspace page-width reveal-in delay-1" aria-label={product.name + ' 套餐选择'} id="subscriptions">
          <div className="product-area">
            <div className="product-topline"><span className="section-kicker">01 / 选择套餐</span><span className="availability"><span />{!plan.enabled ? '暂停售卖' : store.checkoutEnabled ? '可购买' : '待开放'}</span></div>
            <div className="product-heading"><ProductMark productId={product.id} /><div><h2>{product.name}</h2><p>{product.tagline}</p></div><Badge variant="outline" className="personal-badge"><UserRound size={12} />{product.badge}</Badge></div>
            <div className="product-pitch"><h3 key={selected} className="state-enter">{plan.subtitle}</h3><p>{plan.renewalOnly ? '本套餐仅支持已有订阅续费，暂不支持新开。' : product.pitch}</p></div>
            {isEmail && !isGmail && <MembershipScene productId={product.id as 'gemini' | 'duolingo'} />}
            <div className="plan-label"><span>选择适合你的计划</span><span>{isXGift ? '一次购买' : isEmail ? '一次购买 · ' + product.quantity : '按月订阅'}</span></div>
            { <RadioGroup value={plan.id} onValueChange={v => setSelected(v as PlanId)} className={`plan-options ${plans.length === 1 ? 'single-plan' : 'subscription-plans'}`} aria-label="商品套餐">
              {plans.map(p => <label key={p.id} className={`plan-option ${plan.id === p.id ? 'is-selected' : ''}`}><div className="plan-option-top"><RadioGroupItem value={p.id} disabled={!p.enabled} id={`plan-${p.id}`} aria-label={`${product.name} ${p.name}${p.renewalOnly ? '，仅续费' : ''}`} /><span>{p.name}</span>{p.renewalOnly && <Badge variant="outline" className="renewal-badge">仅续费</Badge>}{p.displayLabel && <span className="recommend-label">{p.displayLabel}</span>}</div><p>{p.enabled ? p.description : '暂停售卖'}</p>{product.id !== 'gemini' && <div className="plan-price"><span>¥</span><strong>{p.price}</strong><span>/ {product.unit}</span></div>}</label>)}
            </RadioGroup>}
            <div className="plan-features" key={`features-${selected}`}>{plan.features.map(text => <span key={text}><Check size={14} />{text}</span>)}</div>
            {isEmail && purchaseNote && <p className="membership-purchase-note">{purchaseNote}</p>}{isXGift && <p className="membership-purchase-note">通过 X 官方赠送方式开通，付款前请核对用户名。</p>}<div className="product-bottom"><ShieldCheck size={15} /><span>{isXGift ? '无需提供密码' : isGmail ? '付款后自动邮件发货' : isEmail ? '人工处理 · 邮件发货' : plan.renewalOnly ? '仅限已有订阅续费' : '自有账号开通'}</span><span className="dot-separator">·</span><span>订单进度可查</span><button className="text-button" onClick={help}>购买须知 <ChevronRight size={13} /></button></div>
          </div>
          <aside className="order-summary" aria-label="订单摘要"><div className="summary-title"><h2>你的订单</h2><Wallet size={18} /></div><div className="summary-product"><ProductMark small productId={product.id} /><div><strong>{product.name} <span key={selected} className="state-enter inline-block">{plan.name}</span></strong><p>{isXGift ? product.method : isEmail ? product.method : plan.renewalOnly ? '仅续费 · 不支持新开' : '为自己的账号开通'}</p></div></div><dl className="summary-details"><div><dt>{isGmail ? '账号数量' : '订阅周期'}</dt><dd>{isXGift ? plan.id === 'x-premium-3m' ? '3 个月' : '6 个月' : product.quantity}</dd></div><div><dt>服务方式</dt><dd>{plan.renewalOnly ? '订阅续费' : product.method}</dd></div><div><dt>支付方式</dt><dd>{import.meta.env.MODE === 'showcase' ? 'CDK 兑换' : store.testingEnabled ? 'CDK 兑换' : '在线支付'}</dd></div></dl>{product.id !== 'gemini' && <div className="summary-total"><div><span>合计</span><span className="price-caption">{isXGift ? '一次购买' : isEmail ? '一次购买 · ' + product.quantity : '按月订阅'}</span></div><div className="total-price" key={selected}><small>¥</small>{Math.floor(plan.price)}<span>.{plan.price.toFixed(2).split('.')[1]}</span></div></div>}<Button className="primary-action summary-cta" disabled={store.busy || !store.ready || !plan.enabled || !store.checkoutEnabled} onClick={beginPurchase}>{!store.ready ? '正在读取商品' : !plan.enabled ? '暂停售卖' : !store.checkoutEnabled ? '暂未开放购买' : plan.renewalOnly ? '立即续费' : '立即购买'} <ArrowRight size={17} /></Button><p className="summary-note"><LockKeyhole size={12} />{import.meta.env.MODE === 'showcase' ? '仅供浏览，暂不收款' : store.testingEnabled ? 'CDK 兑换 · 订单进度可查' : store.checkoutEnabled ? '在线付款 · 订单进度可查' : '开放购买后可在线付款'}</p>
            {isXGift ? <div className="summary-footnote"><CircleHelp size={15} /><p>核对账号后再付款，<button onClick={onGuide}>查看充值步骤</button></p></div> : isEmail ? <div className="summary-footnote"><CircleHelp size={15} /><p>付款后请留意收件箱与垃圾邮件，<button onClick={onGuide}>查看交付步骤</button></p></div>
              : <button type="button" className="summary-footnote summary-guide-entry" onClick={onGuide}><span className="summary-guide-signal" aria-hidden="true"><CircleHelp size={15} /></span><span className="summary-guide-copy"><span>第一次使用？</span><strong>观看充值流程动画</strong></span><ArrowDown size={14} aria-hidden="true" /></button>}
          </aside>
        </section>
  )
}

function ReturnedCardForm() {
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  async function verify(cdk:string) {
    setBusy(true)
    setMessage('')
    try {
      const {orderId}=await api<{orderId:string}>('/api/admin/sms-cards',{action:'verify-returned',cdk})
      setMessage('墨西哥 · 使用中，尚未核销。原订单 '+orderId)
    }catch(error){setMessage(errorMessage(error))}
    finally{setBusy(false)}
  }
  return <>
    <SmsCodeForm singleTest disabled={busy} label={busy?'正在验证…':'验证卡密'} redeem={verify} hint="订单已结束，请查看订单详情。"/>
    {message && <p role="status" className="mt-4 break-all">{message}</p>}
  </>
}
