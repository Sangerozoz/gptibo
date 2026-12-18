import { categories, products, plans } from './catalog.json'
import { PRODUCTS } from '@/lib/products'

const listed = products.map(p => p.id)
const unavailable = async () => { throw new Error('暂未开放购买') }
const store = {
  orders: [], catalog: plans, completedOrdersByProduct: {}, paymentMethods: [],
  productOrder: listed, hiddenProductIds: PRODUCTS.map(p => p.id).filter(id => !listed.includes(id)),
  directStore: { site: {nameZh:'硅基生物', nameEn:'Silicon Life'}, products, categories },
  ready:true, catalogReady:true, busy:false, checkoutEnabled:false, testingEnabled:false,
  supportContacts:{wechat:'',qq:'',email:''}, refresh:async () => {}, create:unavailable, action:unavailable,
}
export function useStore() { return store }
