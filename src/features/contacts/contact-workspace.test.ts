import { describe, expect, test } from 'vitest'
import type { ContactNote, ContactTask, Opportunity, Pipeline, TimelineEvent } from '../../lib/api'
import { activityOf, detailsFormOf, editOf, firstNameOf, linkedDealOf, nextActionOf, optOutText, sameText, whenText } from './contact-workspace'

const task = (id: string, over: Partial<ContactTask> = {}): ContactTask => ({
  id,
  contact_id: 'c1',
  title: `Task ${id}`,
  body: null,
  due_at: null,
  completed_at: null,
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-01T09:00:00Z',
  ...over,
})

describe('next action', () => {
  test('is the open task due soonest', () => {
    const tasks = [
      task('later', { due_at: '2026-12-05T15:00:00Z' }),
      task('soon', { due_at: '2026-12-03T15:00:00Z' }),
      task('undated'),
    ]
    expect(nextActionOf(tasks)?.id).toBe('soon')
  })

  test('never picks a finished task', () => {
    const tasks = [
      task('done', { due_at: '2026-12-02T15:00:00Z', completed_at: '2026-12-02T16:00:00Z' }),
      task('open', { due_at: '2026-12-09T15:00:00Z' }),
    ]
    expect(nextActionOf(tasks)?.id).toBe('open')
  })

  test('falls back to the oldest open task with no due date', () => {
    const tasks = [
      task('newer', { created_at: '2026-12-02T09:00:00Z' }),
      task('older', { created_at: '2026-11-30T09:00:00Z' }),
      task('done', { completed_at: '2026-12-01T10:00:00Z', due_at: '2026-12-01T10:00:00Z' }),
    ]
    expect(nextActionOf(tasks)?.id).toBe('older')
  })

  test('is nothing when every task is done', () => {
    expect(nextActionOf([task('done', { completed_at: '2026-12-01T10:00:00Z' })])).toBeNull()
    expect(nextActionOf([])).toBeNull()
  })
})

const pipeline: Pipeline = {
  id: 'p1',
  name: 'Sales',
  position: 0,
  stages: [
    { id: 's1', name: 'New lead', position: 0 },
    { id: 's2', name: 'Contacted', position: 1 },
  ] as Pipeline['stages'],
}
const deal = (id: string, over: Partial<Opportunity> = {}): Opportunity => ({
  id,
  pipeline_id: 'p1',
  stage_id: 's1',
  contact_id: 'c1',
  name: `Deal ${id}`,
  value_cents: 0,
  status: 'open',
  source: null,
  assignee: null,
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-01T09:00:00Z',
  ...over,
})

describe('linked deal', () => {
  test("is the contact's most recently updated open deal, with its stage named", () => {
    const deals = [
      deal('old', { updated_at: '2026-11-01T09:00:00Z' }),
      deal('new', { stage_id: 's2', updated_at: '2026-12-02T09:00:00Z' }),
      deal('won', { status: 'won', updated_at: '2026-12-02T10:00:00Z' }),
    ]
    expect(linkedDealOf('c1', deals, [pipeline])).toMatchObject({
      deal: { id: 'new' },
      stage: 'Contacted',
      pipeline: 'Sales',
    })
  })

  test('ignores deals for other contacts', () => {
    expect(linkedDealOf('c1', [deal('theirs', { contact_id: 'c2' })], [pipeline])).toBeNull()
  })

  test('with no open deal, is the most recently updated closed one', () => {
    const deals = [
      deal('lost', { status: 'lost', updated_at: '2026-11-01T09:00:00Z' }),
      deal('won', { status: 'won', updated_at: '2026-12-01T09:00:00Z' }),
    ]
    expect(linkedDealOf('c1', deals, [pipeline])?.deal.id).toBe('won')
  })

  test('names an unknown stage plainly instead of failing', () => {
    expect(linkedDealOf('c1', [deal('x', { stage_id: 'gone' })], [pipeline])?.stage).toBe('Unknown stage')
  })
})

const ev = (
  id: string,
  type: string,
  payload: Record<string, unknown>,
  at: string,
  over: Partial<TimelineEvent> = {},
): TimelineEvent => ({
  id,
  contact_id: 'c1',
  type,
  ref_table: null,
  ref_id: null,
  payload,
  occurred_at: at,
  actor_type: null,
  actor_name: null,
  approved: false,
  approved_by_name: null,
  ...over,
})
const note = (id: string, body: string, author: string | null, at: string): ContactNote => ({
  id,
  contact_id: 'c1',
  body,
  author,
  pinned: false,
  created_at: at,
  updated_at: at,
})

