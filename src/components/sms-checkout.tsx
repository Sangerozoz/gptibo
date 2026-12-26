import { SingleTest } from './single-test'

import { countryLabel, smsCountries, type SmsCountry } from '@/lib/sms-country'
import { CdkPayment } from './cdk-payment'
import { AsyncButton, PaymentConfirmed, RequestNotice } from './payment-feedback'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, LoaderCircle, Phone, RotateCcw, Search, TriangleAlert, X } from 'lucide-react'
import { CopyButton } from './copy-button'
import { Button } from '@/components/ui/button'
import { SuccessMark } from './brand'
import type { CheckoutProps } from './checkout'
import { orderLabel, type OrderAction } from '@/lib/demo-orders'

type DemoWindow = NonNullable<NonNullable<CheckoutProps['order']>['smsDemo']>

const format = (seconds: number) => [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
/** The swap window the server grants from order creation, in seconds. */
const SWAP_WINDOW = 600

function useClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])
  const left = (deadline: number) => Math.max(0, Math.ceil((deadline - now) / 1000))
  return left
}

function useRefreshAtExpiry(seconds: number, onUpdated: CheckoutProps['onUpdated']) {
  const refresh = useRef(onUpdated)
  useEffect(() => { refresh.current = onUpdated }, [onUpdated])
  useEffect(() => {
    if (seconds !== 0) return
    const first = window.setTimeout(() => refresh.current?.(), 100)
    const retry = window.setInterval(() => refresh.current?.(), 5000)
    return () => { window.clearTimeout(first); window.clearInterval(retry) }
  }, [seconds])
}

function ClaimWindow({ country, card, deadline, onUpdated, pendingAction, action }: Pick<CheckoutProps, 'onUpdated' | 'pendingAction'> & {
  country?: SmsCountry; card: boolean; deadline?: number; action: (action: OrderAction) => void
}) {
  const left = useClock()
  const seconds = deadline ? left(deadline) : Infinity
  useRefreshAtExpiry(seconds, onUpdated)
  if (!seconds) return <p role="status">领取已超时，正在确认订单状态…</p>
  return <>
    {country ? <div className="inline-confirm sms-claim-country" role="status">
      <strong><span aria-hidden="true">{smsCountries[country].flag}</span>{smsCountries[country].name}</strong>
      <span><Check size={14} aria-hidden="true" />{card ? '卡密已锁定' : '模拟付款成功'}</span>
    </div> : <PaymentConfirmed>{card ? '卡密已锁定' : '模拟付款成功'}</PaymentConfirmed>}
    <div className="result-body">
      <div className="result-icon"><Phone size={30} strokeWidth={1.5} /></div>
      <h3>{deadline ? <>首号预留剩余 <span role="timer">{format(seconds)}</span></> : '领取测试号码'}</h3>
      <p>{deadline && <>超时未领取将{card ? '退回卡密' : '登记模拟退款'}。<br /></>}首次取号开始计算整单时间，关闭页面不暂停。</p>
      <AsyncButton className="primary-action" loading={pendingAction === 'acquire-phone'} pendingLabel="正在获取测试手机号" onClick={() => action('acquire-phone')}>获取测试手机号 <ArrowRight /></AsyncButton>
    </div>
  </>
}

