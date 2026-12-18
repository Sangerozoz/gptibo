import { useCallback, useEffect, useRef, useState } from 'react'
import type { CatalogPlan } from '@/lib/api'
import { PRODUCTS, UPCOMING_PRODUCTS, productPlans } from '@/lib/products'
import type { DirectStore } from '../shared/direct-store'

type Catalog = Pick<DirectStore, 'products' | 'categories'> & {plans: CatalogPlan[]}
const endpoint = 'https://opensun-catalog.sangerxo.workers.dev/catalog'
const unavailable = async () => { throw new Error('暂未开放购买') }
const site = {nameZh:'硅基生物', nameEn:'Silicon Life', logoUrl:null}
const empty: Catalog = {products:[], categories:[], plans:[]}

function validate(data: Catalog) {
  if (![data.plans,data.products,data.categories].every(Array.isArray)) throw Error()
  for (const product of PRODUCTS) {
    if (!data.products.some(p => p.id === product.id)) continue
    for (const plan of productPlans(product.id)) {
      const offer = data.plans.find(p => p.id === plan.id && p.product_id === product.id)
      if (!offer || ![0,1].includes(offer.enabled)) throw Error()
      const prices = product.id === 'codex-sms' ? [offer.smsPrices?.GB,offer.smsPrices?.MX] : [offer.price_cents]
      if (prices.some(n => !Number.isSafeInteger(n) || !n || n < 1)) throw Error()
    }
  }
  return data
}

export function useStore(page: string) {
  const [data,setData] = useState<Catalog>()
  const [error,setError] = useState('')
  const current = useRef<AbortController | null>(null)
  const refresh = useCallback(async () => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const timeout = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch(endpoint, {cache:'no-store',credentials:'omit',signal:controller.signal})
      if (!response.ok) throw Error()
      const result = validate(await response.json())
      if (current.current !== controller) return
      setData(result)
      setError('')
    } catch {
      if (current.current !== controller) return
      setData(undefined)
      setError('商品信息暂时无法更新，请稍后重试。')
    } finally {
      clearTimeout(timeout)
      if (current.current === controller) current.current = null
    }
  }, [])
  useEffect(() => {
    const reload = () => { if (!document.hidden && !current.current) void refresh() }
    reload()
    const timer = setInterval(reload,30000)
    document.addEventListener('visibilitychange',reload)
    window.addEventListener('focus',reload)
    window.addEventListener('online',reload)
    return () => {
      clearInterval(timer)
      current.current?.abort()
      current.current = null
      document.removeEventListener('visibilitychange',reload)
      window.removeEventListener('focus',reload)
      window.removeEventListener('online',reload)
    }
  },[page,refresh])
  const {products,categories,plans} = data ?? empty
  const listed = products.map(p => p.id)
  return {
    orders: [], catalog: plans, completedOrdersByProduct: {}, paymentMethods: [],
    productOrder: listed, hiddenProductIds: [...PRODUCTS,...UPCOMING_PRODUCTS].map(p => p.id).filter(id => !listed.includes(id)),
    directStore: {site,products,categories}, ready:!!data, catalogReady:!!data, busy:false,
    checkoutEnabled:false, testingEnabled:false, error, refresh,
    supportContacts:{wechat:'',qq:'',email:''}, create:unavailable, action:unavailable,
  }
}
