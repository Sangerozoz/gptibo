// Only card issuance and local simulation. No live supplier requests.
export const smsCountries = {
  MX: { name: '墨西哥', flag: '🇲🇽', dial: '+52' },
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
