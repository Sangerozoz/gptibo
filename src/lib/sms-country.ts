export const smsCountries = {
  MX: { name: '墨西哥', flag: '🇲🇽' },
  GB: { name: '英国', flag: '🇬🇧' },
} as const
export type SmsCountry = keyof typeof smsCountries
export const defaultSmsCountry: SmsCountry = 'MX'

export function countryLabel(code?: SmsCountry) {
  const country = code && smsCountries[code]
  return country ? country.flag + ' ' + country.name : ''
}

export function smsPlanLabel(name: string, code?: SmsCountry) {
  if (!code || !smsCountries[code]) return name
  return name.replace(/ · (英国|墨西哥)$/, '') + ' · ' + countryLabel(code)
}
