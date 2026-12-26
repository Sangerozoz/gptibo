import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { categoryLabel, productCopy } from '@/lib/direct-store-display'
import type { DirectStore } from '../../shared/direct-store'
import { normalizeProductOrder } from '../../shared/product-order'
import { XPremiumScene } from './x-premium'
import { MembershipScene } from './membership-scene'
import { EMAIL_PRODUCTS } from '../../shared/email-products'
import { useState, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight, CircleHelp, Clock3, LayoutGrid, Mail, ReceiptText, Search, Sparkles, Terminal } from 'lucide-react'
import { LaunchInterestDialog, type InterestProduct } from './launch-interest-dialog'
import { ProductMark } from './brand'
import { SubscriptionDeck } from './subscription-deck'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { UPCOMING_PRODUCTS } from '@/lib/products'
import { storefrontHref } from '@/lib/storefront-routing'
import { catalogSubscriptionPlans, catalogStartingPrice, formatCatalogPrice } from '@/lib/catalog-display'
import type { CatalogPlan } from '@/lib/api'
import '@/styles/storefront-home.css'

const categories = [
  { id: 'all', name: '全部商品', icon: LayoutGrid },
  { id: 'ai', name: 'AI 订阅', icon: Sparkles },
  { id: 'learning', name: '语言学习', icon: Sparkles },
  { id: 'mail', name: '邮箱账号', icon: Mail },
  { id: 'tool', name: '工具服务', icon: Terminal },
]

function CatalogSkeleton() {
  return <div className="store-featured store-catalog-skeleton" aria-hidden="true">
    {[0, 1, 2, 3].map(index => <div key={index} className="store-product store-skeleton-card">
      <span className="store-skeleton-title" /><span className="store-skeleton-spec" />
      <div className="store-skeleton-art"><span /></div>
      <div className="store-product-bottom"><span className="store-skeleton-price" /><span className="store-skeleton-action" /></div>
    </div>)}
  </div>
}

