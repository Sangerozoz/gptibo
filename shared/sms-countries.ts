// Only card issuance and local simulation. No live supplier requests.
export const smsCountries = {
  MX: { name: '墨西哥', flag: '🇲🇽', dial: '+52' },
  PL: { name: '波兰', flag: '🇵🇱', dial: '+48' },
  DK: { name: '丹麦', flag: '🇩🇰', dial: '+45' },
  GB: { name: '英国', flag: '🇬🇧', dial: '+44' },
  US: { name: '美国', flag: '🇺🇸', dial: '+1' },
  DE: { name: '德国', flag: '🇩🇪', dial: '+49' },
  FR: { name: '法国', flag: '🇫🇷', dial: '+33' },
  AU: { name: '澳大利亚', flag: '🇦🇺', dial: '+61' },
  ES: { name: '西班牙', flag: '🇪🇸', dial: '+34' },
  BR: { name: '巴西', flag: '🇧🇷', dial: '+55' },
  IN: { name: '印度', flag: '🇮🇳', dial: '+91' },
} as const
export type SmsCountry = keyof typeof smsCountries
export const smsCountryCodes = Object.keys(smsCountries) as SmsCountry[]
export const isSmsCountry = (value: unknown): value is SmsCountry =>
  typeof value === 'string' && Object.hasOwn(smsCountries, value)

// Supplier country slugs, shared so quote lookups and live purchases cannot
// drift apart.
export const supplierCountrySlugs = {
  MX: 'mexico',
  PL: 'poland',
  DK: 'denmark',
  GB: 'england',
  US: 'usa',
  DE: 'germany',
  FR: 'france',
  AU: 'australia',
  ES: 'spain',
  BR: 'brazil',
  IN: 'india',
} as const satisfies Record<SmsCountry, string>

// Countries a card may be issued for while SMS_CARD_ONLY is on. The operator
// picks the country when generating a card; the buyer gets whatever that card
// carries. Supplier routing lives in worker/redeem.ts.
//
// The supplier operator is pinned to virtual66, so a country is only sellable
// while that operator carries the product there. US, AU and IN are listed above
// but have no virtual66 offer, so issuing a card for them would only produce a
// card that can never reach a number.
export const sellableSmsCountries = ['MX', 'PL', 'DK', 'GB', 'DE', 'FR', 'ES', 'BR'] as const satisfies readonly SmsCountry[]
export type SellableSmsCountry = (typeof sellableSmsCountries)[number]
export const isSellableSmsCountry = (value: unknown): value is SellableSmsCountry =>
  typeof value === 'string' && (sellableSmsCountries as readonly string[]).includes(value)
