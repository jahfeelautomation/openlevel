import { describe, expect, it } from 'vitest'
import type { ContactTaskWithContact } from '../../lib/api'
import { dueToday, nextStep } from './next-step'

const now = new Date('2026-06-10T15:00:00.000Z')
function task(id: string, over: Partial<ContactTaskWithContact> = {}): ContactTaskWithContact {
  return {
    id,
    contact_id: 'c1',
    contact_name: 'Riley Stone',
    title: id,
    body: null,
    due_at: null,
    completed_at: null,
    assignee: null,
    created_at: '2026-06-01T12:00:00.000Z',
    updated_at: '2026-06-01T12:00:00.000Z',
    ...over,
  }
}

describe('the next step on Today', () => {
  it('picks the oldest overdue task before one due today', () => {
    const tasks = [
      task('today', { due_at: '2026-06-10T12:00:00.000Z' }),
      task('late', { due_at: '2026-06-08T12:00:00.000Z' }),
      task('later', { due_at: '2026-06-09T12:00:00.000Z' }),
    ]
    expect(nextStep(tasks, 'me', now)?.id).toBe('late')
  })

  it('never picks a done task or one owned by someone else', () => {
    const tasks = [
      task('done', { due_at: '2026-06-01T12:00:00.000Z', completed_at: '2026-06-02T12:00:00.000Z' }),
      task('theirs', { due_at: '2026-06-02T12:00:00.000Z', assignee: 'someone-else' }),
      task('mine', { due_at: '2026-06-10T12:00:00.000Z', assignee: 'me' }),
    ]
    expect(nextStep(tasks, 'me', now)?.id).toBe('mine')
    expect(nextStep(tasks.slice(0, 1), 'me', now)).toBeNull()
  })

  it('falls back to the soonest upcoming task, then one with no date, then nothing', () => {
    expect(
      nextStep([task('none'), task('soon', { due_at: '2026-06-12T12:00:00.000Z' })], 'me', now)?.id,
    ).toBe('soon')
    expect(nextStep([task('none')], 'me', now)?.id).toBe('none')
    expect(nextStep([], 'me', now)).toBeNull()
  })
})

describe('the Today list', () => {
  it('shows open tasks that are overdue or due today, mine or unowned, oldest first', () => {
    const tasks = [
      task('today', { due_at: '2026-06-10T12:00:00.000Z' }),
      task('tomorrow', { due_at: '2026-06-11T12:00:00.000Z' }),
      task('late', { due_at: '2026-06-08T12:00:00.000Z', assignee: 'me' }),
      task('theirs', { due_at: '2026-06-08T12:00:00.000Z', assignee: 'someone-else' }),
      task('done', { due_at: '2026-06-08T12:00:00.000Z', completed_at: '2026-06-09T12:00:00.000Z' }),
    ]
    expect(dueToday(tasks, 'me', now).map((t) => t.id)).toEqual(['late', 'today'])
  })
})
