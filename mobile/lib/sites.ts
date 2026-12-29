/** Sites & Funnels: the website's page types and rules (src/features/sites). */
import type { Content } from './capture'

export interface Page { name: string; path: string; type: string; content: Content & { body?: string } }

export const PAGE_TYPES = [
  { id: 'opt_in', label: 'Opt-in page' },
  { id: 'sales', label: 'Sales page' },
  { id: 'thank_you', label: 'Thank-you page' },
]

export const pageShows = (type: string) => ({
  subhead: type !== 'thank_you',
  body: type !== 'opt_in',
  cta: type !== 'thank_you',
  questions: type === 'opt_in',
})

/** Why a page can't be saved yet, or null. `taken` is the other pages' addresses. */
export function pageBlock(page: Page, taken: string[]): string | null {
  if (!page.name.trim()) return 'Give the page a name.'
  const path = page.path.replace(/^-+|-+$/g, '')
  if (!path) return 'Give the page a web address.'
  if (taken.includes(path)) return 'Another page here already uses that web address.'
  if (!pageShows(page.type).questions) return null
  const seen = new Set<string>()
  for (const q of page.content.fields ?? []) {
    if (!q.label?.trim()) return 'Every question needs some words.'
    if (seen.has(q.name)) return `Two questions are both called "${q.label}". Rename one, or an answer is lost.`
    seen.add(q.name)
  }
  return null
}

export function freePath(taken: string[]): string {
  let n = taken.length + 1
  while (taken.includes(`page-${n}`)) n++
  return `page-${n}`
}
