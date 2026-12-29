import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sinceText as webSince } from '../../src/lib/utils'
import { sinceText } from './format'
import * as webReview from '../../src/features/review/call-follow-up'
import { activityOf, nextActionOf } from '../../src/features/contacts/contact-workspace'
import * as webRecap from '../../src/features/contacts/recap'
import { quietText as webQuiet } from '../../src/features/opportunities/quiet'
import * as webToday from '../../src/features/today/next-step'
import * as webWhose from '../../src/features/today/whose'
import { MAIN, MORE, SETTINGS } from './menu'
import { recapNote, recapParts, sourceName, sourcePath } from './recap'
import { canGetReady } from './appointments'
import { canGetReady as webCanGetReady } from '../../src/features/calendars/appointment-meta'
import { quietText } from './deals'
import { activity } from './timeline'
import { comingUp, dueToday, nextForContact, nextStep, sourceLine, waitingLine } from './next-step'
import * as whose from './whose'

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
  it('splits just me and my team the same way, in the same words', () => {
    const rows = [{ in_charge: 'me' }, { in_charge: 'al' }, { in_charge: null }]
    const team = [{ id: 'me', name: 'Zoe' }, { id: 'al', name: 'Al' }]
    for (const choice of ['me', 'team'] as const) {
      expect(dueToday(tasks, 'me', now, choice)).toEqual(webToday.dueToday(tasks, 'me', now, choice))
      expect(whose.pick(rows, choice, 'me')).toEqual(webWhose.pick(rows, choice, 'me'))
      expect(whose.withTeam(rows, choice, 'me')).toBe(webWhose.withTeam(rows, choice, 'me'))
      expect(whose.WORDS[choice]).toEqual(webWhose.WORDS[choice])
    }
    expect(whose.pick(rows, 'me', 'me')).toHaveLength(2)
    expect(rows.map((r) => whose.whoHas(r.in_charge, team, 'me'))).toEqual(rows.map((r) => webWhose.whoHas(r.in_charge, team, 'me')))
    expect(whose.whoHas('al', team, 'me')).toBe('Al')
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

it('words the recap the way the website does', () => {
  const source = { kind: 'message' as const, id: 'm1', conversation_id: 'v1', label: 'Text', at: day(-9) }
  const lines = (['next', 'who', 'happened'] as const).map((part) => ({ part, text: part, sources: [source] }))
  expect(recapParts(lines)).toEqual(webRecap.recapParts(lines))
  for (const at of [day(-400), day(-9), null]) expect(sourceName({ ...source, at }, now)).toBe(webRecap.sourceName({ ...source, at }, now))
  for (const recap of [null, { lines, written_at: day(0), fresh: true }, { lines, written_at: day(0), fresh: false }, { lines: [], written_at: day(0), fresh: true }])
    expect(recapNote(recap)).toBe(webRecap.recapNote(recap))
})

it('picks the same next action for one contact as the website', () => {
  const task = (id: string, due_at: string | null, completed_at: string | null = null, created_at = day(-5)) => ({ id, due_at, completed_at, created_at })
  const lists = [
    [],
    [task('done', day(-1), day(0))],
    [task('later', day(3)), task('soon', day(1)), task('none', null), task('done', day(-1), day(0))],
    [task('young', null, null, day(-1)), task('old', null, null, day(-9))],
  ]
  expect(lists.map((list) => nextForContact(list)?.id ?? null)).toEqual([null, null, 'soon', 'old'])
  for (const list of lists) expect(nextForContact(list)).toEqual(nextActionOf(list as never))
})

it('shows one activity list, notes and events together, newest first, as the website does', () => {
  const event = { id: 'e1', contact_id: 'c', type: 'message', ref_table: 'messages', ref_id: 'm1', payload: { direction: 'inbound', channel: 'sms', body: 'Hi' }, occurred_at: day(-2), actor_type: 'contact' as const, actor_name: null, approved: false, approved_by_name: null }
  const notes = [{ id: 'n1', body: 'Newer', author: 'Alex', created_at: day(-1) }, { id: 'n2', body: 'Older', author: null, created_at: day(-3) }]
  const mine = activity('Sam', [event], notes).map((r) => [r.id, r.title, r.detail, r.who, r.at])
  expect(mine.map((r) => r[0])).toEqual(['n1', 'e1', 'n2'])
  expect(mine).toEqual(activityOf('Sam', [event], notes as never).map((r) => [r.id, r.title, r.detail, r.by, r.at]))
})

it('a recap source opens its own screen, or nothing when it is already on the page', () => {
  const path = (kind: string, id: string, more = {}) => sourcePath({ kind, id, label: '', at: null, ...more } as never)
  expect(path('message', 'm1', { conversation_id: 'v1' })).toBe('/conversation/v1')
  expect([path('deal', 'd1'), path('appointment', 'a1'), path('invoice', 'i1'), path('call', 'k1')]).toEqual(['/deal/d1', '/appointment/a1', '/payments/i1', '/calls'])
  expect([path('note', 'n1'), path('task', 't1'), path('details', 'details')]).toEqual([null, null, null])
})

it('away from the contact, a note, task or detail opens that contact', () => {
  const path = (kind: string) => sourcePath({ kind, id: 'x1', label: '', at: null, contact_id: 'c1' } as never)
  expect([path('note'), path('task'), path('details')]).toEqual(['/contact/c1', '/contact/c1', '/contact/c1'])
  expect([path('call'), path('deal')]).toEqual(['/calls', '/deal/x1'])
})

it('says how long a deal has been quiet in the website words', () => {
  for (const at of [null, day(-7, 9), day(-8, 20), day(-40)]) expect(quietText(at, now)).toBe(webQuiet(at, now))
  expect(quietText(day(-40), now)).toBe('No contact for 40 days')
})

it('says how long ago in the website words', () => {
  const now = new Date('2026-12-28T12:00:00Z')
  for (const minutes of [0, 1, 5, 59, 60, 61, 300, 1440, 1500, 9000]) {
    const at = new Date(+now - minutes * 60_000).toISOString()
    expect(sinceText(at, now)).toBe(webSince(at, now))
  }
})

it('offers to get ready for the same visits as the website', () => {
  const at = (h: number) => new Date(+now + h * 3_600_000).toISOString()
  const appt = (more: object) => ({ contact_id: 'c', status: 'scheduled', ends_at: at(1), ...more }) as never
  const cases: [object, boolean][] = [
    [{}, true], [{ status: 'confirmed' }, true], [{ ends_at: at(-1) }, false],
    [{ status: 'cancelled' }, false], [{ status: 'completed' }, false], [{ status: 'no_show' }, false], [{ contact_id: null }, false],
  ]
  for (const [more, want] of cases) {
    expect(canGetReady(appt(more), now)).toBe(want)
    expect(webCanGetReady(appt(more), now)).toBe(want)
  }
})
