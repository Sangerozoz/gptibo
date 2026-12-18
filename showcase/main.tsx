import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ChevronRight, LayoutGrid, Moon, Search, Sparkles, Sun, Wallet} from 'lucide-react'
import './site.css'
import '@/App.css'
import '@/styles/storefront-home.css'
import {ShopBrand} from '@/components/shop-brand'
import {ProductMark} from '@/components/brand'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {RadioGroup, RadioGroupItem} from '@/components/ui/radio-group'

const products = [
  {id:'chatgpt',name:'ChatGPT',caption:'月度订阅 · Plus / Pro',unit:'月',options:[
    {name:'Plus',price:129,label:'新手必备'},
    {name:'Pro 5×',price:689,label:'进阶之选'},
    {name:'Pro 20×',price:1119,label:'大师玩家'},
  ]},
  {id:'codex-sms',name:'Codex 接码',caption:'英国 / 墨西哥 · 按次服务',unit:'次',options:[
    {name:'英国',price:5,label:'🇬🇧'}, {name:'墨西哥',price:6,label:'🇲🇽'},
  ]},
]

function Home(){
  const [q,search]=useState('')
  const [ai,setAi]=useState(false)
  const shown=products.filter(p=>(!ai || p.id==='chatgpt') && [p.name,p.caption,...p.options.map(o=>o.name)].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
  return <>
    <section className="store-intro page-width reveal-in store-intro-platform">
      <div className="store-intro-main"><h1>硅基生物 <span>AI 聚合平台</span></h1><p>让工具回归简单，让灵感自由生长。</p></div>
      <div className="store-intro-art" aria-hidden="true">
        {['lightning','pink-cap','rainbow','purple-cap','red-cap'].map(n=><img key={n} className={'store-intro-head store-intro-head-'+n.split('-')[0]} src={'/hero-heads/'+n+'.png'} alt="" width="658" height="658" />)}
      </div>
    </section>
    <section className="store-home page-width">
      <aside className="store-sidebar"><span className="store-sidebar-label">浏览商品</span>
        <div className="store-categories">
          <Button variant="ghost" aria-pressed={!ai} onClick={()=>{setAi(false);search('')}}><LayoutGrid/>全部商品</Button>
          <Button variant="ghost" aria-pressed={ai} onClick={()=>{setAi(true);search('')}}><Sparkles/>AI 订阅</Button>
        </div>
      </aside>
      <div className="store-content">
        <div className="store-toolbar"><h2>{q?'搜索结果':ai?'AI 订阅':'全部服务'}</h2><label className="store-search"><Search size={15}/><Input type="search" aria-label="搜索商品" placeholder="搜索商品" value={q} onChange={e=>search(e.target.value)}/></label></div>
        <div className="store-featured">{shown.map(p=><div key={p.id} className="store-card-enter reveal-in">
          <article className="store-product">
            <div className="store-product-heading"><h3>{p.name}</h3></div>
            <p className="store-spec">{p.caption}</p>
            {p.id==='chatgpt'? <div className="store-deck" aria-hidden="true">{p.options.map((o,i)=>
              <div className="store-tier" key={o.name} data-tier={i} data-copy-visible="true" style={{transform:'translate(-50%,-50%) translateX('+(i-1)*28+'%) rotate('+(i-1)*11+'deg)',zIndex:3-i}}>
                <div className="store-tier-face"><span className="store-tier-copy"><span className="store-tier-brand">ChatGPT</span><strong className="store-tier-name">{o.name}</strong></span><span className="store-tier-price">¥{o.price}<small>/ 月</small></span></div>
              </div>)}</div>:<div className="store-symbol-art"><ProductMark productId={p.id}/><span className="store-code-preview">••• •••</span></div>}
            <div className="store-product-bottom"><span className="store-starting-price">¥{p.options[0].price}<small> 起</small></span><a className="store-action" href={'/product/'+p.id}>查看套餐</a></div>
          </article>
        </div>)}</div>
        {!shown.length&&<p className="store-empty">没有找到相关商品</p>}
      </div>
    </section>
  </>
}

function Details({p}:{p:typeof products[number]}){
  const [selected,select]=useState(p.options[0].name)
  const current=p.options.find(o=>o.name===selected)!
  const sms=p.id==='codex-sms'
  const title=sms?'选择国家':'选择套餐'
  return <>
    <section className="detail-intro page-width reveal-in"><nav className="product-breadcrumb"><a href="/">全部商品</a><ChevronRight size={14}/><h1>{p.name}</h1></nav></section>
    <section className="purchase-workspace page-width reveal-in mb-12">
      <div className="product-area">
        <div className="product-topline"><span className="section-kicker">01 / {title}</span><span className="availability">待开放</span></div>
        <div className="product-heading"><ProductMark productId={p.id}/><div><h2>{p.name}</h2><p>{p.caption}</p></div></div>
        <div className="plan-label"><span>{title}</span><span>按{p.unit}计价</span></div>
        <RadioGroup aria-label={title} className={sms?'sms-countries':'plan-options'} value={selected} onValueChange={v=>{if(typeof v==='string')select(v)}}>
          {p.options.map(o=><label key={o.name} className={(sms?'':'plan-option ')+(selected===o.name?'is-selected':'')}>
            {sms?<><RadioGroupItem value={o.name} aria-label={o.name}/><span aria-hidden="true">{o.label}</span><strong>{o.name}</strong><div>¥{o.price.toFixed(2)} <small>/ 次</small></div></>:<>
              <div className="plan-option-top"><RadioGroupItem value={o.name} aria-label={o.name}/><span>{o.name}</span></div>
              <p>{o.label}</p><div className="plan-price"><span>¥</span><strong>{o.price}</strong><span>/ 月</span></div>
            </>}
          </label>)}
        </RadioGroup>
        <div className="product-bottom mt-6"><a href="/">返回全部商品</a></div>
      </div>
      <aside className="order-summary"><div className="summary-title"><h2>套餐详情</h2><Wallet size={18}/></div>
        <div className="summary-product"><ProductMark small productId={p.id}/><div><strong>{p.name} · {selected}</strong><p>{sms?'单次服务':'1 个月'}</p></div></div>
        <div className="summary-total"><div>参考价</div><div className="total-price"><small>¥</small>{current.price}<span>.00</span></div></div>
        <Button className="summary-cta" disabled>暂未开放购买</Button>
      </aside>
    </section>
  </>
}
function Site(){
  const [dark,toggle]=useState(false)
  const product=products.find(p=>location.pathname.replace(/\/$/,'')==='/product/'+p.id)
  return <div className="store-layout">
    <header className="site-header"><div className="header-inner">
      <a className="brand" href="/"><ShopBrand platform/></a>
      <Button variant="ghost" size="icon" aria-label="切换明暗模式" onClick={()=>{document.documentElement.classList.toggle('dark',!dark);toggle(!dark)}}>{dark?<Sun/>:<Moon/>}</Button>
    </div></header>
    <main id="main-content">{product?<Details p={product}/>:<Home/>}</main>
    <footer className="site-footer page-width"><div className="footer-top"><a className="brand footer-brand" href="/"><ShopBrand platform/></a><span>© 2026 硅基生物</span></div></footer>
  </div>
}
createRoot(document.getElementById('root')!).render(<Site/>)
