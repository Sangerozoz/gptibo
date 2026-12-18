import {createRoot} from 'react-dom/client'
import './site.css'
import App from '@/App'
import {StorefrontI18nProvider} from '@/lib/storefront-i18n-provider'

try {
  if (localStorage.getItem('ymx-theme') === 'dark') document.documentElement.classList.add('dark')
} catch { /* default light */ }
createRoot(document.getElementById('root')!).render(<StorefrontI18nProvider><App /></StorefrontI18nProvider>)
