import { describe, expect, test } from 'vitest'
import { dueToday, nextStep } from './next-step'
import { pick, whoHas, withTeam } from './whose'

const team = [{ id: 'me', name: 'Zoe' }, { id: 'al', name: 'Al' }, { id: 'jo', name: null }]
const rows = [{ id: 'mine', in_charge: 'me' }, { id: 'als', in_charge: 'al' }, { id: 'nobodys', in_charge: null }]

describe('just me or my team', () => {
  test('just me is what I have and what nobody has', () => {
    expect(pick(rows, 'me', 'me').map((r) => r.id)).toEqual(['mine', 'nobodys'])
    expect(pick(rows, 'team', 'me')).toEqual(rows)
  })

  test('it says how many more a teammate has, and nothing when none', () => {
    expect(withTeam(rows, 'me', 'me')).toBe('1 more with your team')
    expect(withTeam(rows, 'team', 'me')).toBeNull()
    expect(withTeam(rows.slice(0, 1), 'me', 'me')).toBeNull()
  })

  test('only a teammate is named', () => {
    expect(rows.map((r) => whoHas(r.in_charge, team, 'me'))).toEqual([null, 'Al', null])
    expect(whoHas('jo', team, 'me')).toBe('A teammate')
  })
})

test('my team adds their tasks to the due list, but my next step stays mine', () => {
  const now = new Date('2027-01-20T12:00:00Z')
  const task = (id: string, due_at: string, assignee: string | null) =>
    ({ id, title: id, due_at, assignee, completed_at: null, created_at: '2027-01-01T00:00:00Z' }) as never
  const tasks = [task('theirs', '2027-01-10T12:00:00Z', 'al'), task('mine', '2027-01-12T12:00:00Z', 'me')]
  expect(dueToday(tasks, 'me', now).map((t) => t.id)).toEqual(['mine'])
  expect(dueToday(tasks, 'me', now, 'team').map((t) => t.id)).toEqual(['theirs', 'mine'])
  expect(nextStep(tasks, 'me', now)!.id).toBe('mine')
})
