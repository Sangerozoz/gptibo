export const newsInterval = 300_000
export const newsRetentionMs = 7 * 24 * 60 * 60 * 1000
export type NewsItem = {
  title: string
  link: string
  original?: string
  image?: string
  avatar?: boolean
  published: number
  category: string
  summary: string
}
export type ResetKind = 'regular' | 'banked'
export type CodexResetEvent = {
  id: string
  announcedAt: number
  type: ResetKind
  text: string
  url?: string
}
export type CodexResetRadar = {
  avgIntervalDays: number
  scheduledAt?: number
  events: CodexResetEvent[]
}
export type NewsFeed = {
  items: NewsItem[]
  checked: number
  stale?: boolean
  resetRadar?: CodexResetRadar
}
