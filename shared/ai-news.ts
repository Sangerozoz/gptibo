export const newsInterval = 300_000
export type NewsItem = {
  title: string
  link: string
  published: number
  category: string
  summary: string
}
export type NewsFeed = { items: NewsItem[]; checked: number; stale?: boolean }
