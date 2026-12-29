import { dayId } from './when'

/** The Social Planner's rules, the same as the website's (src/features/social/social-meta.ts). */
export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed'
export interface Target { accountId: string; platform: string | null; handle: string | null; status: string | null; detail: string | null }
export interface Post {
  id: string
  body: string
  media_url: string | null
  status: PostStatus
  scheduled_at: string | null
  published_at: string | null
  /** Why it did not go out, while status is 'failed'. */
  problem: string | null
  targets: Target[]
}
export interface Channel { id: string; platform: string; handle: string; connected: boolean }
export interface Planner { accounts: Channel[]; posts: Post[]; rollup: { draft: number; scheduled: number; published: number; accounts: number; connected: number } }

export const CHANNELS = [
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'google_business', label: 'Google Business' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'x', label: 'X' },
  { id: 'youtube', label: 'YouTube' },
]
export const channelLabel = (platform: string | null) => CHANNELS.find((c) => c.id === platform)?.label ?? 'Channel'

const LABELS: Record<PostStatus, string> = {
  draft: 'Draft', scheduled: 'Scheduled', publishing: 'Going out', published: 'Published', failed: 'Did not go out',
}
export const postLabel = (status: PostStatus) => LABELS[status]

/** The planner's groups: what needs a person, drafts, the calendar by day, then what went out, newest first. */
export function sections(posts: Post[]) {
  const by = (key: 'scheduled_at' | 'published_at') => (a: Post, b: Post) => (a[key] ?? '').localeCompare(b[key] ?? '')
  const days: { key: string; at: string; posts: Post[] }[] = []
  for (const p of posts.filter((x) => x.status === 'scheduled' && x.scheduled_at).sort(by('scheduled_at'))) {
    const at = p.scheduled_at as string
    const key = dayId(new Date(at))
    if (days.at(-1)?.key === key) days.at(-1)?.posts.push(p)
    else days.push({ key, at, posts: [p] })
  }
  return {
    stuck: posts.filter((p) => p.status === 'failed' || p.status === 'publishing'),
    drafts: posts.filter((p) => p.status === 'draft'),
    days,
    published: posts.filter((p) => p.status === 'published').sort((a, b) => by('published_at')(b, a)),
  }
}

/** What is still missing before a post can go out, or null when it is ready. */
export function sendBlock(body: string, channels: string[]): string | null {
  if (!body.trim()) return 'Write the post first.'
  return channels.length ? null : 'Pick at least one channel.'
}

export function scheduleBlock(body: string, channels: string[], when: Date | null, now: Date): string | null {
  const block = sendBlock(body, channels)
  if (block) return block
  if (!when) return 'Pick a day and time.'
  return when > now ? null : 'Pick a time that is still to come.'
}
