import { smsCountries, type SmsCountry } from '../../shared/sms-countries.ts'
export { smsCountries, smsCountryCodes, sellableSmsCountries, type SmsCountry } from '../../shared/sms-countries.ts'
export const defaultSmsCountry: SmsCountry = 'MX'

export function countryLabel(code?: SmsCountry) {
  const country = code && smsCountries[code]
  return country ? country.flag + ' ' + country.name : ''
}

export function smsPlanLabel(name: string, code?: SmsCountry) {
  if (!code || !smsCountries[code]) return name
  const suffix = ' · ' + smsCountries[code].name
  return (name.endsWith(suffix) ? name.slice(0, -suffix.length) : name) + ' · ' + countryLabel(code)
}