function NumberWindow({ paused, card, demo, action, onUpdated, pendingAction }: Pick<CheckoutProps, 'onUpdated' | 'pendingAction'> & {
  paused: boolean; card: boolean; demo: DemoWindow; action: (action: OrderAction) => void
}) {
  const left = useClock()
  const orderSeconds = left(demo.expiresAt)
  const phoneSeconds = demo.phoneExpiresAt ? left(demo.phoneExpiresAt) : null
  const seconds = Math.min(orderSeconds, phoneSeconds ?? Infinity)
  const cooldown = left(demo.nextSwapAt)
  useRefreshAtExpiry(seconds, onUpdated)
  const unavailable = !demo.remaining && demo.limitRemaining > 0
  if (!seconds) return <p role="status">正在确认到期状态…</p>
  return <>
    <div className="sms-demo-clock">
      <div>单号剩余<strong role="timer" aria-label="单号剩余">{phoneSeconds === null ? '已回收' : format(phoneSeconds)}</strong></div>
      <div>整单剩余<strong role="timer" aria-label="整单剩余">{format(orderSeconds)}</strong></div>
      <div>当前可换<strong>{demo.remaining} 次</strong></div>
    </div>
    {paused ? <p className="sms-query-description">卡密已停用，当前号码仍可接收验证码，不能换号。号码到期未收码将结束订单。</p> :
    <p className="sms-query-description">{unavailable ? '当前暂无换号额度，系统会自动刷新。' : phoneSeconds === null ? '旧号码已到期回收，请在整单到期前手动换号。' : demo.remaining ? '换号仅重置单号计时，不延长整单时间。单号到期自动回收，不自动换号。' : '这是最后一个号码。'}整单超时未收码将{card ? '退回卡密' : '登记模拟退款'}。</p>}
    {phoneSeconds !== null && <AsyncButton className="primary-action" loading={pendingAction === 'receive-demo'} pendingLabel="正在确认模拟结果" onClick={() => action('receive-demo')}><Check size={16} />模拟收到验证码</AsyncButton>}
    <AsyncButton variant="outline" className="primary-action sms-result-action" loading={pendingAction === 'replace-demo'} pendingLabel="正在更换号码" disabled={paused || !demo.remaining || cooldown > 0} onClick={() => action('replace-demo')}>
      <RotateCcw size={16} />{paused ? '不可换号' : unavailable ? '暂无换号额度' : !demo.remaining ? '换号次数已用完' : cooldown ? '更换号码（' + cooldown + ' 秒后）' : phoneSeconds === null ? '领取新号码' : '更换号码'}
    </AsyncButton>
  </>
}