describe('activity', () => {
  test('merges the timeline and notes, newest first', () => {
    const rows = activityOf(
      'Riley',
      [
        ev('e1', 'message', { direction: 'inbound', channel: 'sms', body: 'Hi' }, '2026-12-02T10:00:00Z'),
        ev('e2', 'message', { direction: 'outbound', channel: 'sms', body: 'Hello' }, '2026-12-02T12:00:00Z'),
      ],
      [note('n1', 'Wants an offer', 'Mia Sample', '2026-12-02T11:00:00Z')],
    )
    expect(rows.map((r) => r.id)).toEqual(['e2', 'n1', 'e1'])
  })

  test('labels every row in words, by channel and direction', () => {
    const rows = activityOf(
      'Riley',
      [
        ev('a', 'message', { direction: 'inbound', channel: 'sms', body: 'x' }, '2026-12-02T10:00:06Z'),
        ev('b', 'message', { direction: 'outbound', channel: 'sms', body: 'x' }, '2026-12-02T10:00:05Z'),
        ev('c', 'message', { direction: 'inbound', channel: 'email', body: 'x' }, '2026-12-02T10:00:04Z'),
        ev('d', 'message', { direction: 'inbound', channel: 'whatsapp', body: 'x' }, '2026-12-02T10:00:03Z'),
        ev('e', 'payment_received', {}, '2026-12-02T10:00:02Z'),
        ev('f', 'agent_draft', { body: 'x' }, '2026-12-02T10:00:01Z'),
        ev('g', 'some_new_kind', {}, '2026-12-02T10:00:00Z'),
      ],
      [],
    )
    expect(rows.map((r) => r.title)).toEqual([
      'Text from Riley',
      'Text to Riley',
      'Email from Riley',
      'Message from Riley',
      'Payment received',
      'Old AI draft, never sent',
      'Some new kind',
    ])
  })

  test('names who wrote a note only from the author saved with it, and nobody on a row saved without one', () => {
    const rows = activityOf(
      'Riley',
      [ev('e1', 'message', { direction: 'inbound', channel: 'sms', body: 'Hi' }, '2026-12-02T10:00:00Z')],
      [
        note('n1', 'Signed', 'Mia Sample', '2026-12-02T11:00:00Z'),
        note('n2', 'Unsigned', null, '2026-12-02T09:00:00Z'),
      ],
    )
    expect(rows.find((r) => r.id === 'n1')?.by).toBe('By Mia Sample')
    expect(rows.find((r) => r.id === 'n2')?.by).toBeNull()
    expect(rows.find((r) => r.id === 'e1')?.by).toBeNull()
  })

  test('says who made each timeline row, in words, only from what was saved with it', () => {
    const at = '2026-12-02T10:00:00Z'
    const row = (over: Partial<TimelineEvent>) => activityOf('Riley', [ev('x', 'some_kind', {}, at, over)], [])[0]!.by
    expect(row({ actor_type: 'person', actor_name: 'Zoe Park' })).toBe('By Zoe Park')
    expect(row({ actor_type: 'person', actor_name: null })).toBe('By a team member')
    expect(row({ actor_type: 'assistant', approved: true, approved_by_name: 'Zoe Park' })).toBe(
      'Drafted by the assistant, approved by Zoe Park',
    )
    expect(row({ actor_type: 'assistant', approved: true, approved_by_name: null })).toBe(
      'Drafted by the assistant, approved by a team member',
    )
    expect(row({ actor_type: 'assistant', approved: false })).toBe('By the assistant, with no approval')
    expect(row({ actor_type: 'automation', actor_name: 'Welcome series' })).toBe('By the automation "Welcome series"')
    expect(row({ actor_type: 'automation', actor_name: null })).toBe('By an automation')
    expect(row({ actor_type: 'contact' })).toBe('By Riley')
    expect(row({ actor_type: 'public' })).toBe('From a public page')
    expect(row({ actor_type: null, actor_name: 'Zoe Park' })).toBeNull()
  })

  test('never names anyone from the text inside a row', () => {
    const rows = activityOf(
      'Riley',
      [ev('x', 'message', { direction: 'outbound', channel: 'sms', body: 'Hi', author: 'Zoe Park', by: 'Zoe Park' }, '2026-12-02T10:00:00Z')],
      [],
    )
    expect(rows[0]!.by).toBeNull()
  })

  test('says an automation text or email was only logged, never sent', () => {
    const rows = activityOf(
      'Riley',
      [
        ev('a', 'automation_action', { action: 'send_sms', channel: 'sms', body: 'Hi', status: 'logged' }, '2026-12-02T10:00:02Z'),
        ev('b', 'automation_action', { action: 'send_email', channel: 'email', body: 'Hi', status: 'logged' }, '2026-12-02T10:00:01Z'),
        ev('c', 'automation_action', { action: 'something_else' }, '2026-12-02T10:00:00Z'),
      ],
      [],
    )
    expect(rows.map((r) => r.title)).toEqual([
      'Automation text, logged only, not sent',
      'Automation email, logged only, not sent',
      'Automation step',
    ])
    expect(rows.map((r) => r.kind)).toEqual(['other', 'other', 'other'])
  })

  test('shows the message or note text as the detail', () => {
    const rows = activityOf(
      'Riley',
      [ev('e1', 'message', { direction: 'inbound', channel: 'sms', body: 'Thursday works' }, '2026-12-02T10:00:00Z')],
      [note('n1', 'Co-owns the property', null, '2026-12-02T09:00:00Z')],
    )
    expect(rows.map((r) => r.detail)).toEqual(['Thursday works', 'Co-owns the property'])
  })
})

