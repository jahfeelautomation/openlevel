import { describe, expect, test } from 'vitest'
import type { RecapLine, RecapSource } from '../../lib/api'
import { recapNote, recapParts, sourceLink, sourceName } from './recap'

const now = new Date('2027-01-08T15:00:00')
const source = (more: Partial<RecapSource>): RecapSource => ({ kind: 'note', id: 'n1', label: 'Note', at: null, ...more })
const line = (part: RecapLine['part'], text: string): RecapLine => ({ part, text, sources: [source({})] })

describe('the recap card', () => {
  test('reads who, what happened, what is next, and leaves out an empty part', () => {
    expect(recapParts([line('next', 'c'), line('happened', 'b'), line('happened', 'b2')]).map((p) => [p.title, p.lines.map((l) => l.text)])).toEqual([
      ['What happened', ['b', 'b2']],
      ['What is next', ['c']],
    ])
  })

  test('names a source with its day, and the year only when it is another one', () => {
    expect(sourceName(source({ label: 'Text', at: '2027-01-04T17:00:00' }), now)).toBe('Text, Jan 4')
    expect(sourceName(source({ label: 'Call', at: '2026-12-30T17:00:00' }), now)).toBe('Call, Dec 30, 2026')
    expect(sourceName(source({ label: 'Task' }), now)).toBe('Task')
  })

  test('each source opens where it is kept, and never a row that is not on the page', () => {
    const onPage = new Set(['k1', 'n1'])
    expect(sourceLink(source({ kind: 'message', id: 'm1', conversation_id: 'v1' }), onPage)).toBe('/conversations/v1')
    expect(sourceLink(source({ kind: 'note', id: 'n1' }), onPage)).toBe('#activity-n1')
    expect(sourceLink(source({ kind: 'call', id: 'k1' }), onPage)).toBe('#activity-k1')
    expect(sourceLink(source({ kind: 'call', id: 'old' }), onPage)).toBe('/calls')
    expect(sourceLink(source({ kind: 'task', id: 't1' }), onPage)).toBe('#contact-tasks')
    expect(sourceLink(source({ kind: 'deal', id: 'd1' }), onPage)).toBe('/opportunities')
    expect(sourceLink(source({ kind: 'appointment', id: 'a1' }), onPage)).toBe('/calendars')
    expect(sourceLink(source({ kind: 'invoice', id: 'i1' }), onPage)).toBe('/payments/invoices')
    expect(sourceLink(source({ kind: 'details', id: 'details' }), onPage)).toBe('#contact-details')
  })

  test('away from the contact, a source opens that contact at the right part', () => {
    const none = new Set<string>()
    const at = (kind: RecapSource['kind']) => sourceLink(source({ kind, id: 'x1', contact_id: 'c1' }), none)
    expect(at('note')).toBe('/contacts/c1#contact-notes')
    expect(at('task')).toBe('/contacts/c1#contact-tasks')
    expect(at('details')).toBe('/contacts/c1#contact-details')
    expect(at('call')).toBe('/contacts/c1#activity-x1')
    expect(at('deal')).toBe('/opportunities')
  })

  test('says it is written by AI, and when it is out of date', () => {
    const recap = { lines: [line('who', 'a')], written_at: '2027-01-08T12:00:00', fresh: true }
    expect(recapNote(recap)).toBe('Written by AI from the records below each line.')
    expect(recapNote({ ...recap, fresh: false })).toBe('Written by AI. Something changed since, so it may be out of date.')
    expect(recapNote({ ...recap, lines: [] })).toBe('The AI found nothing it could back up with a record.')
    expect(recapNote(null)).toBe('AI can write a short recap, with a link to where each line came from.')
  })
})
