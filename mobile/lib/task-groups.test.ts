import { describe, expect, it } from 'vitest'
import { taskGroups } from './task-groups'

const now = new Date(2026, 11, 27, 14, 0)
const task = (id: string, due: Date | null, more: object = {}) => ({
  id, due_at: due && due.toISOString(), completed_at: null, assignee: null as string | null, priority: 'normal', ...more,
})
const ids = (groups: { title: string; data: { id: string }[] }[]) => groups.map((g) => [g.title, g.data.map((t) => t.id)])

describe('taskGroups', () => {
  it('puts late work first, then today, then later, then work with no date', () => {
    const groups = taskGroups([
      task('none', null),
      task('later', new Date(2026, 11, 30, 9)),
      task('today', new Date(2026, 11, 27, 18)),
      task('late', new Date(2026, 11, 26, 9)),
    ], { now })
    expect(ids(groups)).toEqual([['Late', ['late']], ['Today', ['today']], ['Coming up', ['later']], ['No date', ['none']]])
  })

  it('counts a time earlier today as late', () => {
    expect(ids(taskGroups([task('a', new Date(2026, 11, 27, 9))], { now }))).toEqual([['Late', ['a']]])
  })

  it('orders each group by when it is due', () => {
    const groups = taskGroups([task('b', new Date(2026, 11, 31, 9)), task('a', new Date(2026, 11, 29, 9))], { now })
    expect(ids(groups)).toEqual([['Coming up', ['a', 'b']]])
  })

  it('puts high priority work first when nothing has a date', () => {
    const groups = taskGroups([task('a', null), task('b', null, { priority: 'high' })], { now })
    expect(ids(groups)).toEqual([['No date', ['b', 'a']]])
  })

  it('leaves finished work out unless asked, newest finished first', () => {
    const list = [
      task('open', null),
      task('old', null, { completed_at: new Date(2026, 11, 20).toISOString() }),
      task('new', null, { completed_at: new Date(2026, 11, 26).toISOString() }),
    ]
    expect(ids(taskGroups(list, { now }))).toEqual([['No date', ['open']]])
    expect(ids(taskGroups(list, { now, show: 'done' }))).toEqual([['Done', ['new', 'old']]])
  })

  it('can show one person their own work', () => {
    const list = [task('mine', null, { assignee: 'op1' }), task('theirs', null, { assignee: 'op2' }), task('nobody', null)]
    expect(ids(taskGroups(list, { now, onlyFor: 'op1' }))).toEqual([['No date', ['mine']]])
  })
})