describe('first name', () => {
  test('uses the first name, then the first word of the name, then a plain fallback', () => {
    expect(firstNameOf({ first_name: 'Riley', name: 'Riley Sample' })).toBe('Riley')
    expect(firstNameOf({ first_name: null, name: 'Riley Sample' })).toBe('Riley')
    expect(firstNameOf({ first_name: null, name: null })).toBe('this contact')
  })
})

describe('when text', () => {
  const now = new Date(2026, 11, 2, 18, 0)
  test('shows only the time for something from today', () => {
    expect(whenText(new Date(2026, 11, 2, 15, 0).toISOString(), now)).toBe('3:00 PM')
  })
  test('adds the day for anything older', () => {
    expect(whenText(new Date(2026, 10, 28, 9, 5).toISOString(), now)).toBe('Nov 28, 9:05 AM')
  })
  test('adds the year when it is not this year', () => {
    expect(whenText(new Date(2025, 11, 30, 9, 5).toISOString(), now)).toBe('Dec 30, 2025, 9:05 AM')
  })
})

describe('editing the details', () => {
  const contact = { name: 'Mia Sample', phones: ['+15550100111', '+15550100222'], emails: [] as string[] }

  test('the form starts from the saved name, main phone and main email', () => {
    expect(detailsFormOf(contact)).toEqual({ name: 'Mia Sample', phone: '(555) 010-0111', email: '' })
    expect(detailsFormOf({ name: null, phones: [], emails: ['a@example.test'] })).toEqual({ name: '', phone: '', email: 'a@example.test' })
  })

  test('sends only what the person changed, and nothing when they changed nothing', () => {
    const start = detailsFormOf(contact)
    expect(editOf(start, start)).toBeNull()
    expect(editOf(start, { ...start, name: '  Mia Sample ' })).toBeNull()
    expect(editOf(start, { ...start, phone: '555 010 0456' })).toEqual({ phone: '555 010 0456' })
    expect(editOf(start, { ...start, name: 'Maria Lopez', email: 'maria@example.test' })).toEqual({
      name: 'Maria Lopez',
      email: 'maria@example.test',
    })
    expect(editOf(start, { ...start, phone: '  ' })).toEqual({ phone: null })
  })

  test('an edit shows in the activity as what changed, from what to what, and who changed it', () => {
    const changes = [
      { field: 'name', from: 'Mia Sample', to: 'Maria Lopez' },
      { field: 'phone', from: '+15550100111', to: '+15550100456' },
      { field: 'email', from: null, to: 'maria@example.test' },
      { field: 'phone', from: '+15550100456', to: null },
    ]
    const [row] = activityOf('Maria', [ev('e1', 'contact_edited', { changes }, '2026-12-02T10:00:00Z', { actor_type: 'person', actor_name: 'Zoe Park' })], [])
    expect(row).toMatchObject({
      kind: 'other',
      title: 'Contact details changed',
      detail:
        'Name: Mia Sample to Maria Lopez. Phone: (555) 010-0111 to (555) 010-0456. Email added: maria@example.test. Phone removed: (555) 010-0456.',
      by: 'By Zoe Park',
    })
  })
})

