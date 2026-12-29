import { describe, expect, it } from 'vitest'
import * as web from '../../src/features/social/social-meta'
import { alertPath } from './alert-route'
import { CHANNELS, channelLabel, type Post, postLabel, scheduleBlock, sections } from './planner'

const now = new Date('2026-12-28T15:00:00')
const day = (n: number, hour = 9) => new Date(2026, 11, 28 + n, hour).toISOString()
const post = (id: string, status: Post['status'], more: Partial<Post> = {}): Post =>
  ({ id, status, body: id, media_url: null, scheduled_at: null, published_at: null, problem: null, targets: [], ...more })
const posts = [
  post('draft', 'draft'), post('late', 'scheduled', { scheduled_at: day(9) }), post('soon', 'scheduled', { scheduled_at: day(1) }),
  post('soon2', 'scheduled', { scheduled_at: day(1, 12) }), post('old', 'published', { published_at: day(-9) }),
  post('new', 'published', { published_at: day(-1) }), post('stuck', 'failed', { problem: 'no key' }), post('sending', 'publishing'),
]

describe('the Social Planner reads like the website', () => {
  it('names the same channels', () => {
    expect(CHANNELS.map((c) => c.id)).toEqual(web.ALL_PLATFORMS)
    for (const { id, label } of CHANNELS) expect(label).toBe(web.platformMeta(id).label)
    expect(channelLabel(null)).toBe('Channel')
  })
  it('uses the same words for where a post stands', () => {
    for (const p of posts) expect(postLabel(p.status)).toBe(web.statusBadge(p.status).label)
  })
  it('puts posts in the same groups, in the same order', () => {
    const ids = (list: { id: string }[]) => list.map((p) => p.id)
    const s = sections(posts)
    expect(ids(s.stuck)).toEqual(['stuck', 'sending'])
    expect(ids(s.stuck)).toEqual(ids(web.stuckPosts(posts as never)))
    expect(ids(s.drafts)).toEqual(ids(web.draftPosts(posts as never)))
    expect(ids(s.published)).toEqual(ids(web.publishedFirst(posts as never)))
    const days = web.groupPostsByDay(web.scheduledByDate(posts as never), 'scheduled_at')
    expect(s.days.map((d) => ids(d.posts))).toEqual([['soon', 'soon2'], ['late']])
    expect(s.days.map((d) => ids(d.posts))).toEqual(days.map((d) => ids(d.posts)))
  })
})

describe('scheduling a post', () => {
  it('needs words, a channel and a time still to come', () => {
    const later = new Date(day(1))
    expect(scheduleBlock(' ', ['a'], later, now)).toBe('Write the post first.')
    expect(scheduleBlock('Hi', [], later, now)).toBe('Pick at least one channel.')
    expect(scheduleBlock('Hi', ['a'], null, now)).toBe('Pick a day and time.')
    expect(scheduleBlock('Hi', ['a'], new Date(day(-1)), now)).toBe('Pick a time that is still to come.')
    expect(scheduleBlock('Hi', ['a'], later, now)).toBeNull()
  })
})

it('an alert about a post opens that post', () => {
  expect(alertPath({ screen: 'social', id: 'p1' })).toBe('/social/p1')
})
