import { describe, expect, it, vi } from 'vitest'
import { checkLines, defaultTag, importAll, openList, skippedPeople, usable } from './import-contacts'

const none = { created: 0, matched: 0, skipped: [] }

describe('openList', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer

  it('reads a list', () => {
    expect(openList(bytes('Name,Phone\nPat,1'))).toEqual({ table: { headers: ['Name', 'Phone'], rows: [['Pat', '1']] } })
  })

  it('says what to do with an Excel workbook', () => {
    expect(openList(bytes('PK\u0003\u0004zip'))).toEqual({
      problem: 'This is an Excel workbook. In Excel choose File, Save As, CSV, then pick that file here.',
    })
  })

  it('says when there is nobody in the file', () => {
    expect(openList(bytes('Name,Phone\n'))).toEqual({ problem: 'There is nobody in this file.' })
    expect(openList(bytes(''))).toEqual({ problem: 'There is nobody in this file.' })
  })

  it('says when there are too many people', () => {
    expect(openList(bytes(`Name\n${'Pat\n'.repeat(10_001)}`))).toEqual({
      problem: 'This file has 10,001 people. Split it into files of 10,000 or fewer.',
    })
  })
})

describe('usable', () => {
  it('needs a phone or an email column', () => {
    expect(usable(['name', 'tags'])).toBe(false)
    expect(usable(['name', 'phone'])).toBe(true)
    expect(usable(['email'])).toBe(true)
  })
})

describe('checkLines', () => {
  it('says in plain words what will happen, and only what applies', () => {
    expect(checkLines({ created: 1, matched: 0, repeated: 0, skipped: [], leftOut: [] })).toEqual(['1 new contact'])
    expect(
      checkLines({
        created: 1200,
        matched: 1,
        repeated: 2,
        skipped: [{ row: 0, reason: 'no_phone_or_email' }],
        leftOut: [{ row: 3, what: 'phone' }, { row: 4, what: 'phone' }, { row: 5, what: 'email' }],
      }),
    ).toEqual([
      '1,200 new contacts',
      '1 already in your contacts, so blanks are filled in and nothing is overwritten',
      '2 repeated in this file, saved once',
      '1 can’t be used',
      '2 phone numbers don’t look right, so those people are saved with their email',
      '1 email doesn’t look right, so that person is saved with their phone',
    ])
  })
})

describe('skippedPeople', () => {
  it('shows who was left out and why', () => {
    const rows = [{ name: 'Pat' }, { phone: '12' }, { email: 'nope' }, {}]
    expect(
      skippedPeople(rows, [
        { row: 0, reason: 'no_phone_or_email' },
        { row: 1, reason: 'bad_phone' },
        { row: 2, reason: 'bad_email' },
        { row: 3, reason: 'no_phone_or_email' },
      ]),
    ).toEqual([
      { who: 'Pat', why: 'No phone or email' },
      { who: '12', why: 'Phone number doesn’t look right' },
      { who: 'nope', why: 'Email doesn’t look right' },
      { who: 'Row 4', why: 'No phone or email' },
    ])
  })
})

describe('importAll', () => {
  const people = Array.from({ length: 1100 }, (_, i) => ({ phone: `${i}` }))

  it('sends the list in parts, adds up the results and reports progress', async () => {
    const send = vi.fn(async (part: unknown[]) => ({ created: part.length - 1, matched: 0, skipped: [{ row: 0, reason: 'bad_phone' as const }] }))
    const seen: number[] = []
    const result = await importAll(people, send, (so) => seen.push(so.sent))
    expect(send.mock.calls.map(([part]) => part.length)).toEqual([500, 500, 100])
    expect(seen).toEqual([500, 1000, 1100])
    expect(result).toEqual({
      sent: 1100,
      created: 1097,
      matched: 0,
      skipped: [0, 500, 1000].map((row) => ({ row, reason: 'bad_phone' })),
    })
  })

  it('carries on from where it stopped', async () => {
    const send = vi.fn(async () => none)
    await importAll(people, send, () => {}, { sent: 1000, created: 900, matched: 100, skipped: [] })
    expect(send.mock.calls).toEqual([[people.slice(1000)]])
  })
})

describe('defaultTag', () => {
  it('names the day, so one import can be found again', () => {
    expect(defaultTag(new Date(2026, 11, 27))).toBe('Import Dec 27, 2026')
  })
})