describe('merged contacts', () => {
  const merged = (from: unknown) =>
    activityOf('Maria', [ev('e1', 'contact_merged', { from }, '2026-12-02T10:00:00Z', { actor_type: 'person', actor_name: 'Zoe Park' })], [])[0]

  test('a merge names the contact that was folded in and who did it', () => {
    expect(merged({ id: 'c2', name: 'Mia Sample', phones: ['+15550100111'], emails: ['mia@example.test'] })).toMatchObject({
      kind: 'other',
      title: 'Merged with a duplicate',
      detail: 'Mia Sample, (555) 010-0111, mia@example.test',
      by: 'By Zoe Park',
    })
  })

  test('a merge with a contact that had no name still shows its number', () => {
    expect(merged({ id: 'c2', name: null, phones: ['+15550100111'], emails: [] })?.detail).toBe('(555) 010-0111')
    expect(merged(undefined)?.detail).toBeNull()
  })

  test('says why two contacts look like the same person', () => {
    expect(sameText(['phone'])).toBe('Same phone')
    expect(sameText(['email', 'name'])).toBe('Same email and name')
    expect(sameText(['phone', 'email', 'name'])).toBe('Same phone, email and name')
  })
})

describe('opt-outs', () => {
  test('an opt-out or opt-in shows in the activity in words, with who made it', () => {
    const at = '2026-12-02T10:00:00Z'
    const rows = activityOf(
      'Riley',
      [
        ev('a', 'opted_out', { channel: 'sms', address: '+15550100111', source: 'keyword' }, at, { actor_type: 'contact' }),
        ev('b', 'opted_out', { channel: 'email', address: 'r@example.test', source: 'person' }, at, { actor_type: 'person', actor_name: 'Zoe Park' }),
        ev('c', 'opted_in', { channel: 'sms', address: '+15550100111', source: 'keyword' }, at, { actor_type: 'contact' }),
        ev('d', 'opted_out', { channel: 'email', address: 'r@example.test', source: 'link' }, at, { actor_type: 'contact' }),
      ],
      [],
    )
    expect(rows.map((r) => [r.title, r.detail, r.by])).toEqual([
      ['Opted out of marketing texts', 'Texted STOP from (555) 010-0111', 'By Riley'],
      ['Opted out of marketing email', 'Marked for r@example.test', 'By Zoe Park'],
      ['Opted back in to marketing texts', 'Texted START from (555) 010-0111', 'By Riley'],
      ['Opted out of marketing email', 'Used the unsubscribe link for r@example.test', 'By Riley'],
    ])
  })

  test('the contact details say whether each channel can get marketing messages, and why not', () => {
    const contact = { phones: ['+15550100111'], emails: ['r@example.test'] }
    expect(optOutText('sms', contact, [])).toEqual({ text: 'Can get marketing texts', optedOut: false, byCustomer: false })
    expect(optOutText('sms', contact, [{ channel: 'sms', address: '+15550100111', source: 'keyword', created_at: '2026-12-02T10:00:00Z' }])).toEqual({
      text: 'Opted out: texted STOP',
      optedOut: true,
      byCustomer: true,
    })
    expect(optOutText('email', contact, [{ channel: 'email', address: 'r@example.test', source: 'person', created_at: '2026-12-02T10:00:00Z' }])).toEqual({
      text: 'Opted out by the team',
      optedOut: true,
      byCustomer: false,
    })
    expect(optOutText('sms', { phones: [], emails: [] }, [])).toEqual({ text: 'No phone number', optedOut: false, byCustomer: false })
    expect(optOutText('email', contact, [{ channel: 'email', address: 'r@example.test', source: 'link', created_at: '2026-12-02T10:00:00Z' }])).toEqual({
      text: 'Opted out: unsubscribe link',
      optedOut: true,
      byCustomer: true,
    })
  })
})

describe('conversation status rows', () => {
  test('closing and reopening a conversation show in the activity in words, with who did it', () => {
    const at = '2026-12-02T10:00:00Z'
    const rows = activityOf(
      'Riley',
      [
        ev('a', 'conversation_closed', {}, at, { actor_type: 'person', actor_name: 'Zoe Park' }),
        ev('b', 'conversation_reopened', {}, at, { actor_type: 'person', actor_name: 'Al Diaz' }),
      ],
      [],
    )
    expect(rows.map((r) => [r.title, r.by])).toEqual([
      ['Conversation closed', 'By Zoe Park'],
      ['Conversation reopened', 'By Al Diaz'],
    ])
  })
})
