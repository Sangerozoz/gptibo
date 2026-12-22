export const newsInterval = 300_000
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
export type NewsFeed = { items: NewsItem[]; checked: number; stale?: boolean }
