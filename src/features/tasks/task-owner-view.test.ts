import { expect, test } from 'vitest'
import type { TeamMember } from '../../lib/api'
import { filterByOwner, ownerLine, priorityBadge } from './task-owner'

// Contract: workflows/task-owner/CONTEXT.md, rules 7 and 8.
const team = [{ id: 'op_al', name: 'Al Diaz' }, { id: 'op_me', name: 'Mia Sample' }] as TeamMember[]

test('Mine shows only the tasks I own, and nothing when nobody is signed in', () => {
  const tasks = [{ id: 'a', assignee: 'op_me' }, { id: 'b', assignee: 'op_al' }, { id: 'c', assignee: null }]
  expect(filterByOwner(tasks, 'mine', 'op_me').map((t) => t.id)).toEqual(['a'])
  expect(filterByOwner(tasks, 'all', 'op_me')).toHaveLength(3)
  expect(filterByOwner(tasks, 'mine', null)).toEqual([])
})

test('the task says who owns it and how urgent it is, in words', () => {
  expect(ownerLine('op_al', team, 'op_me')).toBe('Owner: Al Diaz')
  expect(ownerLine('op_me', team, 'op_me')).toBe('Owner: You')
  expect(ownerLine('op_gone', team, 'op_me')).toBe('Owner: Someone no longer on this team')
  expect(ownerLine(null, team, 'op_me')).toBeNull()
  expect(priorityBadge('high')?.label).toBe('High priority')
  expect(priorityBadge('low')?.label).toBe('Low priority')
  expect(priorityBadge('normal')).toBeNull()
})
