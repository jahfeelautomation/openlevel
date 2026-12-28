import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api'
import { changeMany, changeWarning, resultLine, toggleShown } from './bulk-contacts'

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`)

describe('toggleShown', () => {
  it('picks everyone on screen and keeps people picked under another search', () => {
    expect([...toggleShown(new Set(['x']), ['a', 'b'])].sort()).toEqual(['a', 'b', 'x'])
  })

  it('lets go of only the people on screen when all of them are picked', () => {
    expect([...toggleShown(new Set(['a', 'b', 'x']), ['a', 'b'])]).toEqual(['x'])
  })
})

describe('changeMany', () => {
  it('sends 500 people at a time and adds up what happened', async () => {
    const send = vi.fn(async (some: string[]) => ({ changed: some.length - 1, unchanged: 1, missing: 0 }))
    const done = await changeMany(ids(1_100), send)
    expect(send.mock.calls.map(([some]) => some.length)).toEqual([500, 500, 100])
    expect(done).toEqual({ changed: 1_097, unchanged: 3, missing: 0, left: [] })
  })

  it('stops at a problem and says who is still to do', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ changed: 500, unchanged: 0, missing: 0 })
      .mockRejectedValueOnce(new ApiError(500, 'The server had a problem.'))
    const done = await changeMany(ids(1_100), send)
    expect(done).toMatchObject({ changed: 500, problem: 'The server had a problem.' })
    expect(done.left).toHaveLength(600)
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('changeWarning', () => {
  it('says a new tag can start automations', () => {
    expect(changeWarning({ action: 'tag', tag: 'vip' }, 3)).toBe(
      'Add the tag "vip" to 3 people? Any automation that starts with this tag will run for each person who gets it.',
    )
  })

  it('says archived people can come back', () => {
    expect(changeWarning({ action: 'archive' }, 1)).toBe('Archive 1 person? You can bring them back from Archived.')
  })

  it('has nothing to ask about the quiet changes', () => {
    expect(changeWarning({ action: 'untag', tag: 'vip' }, 3)).toBeNull()
    expect(changeWarning({ action: 'owner', ownerId: null }, 3)).toBeNull()
  })
})

describe('resultLine', () => {
  const did = { changed: 3, unchanged: 0, missing: 0, left: [] }

  it('says what happened in plain words', () => {
    expect(resultLine({ action: 'tag', tag: 'vip' }, did)).toBe('Added "vip" to 3 people.')
    expect(resultLine({ action: 'untag', tag: 'vip' }, did)).toBe('Took "vip" off 3 people.')
    expect(resultLine({ action: 'owner', ownerId: 'o1' }, did, 'Al')).toBe('Al now looks after 3 people.')
    expect(resultLine({ action: 'owner', ownerId: null }, did)).toBe('Nobody looks after these 3 people now.')
    expect(resultLine({ action: 'archive' }, { ...did, changed: 1 })).toBe('Archived 1 person.')
    expect(resultLine({ action: 'restore' }, did)).toBe('Brought back 3 people.')
  })

  it('counts the people it did not need to change and could not find', () => {
    expect(resultLine({ action: 'tag', tag: 'vip' }, { ...did, unchanged: 2, missing: 1 })).toBe(
      'Added "vip" to 3 people. 2 people were already that way. 1 person is no longer in your contacts.',
    )
  })

  it('says how many are left when it had to stop', () => {
    expect(resultLine({ action: 'archive' }, { ...did, left: ids(600), problem: 'The server had a problem.' })).toBe(
      'Archived 3 people. Stopped with 600 people left: The server had a problem.',
    )
  })
})