export function SmsCheckout({ order, onUpdated, onOpenChange, onAction, onOrders, busy, pendingAction, error }: CheckoutProps) {
  const [outcome, setOutcome] = useState('success')
  const [optionsOpen, setOptionsOpen] = useState(false)
  const remaining=useClock()
  const swapLeft=remaining(order?.swapUntil??0)
  useRefreshAtExpiry(order?.cardPhase==='waiting'?swapLeft:1,onUpdated)
  const phase=order?.cardPhase, orderId=order?.id
  const tick=useRef(onAction)
  useEffect(()=>{tick.current=onAction},[onAction])
  useEffect(()=>{
    if(!orderId||!phase||!['waiting','ready','buying'].includes(phase))return
    const timer=setInterval(()=>tick.current(orderId,'check'),phase==='waiting'?6000:15000)
    return ()=>clearInterval(timer)
  },[phase,orderId])
  if (!order) return null
  if (order.trialPhase && (order.status==='session'||['cancelled','ended'].includes(order.trialPhase))) return <SingleTest key={order.id} order={order} onUpdated={onUpdated} />
  if (order.redemptionBlocked) return <div className="order-service-paused">本订单已由客服处理，无法再次兑换。<br />如有疑问，请联系支持。</div>
  const action = (value: OrderAction) => { if (busy) return; onAction(order.id, value) }
  if(phase){
    const swapWait=remaining(order.swapAt??0)
    const code=phase==='used'?order.cardCode:undefined
    const swapLabel=pendingAction==='replace-phone'?'正在换号…':!swapLeft?'换号时间已过':!order.swapsLeft?'换号次数已用完':swapWait?'换号码 · '+swapWait+' 秒':'换号码'
    // The dial code is shown separately and left out of the copied value, so a
    // paste into a verification form carries the number the buyer actually dials.
    const dial=order.smsCountry?smsCountries[order.smsCountry].dial:''
    const number=order.smsPhone?(dial&&order.smsPhone.startsWith(dial)?order.smsPhone.slice(dial.length):order.smsPhone):''
    return <div className="sms-checkout">
      {error && <p role="alert" className="copy-error">{error}</p>}
      {order.smsCountry && <div className="sms-live-country">{countryLabel(order.smsCountry)}</div>}
      {order.smsPhone && <div className="sms-live-phone">{dial && <span className="sms-live-dial">{dial}</span>}<strong>{number}</strong><CopyButton variant="secondary" size="default" value={number} label="复制号码"/></div>}
      {phase==='waiting' && <div className="sms-live-progress">
        <div className="sms-live-track" role="progressbar" aria-label="等待验证码剩余时间" aria-valuemin={0} aria-valuemax={SWAP_WINDOW} aria-valuenow={swapLeft}><span style={{width:Math.min(100,swapLeft/SWAP_WINDOW*100)+'%'}}/></div>
        <span role="timer" className="sms-live-clock">{format(swapLeft)}</span>
      </div>}
      {code && <div className="sms-live-code"><span>验证码</span><strong>{code}</strong><CopyButton iconOnly variant="ghost" value={code} label="复制验证码"/></div>}
      {phase==='used' && !code && <p className="sms-live-note">已超过 24 小时保留期。</p>}
      {phase==='ready' && <p className="sms-live-note">{order.issueError||'暂未取得号码，可重试或取消退回卡密。'}</p>}
      {phase==='buying' && <p className="sms-live-note">正在取号，请稍候…</p>}
      {phase==='review' && <p className="sms-live-note">供应商结果待核查，请联系商家并提供订单号 {order.id}。</p>}
      {phase==='returned' && <p className="sms-live-note">本次未收码，可用原卡密重新兑换。</p>}
      <div className="sms-live-actions">
        {phase==='waiting' && <Button size="lg" disabled={busy||!order.swapsLeft||!!swapWait||!swapLeft} onClick={()=>action('replace-phone')}>{swapLabel}</Button>}
        {phase==='ready' && <Button size="lg" disabled={busy} onClick={()=>action('acquire-phone')}>重新取号</Button>}
        {['ready','waiting'].includes(phase) && <Button size="lg" variant="outline" disabled={busy} onClick={()=>action('cancel-sms')}>取消订单</Button>}
        {phase==='used' && <Button size="lg" onClick={()=>onOpenChange(false)}>完成订单</Button>}
        {phase==='returned' && <Button size="lg" onClick={()=>onOpenChange(false)}>关闭</Button>}
      </div>
    </div>
  }
  const paused = order.smsCardStatus === 'disabled'
  const card = order.smsCardStatus === 'locked' || paused
  if (order.smsCardStatus === 'banned') return <div className="order-service-paused">卡密已永久封禁，接码订单已终止。</div>
  if (paused && !order.smsPhone) return <div className="order-service-paused">卡密已停用，无法获取新号码，订单仍按原时间到期。请联系商家。<Button variant="outline" className="mt-3" onClick={()=>onUpdated?.()}>刷新状态</Button></div>
  if (order.smsCardStatus === 'returned') return <div className="sms-checkout"><div className="result-body">
    <div className="result-icon warning"><TriangleAlert size={30} /></div>
    <h3>{order.status==='cancelled' ? '订单已取消' : '订单超时'}，卡密已退回</h3><p>{order.smsCardPaused ? '卡密退回时为停用状态，需商家重新启用后才能兑换。' : '重新下单时可使用原卡密。'}</p>
    <Button className="primary-action sms-result-action" onClick={() => onOpenChange(false)}>返回商品页</Button>
  </div></div>
  const claimExpired = order.smsClaimUntil && order.status === 'failed' && !order.smsDemo
  if (claimExpired || order.smsDemo?.expired) return <div className="sms-checkout"><div className="result-body">
    <div className="result-icon warning"><TriangleAlert size={30} /></div>
    <h3>{claimExpired ? '领取测试号码已超时' : '号码已超时回收'}</h3><p>{(order.price > 0 && (order.refundedCents ?? 0) >= Math.round(order.price * 100)) ? '模拟退款已完成。' : order.refundHold ? '模拟退款待处理。' : '售后审核已结束，退款详情请查看原订单。'}<br />本次测试没有实际扣款。</p>
    <Button className="primary-action sms-result-action" onClick={onOrders}>查看我的订单 <ArrowRight /></Button>
  </div></div>
  return <div className="sms-checkout">
    {order.smsPhone && (!order.smsDemo || order.status === 'session') && !['pending', 'cancelled'].includes(order.status) && <div className="sms-phone-panel"><div className="sms-phone-caption"><span><Phone size={14} />{order.smsCountry ? <strong className="text-sm text-foreground">{countryLabel(order.smsCountry)}</strong> : '本次手机号'}</span><span>测试号码</span></div><div className="sms-phone-value"><strong>{order.smsPhone}</strong><CopyButton iconOnly variant="ghost" value={order.smsPhone!} label="复制测试手机号" /></div><p>测试用号码，不能接收真实短信。</p></div>}
    {error && <p role="alert" className="copy-error">{error}</p>}
    {order.refundHold || (order.price > 0 && (order.refundedCents ?? 0) >= Math.round(order.price * 100)) ? <div className="order-service-paused">{order.refundHold ? '售后申请正在处理中，服务暂时暂停。' : '本订单已全额退款。'}<br />可以在下方查看售后进度。</div> : <fieldset disabled={busy} aria-busy={busy} className="checkout-body" style={{ minWidth: 0 }}>
      {order.status === 'pending' && <>
        <CdkPayment key={order.id} order={order} redeem={code => { if (!busy) onAction(order.id, 'pay', code) }} />
          <button className="text-button quiet centered" onClick={() => action('cancel')}>{pendingAction === 'cancel' ? '正在关闭订单…' : '暂不兑换，关闭此订单'}</button>
      </>}
      {order.status === 'session' && !order.smsPhone && !order.smsDemo && <ClaimWindow country={order.smsCountry} card={card} deadline={order.smsClaimUntil} action={action} onUpdated={onUpdated} pendingAction={pendingAction} />}
      {order.status === 'session' && order.smsDemo && <NumberWindow paused={paused} card={card} key={order.version} demo={order.smsDemo} action={action} onUpdated={onUpdated} pendingAction={pendingAction} />}
      {order.status === 'session' && order.smsPhone && !order.smsDemo && <>
        <p className="sms-query-description">手机号已保留在这笔订单中。点击「查询结果」查看短信状态与验证码。</p>
        <details className="sms-demo-options" open={optionsOpen} onToggle={event => setOptionsOpen(event.currentTarget.open)}><summary>测试场景</summary><label htmlFor="sms-outcome">接收结果</label><select id="sms-outcome" value={outcome} onChange={event => setOutcome(event.target.value)}><option value="success">收到验证码</option><option value="failed">接码超时</option></select></details>
        <AsyncButton className="primary-action" loading={pendingAction?.startsWith('submit-')} pendingLabel="正在发起查询" onClick={() => action(outcome === 'failed' ? 'submit-failed' : 'submit-success')}><Search size={16} />查询结果 <ArrowRight /></AsyncButton>
      </>}
      {card && order.mode==='demo' && order.status==='session' && order.smsPhone && order.smsDemo &&
        <div className="mt-4 grid gap-2 text-center">
          <Button type="button" variant="outline" className="text-destructive" disabled={busy} onClick={()=>action('cancel-sms')}>{pendingAction==='cancel-sms'?'正在取消…':'取消订单'}</Button>
          <p className="text-xs text-muted-foreground">取消后将封禁当前号码，{paused?'卡密仍保留停用状态。':'原卡密可再次兑换。'}</p>
        </div>}
      {card && order.status === 'session' && ['localhost','127.0.0.1'].includes(location.hostname) &&
        <Button type="button" variant="ghost" className="mt-3" onClick={() => action('expire-demo')}>模拟整单超时并退回卡密</Button>}
      {order.status === 'processing' && <div className="result-body" role="status"><div className="result-icon"><LoaderCircle className="processing-spinner" size={34} strokeWidth={1.5} /></div><h3>正在查询短信结果</h3><p>你可以关闭窗口，稍后从订单查看。<br />测试结果约 5 秒返回。</p><div className="processing-track"><span /></div><Button variant="outline" className="primary-action sms-result-action" onClick={onOrders}>查看我的订单</Button></div>}
      {order.status === 'success' && <div className="result-body"><SuccessMark /><h3>测试验证码</h3><p>{order.smsCardStatus === 'used' && '卡密已核销。'}测试用结果，不能用于真实验证。</p><div className="sms-code" aria-label="测试验证码 123456">123456</div><CopyButton variant="outline" className="primary-action" value="123456" label="复制测试验证码" /><Button className="primary-action sms-result-action" onClick={onOrders}>查看我的订单 <ArrowRight /></Button></div>}
      {order.status === 'failed' && <div className="result-body"><div className="result-icon warning"><TriangleAlert size={30} /></div><h3>暂未收到验证码</h3><p>当前测试场景为短信等待超时。<br />可使用本次测试号码重新查询，无需重复付款。</p><AsyncButton className="primary-action" loading={pendingAction === 'retry'} pendingLabel="正在恢复查询" onClick={() => action('retry')}><RotateCcw size={16} />返回查询</AsyncButton></div>}
      {order.status === 'cancelled' && <div className="result-body"><div className="result-icon"><X size={30} /></div><h3>订单已关闭</h3><p>没有产生实际扣款。</p><Button variant="outline" className="primary-action" onClick={() => onOpenChange(false)}>返回商品详情</Button></div>}
    </fieldset>}
      <div className="checkout-action-feedback">{busy && <RequestNotice key={pendingAction} label={pendingAction === 'pay' ? '正在兑换 CDK，请勿重复提交。' : pendingAction === 'acquire-phone' ? '正在获取本次测试号码，完成后自动显示。' : '正在保存操作，完成后自动继续。'} />}</div>
      <span className="sr-only" role="status">{orderLabel(order)}</span>
    </div>
}