export function ProductCatalog({ onHelp, onOrders, onNavigate, offers, catalogReady, error, productOrder = [], hiddenProductIds = [], directStore }: { catalogReady: boolean; error?: string; productOrder?: readonly string[]; hiddenProductIds?: readonly string[]; directStore?: DirectStore; onHelp: () => void; onOrders: () => void; onNavigate: (page: string) => void; offers: CatalogPlan[] }) {
  const { t, locale } = useStorefrontI18n()
  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [interest, setInterest] = useState<InterestProduct>()
  const [interestOpen, setInterestOpen] = useState(false)
  const plans = catalogSubscriptionPlans(offers)
  const startingPrice = catalogStartingPrice(offers)
  const allCategories = directStore ? [{ id: 'all', name: t('全部商品'), icon: LayoutGrid }, ...categoryLabel(directStore.categories, locale).map(item => ({ id: item.id, name: item.name, icon: categories.find(category => category.id === item.id)?.icon ?? LayoutGrid }))] : categories.map(item => ({ ...item, name: t(item.name) }))
  const selectedCategory = allCategories.some(item => item.id === category) ? category : 'all'
  const metadata = (id: string) => directStore?.products.find(product => product.id === id)
  const copy = (id: string, fallbackName: string, fallbackDescription: string) => { const product = metadata(id); return product ? productCopy(product, locale) : { name: fallbackName, description: fallbackDescription } }
  const art = (id: string, fallback: ReactNode) => { const image = metadata(id)?.imageUrl; return image ? <div className="store-direct-image"><img src={image} alt="" loading="lazy" /></div> : fallback }
  const matches = (id: string, group: string, text: string) => {
    const item = metadata(id), itemCopy = item && productCopy(item, locale)
    return (selectedCategory === 'all' || selectedCategory === (item?.categoryId ?? group)) && `${text} ${itemCopy?.name ?? ''} ${itemCopy?.description ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())
  }
  const chatgptDirect = offers.some(p => p.product_id === 'chatgpt' && p.id.startsWith('zc-'))
  const chatgpt = matches('chatgpt', 'ai', 'ChatGPT Plus Pro')
  const gptCredits = matches('gpt-credits', 'ai', 'GPT Codex 积分 Credits 250 500 1000 2500 5000 25000')
  const grok = matches('grok', 'ai', 'Grok Plus Premium Super Ultra')
  const creditsOffers = offers.filter(p => p.product_id === 'gpt-credits')
  const creditsAvailable = creditsOffers.some(p => p.enabled)
  const grokOffers = offers.filter(p => p.product_id === 'grok')
  const grokAvailable = grokOffers.some(p => p.enabled)
  const gmail = matches('gmail', 'mail', 'Gmail 邮箱账号 email accounts 2FA')
  const upcoming = UPCOMING_PRODUCTS.filter(p => matches(p.id, 'ai', p.name))
  const memberships = Object.entries(EMAIL_PRODUCTS).filter(([, p]) => p.productId !== 'gmail' && matches(p.productId, p.productId === 'gemini' ? 'ai' : 'learning', p.name + (p.productId === 'duolingo' ? ' Duolingo' : '')))
  const xgift = matches('x-premium', 'tool', 'X Premium 推特 Twitter 会员赠送')
  const xOffers = offers.filter(p => p.product_id === 'x-premium')
  const xAvailable = xOffers.some(p => p.enabled)
  const xOffer = [...xOffers].sort((a, b) => Number(Boolean(b.enabled)) - Number(Boolean(a.enabled)) || a.price_cents - b.price_cents)[0]
  const sms = matches('codex-sms', 'tool', 'Codex 接码 SMS verification')
  const smsOffer = offers.find(offer => offer.product_id === 'codex-sms')
  const smsCopy = copy('codex-sms', t('Codex 接码'), t('按次服务'))
  const navigate = (event: MouseEvent<HTMLAnchorElement>, page: string) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault(); onNavigate(page)
  }
  const cards: { id: string; compact?: boolean; node: ReactNode }[] = [
    { id: "chatgpt", node: chatgpt && <article className="store-product"><div className="store-product-heading"><h3>{copy('chatgpt', 'ChatGPT', '').name}</h3>{offers.length > 0 && !plans.some(p => p.enabled) && <span>{t('暂停售卖')}</span>}</div><p className="store-spec">{copy('chatgpt', 'ChatGPT', t('自有账号直充 · Plus / Pro')).description}</p>{art('chatgpt', <SubscriptionDeck plans={plans} />)}<div className="store-product-bottom"><span className="store-starting-price">{chatgptDirect ? <small>{t('卡密兑换')}</small> : startingPrice === null ? <small>{t(offers.length ? '价格暂不可用' : '价格加载中')}</small> : <>¥{formatCatalogPrice(startingPrice)}<small>{t(' 起')}</small></>}</span><a className="store-action" href={storefrontHref('product/chatgpt')} onClick={e => navigate(e, 'product/chatgpt')}>{t(chatgptDirect ? '前往兑换' : '选择套餐')}</a></div></article> },
    { id: "gpt-credits", node: gptCredits && <article className="store-product"><div className="store-product-heading"><h3>{copy('gpt-credits', 'GPT / Codex 积分', '').name}</h3>{offers.length > 0 && !creditsAvailable && <span>{t('暂停售卖')}</span>}</div><p className="store-spec">{copy('gpt-credits', '', t('自有账号直充 · 250 – 25000 积分')).description}</p>{art('gpt-credits', <div className="store-symbol-art"><ProductMark productId="gpt-credits" /></div>)}<div className="store-product-bottom"><span className="store-starting-price"><small>{t('卡密兑换')}</small></span><a className="store-action" href={storefrontHref('product/gpt-credits')} onClick={e => navigate(e, 'product/gpt-credits')}>{t('前往兑换')}</a></div></article> },
    { id: "grok", node: grok && <article className="store-product"><div className="store-product-heading"><h3>{copy('grok', 'Grok', '').name}</h3>{offers.length > 0 && !grokAvailable && <span>{t('暂停售卖')}</span>}</div><p className="store-spec">{copy('grok', '', t('自有账号直充 · Plus / Premium / Super / Ultra 月付')).description}</p>{art('grok', <div className="store-symbol-art"><ProductMark productId="grok" /></div>)}<div className="store-product-bottom"><span className="store-starting-price"><small>{t('卡密兑换')}</small></span><a className="store-action" href={storefrontHref('product/grok')} onClick={e => navigate(e, 'product/grok')}>{t('前往兑换')}</a></div></article> },
    ...memberships.map(([id, product]) => { const offer = offers.find(p => p.id === id); const hidePrice = product.productId === 'gemini'; return { id: product.productId, node: <article key={id} className="store-product membership-product"><div className="store-product-heading"><h3>{copy(product.productId, product.productId === 'gemini' ? 'Gemini Pro' : t('多邻国'), '').name}</h3>{product.productId !== 'gemini' && <span>{t(product.duration + '会员')}</span>}</div><p className="store-spec">{copy(product.productId, '', t(product.label) + ' · ' + t('邮件交付')).description}</p>{art(product.productId, <MembershipScene productId={product.productId as 'gemini' | 'duolingo'} />)}<div className="store-product-bottom"><span className="store-starting-price">{hidePrice ? <small>{t(offer?.enabled ? '可兑换' : '暂未开放')}</small> : offer ? <>¥{formatCatalogPrice(offer.price_cents / 100)}<small> / {t(product.duration)}</small></> : <small>{t(offers.length ? '暂未开放' : '价格加载中')}</small>}</span><a className="store-action" href={storefrontHref('product/' + product.productId)} onClick={e => navigate(e, 'product/' + product.productId)}>{t(offer?.enabled ? '查看商品' : '查看详情')}</a></div></article> } }),
    { id: "x-premium", node: xgift && <article className="store-product membership-product x-product"><div className="store-product-heading"><h3>{copy('x-premium', 'X Premium', '').name}</h3><span>{t(offers.length > 0 && !xAvailable ? '暂停售卖' : '会员订阅')}</span></div><p className="store-spec">{copy('x-premium', '', t('3 / 6 个月 · 你的账号，继续精彩')).description}</p>{art('x-premium', <XPremiumScene />)}<div className="store-product-bottom"><span className="store-starting-price">{xOffer ? <>¥{formatCatalogPrice(xOffer.price_cents / 100)}<small>{t(' 起')}</small></> : <small>{t('价格加载中')}</small>}</span><a className="store-action" href={storefrontHref('product/x-premium')} onClick={e => navigate(e, 'product/x-premium')}>{t(xAvailable ? '选择套餐' : '查看详情')}</a></div></article> },
    { id: "gmail", node: gmail && <article className="store-product"><div className="store-product-heading"><h3>{copy('gmail', t('Gmail 账号'), '').name}</h3><span>{t('美国个人白号')}</span></div><p className="store-spec">{copy('gmail', '', t('带 2FA · 账号资料自动邮件交付')).description}</p>{art('gmail', <div className="store-mail-art" aria-hidden="true"><div className="store-envelope" /><span className="store-envelope-label"><Mail size={16} />Gmail</span></div>)}<div className="store-product-bottom"><span className="store-starting-price">{offers.find(p => p.id === 'gmail-account') ? <>¥{formatCatalogPrice(offers.find(p => p.id === 'gmail-account')!.price_cents / 100)}<small>{t(' / 个')}</small></> : <small>{t('价格加载中')}</small>}</span><a className="store-action" href={storefrontHref('product/gmail')} onClick={e => navigate(e, 'product/gmail')}>{t(offers.some(p => p.id === 'gmail-account' && p.enabled) ? '查看商品' : '查看详情')}</a></div></article> },
    ...upcoming.map(product => {
      const name = copy(product.id, product.name, '').name
      const open = () => { setInterest(product); setInterestOpen(true) }
      const compact = metadata(product.id)?.cardSize !== 'large'
      return { id: product.id, compact, node: compact
        ? <Button variant="ghost" className="store-compact" disabled={import.meta.env.MODE === 'showcase'} onClick={open}><ProductMark small productId={product.id} /><span><strong>{name}</strong><small>{t('待上架')}</small></span><ChevronRight size={16} /></Button>
        : <article className="store-product">
            <div className="store-product-heading"><h3>{name}</h3></div>
            <p className="store-spec">{copy(product.id, '', t('待上架')).description}</p>
            {art(product.id, <div className="store-symbol-art"><ProductMark productId={product.id} /></div>)}
            <div className="store-product-bottom"><span>{t('待上架')}</span><button className="store-action" hidden={import.meta.env.MODE === 'showcase'} onClick={open}>{t('提醒我')}</button></div>
          </article> }
    }),
    { id: 'codex-sms', node: sms && <article className="store-product">
      <div className="store-product-heading"><h3>{smsCopy.name}</h3>{smsOffer && !smsOffer.enabled && <span>{t('暂停售卖')}</span>}</div>
      <p className="store-spec">{smsCopy.description}</p>
      {art('codex-sms', <div className="store-symbol-art" aria-hidden="true">
        <ProductMark productId="codex-sms" /><span className="store-code-preview">••• •••</span>
      </div>)}
      <div className="store-product-bottom">
        <span className="store-starting-price"><small>{t('卡密兑换')}</small></span>
        <a className="store-action" href={storefrontHref('product/codex-sms')} onClick={e => navigate(e, 'product/codex-sms')}>{t(smsOffer?.enabled ? '立即兑换' : '查看详情')}</a>
      </div>
    </article> },
  ]
  const groups: typeof cards[] = []
  for (const id of normalizeProductOrder(productOrder)) {
    let card = cards.find(item => item.id === id)
    if (!card?.node || hiddenProductIds.includes(id)) continue
    const item = metadata(id)
    if (item?.cardSize === 'compact' && card.compact === undefined) {
      const page = 'product/' + id
      const details = productCopy(item, locale)
      const available = offers.some(offer => offer.product_id === id && offer.enabled)
      card = { id, compact: true, node: <a className="store-compact" href={storefrontHref(page)} onClick={e => navigate(e, page)}>
        <ProductMark small productId={id} />
        <span><strong>{details.name}</strong><small>{available ? details.description || t('查看商品') : t('暂停售卖')}</small></span>
        <ChevronRight size={16} />
      </a> }
    }
    const last = groups.at(-1)
    if (last && Boolean(last[0].compact) === Boolean(card.compact)) last.push(card)
    else groups.push([card])
  }
  const visibleCards = groups.flat()
  return <section id="catalog-products" className="store-home page-width" aria-label={t('商品目录')}>
    <aside className="store-sidebar" aria-label={t('商品分类')}>
      <span className="store-sidebar-label">{t('浏览商品')}</span>
      <div className="store-categories" role="group" aria-label={t('按品类筛选')}>{allCategories.map(({ id, name, icon: Icon }) => <Button key={id} variant="ghost" aria-pressed={selectedCategory === id} onClick={() => setCategory(id)}><Icon size={16} />{name}</Button>)}</div>
      <div className="store-sidebar-links"><Button variant="ghost" onClick={onOrders}><Clock3 size={16} />{t('继续我的订单')}</Button><Button variant="ghost" onClick={onHelp}><CircleHelp size={16} />{t('购买帮助')}</Button></div>
    </aside>
    <div className="store-content" aria-busy={!catalogReady && !error}>
      <div className="store-toolbar"><h2>{query ? t('搜索结果') : selectedCategory === 'all' ? t('全部服务') : allCategories.find(c => c.id === selectedCategory)?.name}</h2><label className="store-search"><Search size={15} /><Input aria-label={t('搜索商品')} placeholder={t('搜索商品')} value={query} onChange={e => setQuery(e.target.value)} /></label></div>
      {!catalogReady ? error ? <p className="store-empty" role="status">{t('商品暂时加载失败，请点击上方重试。')}</p> : <>
        <span className="sr-only" role="status">{t('正在加载商品')}</span><CatalogSkeleton />
      </> : <>
        {groups.map(group => <div key={group[0].id} className={(group[0].compact ? 'store-compact-grid' : 'store-featured') + ' store-product-group'}>
          {group.map(card => <div key={card.id} className="store-card-enter reveal-in" style={{ animationDelay: `${Math.min(visibleCards.indexOf(card), 6) * 40}ms` }}>
            {card.node}
          </div>)}
        </div>)}
        {!groups.length && <p className="store-empty" role="status">{t('没有找到相关商品，试试其他名称。')}</p>}
      </>}
      <p className="store-order-note"><ReceiptText size={15} />{t('付款、交付与售后，都可以在')}<button onClick={onOrders}>{t('「我的订单」')}</button>{t('中继续。')}</p>
    </div>
    {import.meta.env.MODE !== "showcase" && interest && <LaunchInterestDialog key={interest.id} product={interest} open={interestOpen} onOpenChange={setInterestOpen} />}
  </section>
}
