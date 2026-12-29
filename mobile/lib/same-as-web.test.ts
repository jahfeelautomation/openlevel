import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sinceText as webSince } from '../../src/lib/utils'
import { sinceText } from './format'
import * as webReview from '../../src/features/review/call-follow-up'
import * as webToday from '../../src/features/today/next-step'
import { MAIN, MORE, SETTINGS } from './menu'
import { comingUp, dueToday, nextStep, sourceLine, waitingLine } from './next-step'

const now = new Date('2026-12-28T15:00:00')
const day = (n: number, hour = 9) => new Date(2026, 11, 28 + n, hour).toISOString()
const task = (id: string, due_at: string | null, more = {}) =>
  ({ id, title: id, due_at, completed_at: null, assignee: null, created_at: day(-5), contact_id: 'c', contact_name: 'Sam', body: null, ...more }) as never
const visit = (id: string, starts_at: string, status = 'scheduled') => ({ id, title: id, starts_at, status }) as never

const tasks = [
  task('later', day(3)), task('none', null), task('late', day(-2)), task('today', day(0, 12)),
  task('theirs', day(-3), { assignee: 'other' }), task('mine', day(-1), { assignee: 'me' }), task('done', day(-4), { completed_at: day(-1) }),
]
const visits = [visit('far', day(9)), visit('soon', day(1)), visit('gone', day(-1)), visit('off', day(2), 'cancelled'), visit('missed', day(2), 'no_show'), visit('today', day(0, 17))]

describe('Today picks the same things as the website', () => {
  it('chooses the same next step', () => {
    expect((nextStep(tasks, 'me', now) as { id: string }).id).toBe('late')
    expect(nextStep(tasks, 'me', now)).toEqual(webToday.nextStep(tasks, 'me', now))
    expect(nextStep([], 'me', now)).toBeNull()
  })
  it('lists the same tasks that are due today or late', () => {
    expect(dueToday(tasks, 'me', now)).toEqual(webToday.dueToday(tasks, 'me', now))
    expect(dueToday(tasks, 'me', now)).toHaveLength(3)
  })
  it('lists the same bookings for the week', () => {
    expect(comingUp(visits, now)).toEqual(webToday.comingUp(visits, now))
    expect(comingUp(visits, now)).toHaveLength(2)
  })
  it('says what is waiting in the same words', () => {
    for (const [replies, calls] of [[0, 0], [1, 0], [2, 1], [0, 3]] as const)
      expect(waitingLine(replies, calls)).toBe(webReview.waitingLine(replies, calls))
    for (const source of ['call', 'messages']) {
      const item = { source, direction: 'inbound', called_at: day(0) }
      expect(sourceLine(item)).toBe(webReview.sourceLine(item))
    }
  })
})

it.each([...MAIN, ...MORE, SETTINGS])('the menu row $label opens a real screen', ({ path }) => {
  const file = path === '/' ? 'index' : path.slice(1)
  const base = join(__dirname, '../app/(app)', file)
  expect(existsSync(`${base}.tsx`) || existsSync(join(base, 'index.tsx'))).toBe(true)
})

it('says how long ago in the website words', () => {
  const now = new Date('2026-12-28T12:00:00Z')
  for (const minutes of [0, 1, 5, 59, 60, 61, 300, 1440, 1500, 9000]) {
    const at = new Date(+now - minutes * 60_000).toISOString()
    expect(sinceText(at, now)).toBe(webSince(at, now))
  }
})
