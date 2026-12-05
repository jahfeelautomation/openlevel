import { describe, expect, test } from 'vitest'
import type { Conversation } from '../../lib/api'
import { assigneeText, conversationsWithDrafts, countText, filterConversations, longestWaiting, shortQuote } from './inbox-view'

const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({
  id,
  contact_id: null,
  channel: 'chatwoot',
  provider: 'chatwoot',
  external_id: id,
  status: 'open',
  assignee: null,
  last_message_at: null,
  created_at: '2026-12-02T10:00:00Z',
  ...over,
})

describe('inbox list', () => {
  const list = [
    conv('a'),
    conv('b', { assignee: 'op_me' }),
    conv('c', { status: 'closed', assignee: 'op_me' }),
    conv('d', { assignee: 'op_other' }),
  ]

  test('Open shows every conversation not closed, Mine only open ones assigned to me, Closed only closed ones', () => {
    expect(filterConversations(list, 'open', 'op_me').map((c) => c.id)).toEqual(['a', 'b', 'd'])
    expect(filterConversations(list, 'mine', 'op_me').map((c) => c.id)).toEqual(['b'])
    expect(filterConversations(list, 'closed', 'op_me').map((c) => c.id)).toEqual(['c'])
    expect(filterConversations(list, 'mine', null)).toEqual([])
  })

  test('the header counts what it says', () => {
    expect(countText(list, 'open', 'op_me')).toBe('3 open')
    expect(countText(list, 'mine', 'op_me')).toBe('1 open, assigned to you')
    expect(countText(list, 'closed', 'op_me')).toBe('1 closed')
  })

  test('says who a conversation is assigned to, in words', () => {
    const team = [
      { id: 'op_me', name: 'Zoe Park' },
      { id: 'op_al', name: 'Al Diaz' },
    ]
    expect(assigneeText(null, team, 'op_me')).toBe('Nobody')
    expect(assigneeText('op_me', team, 'op_me')).toBe('You')
    expect(assigneeText('op_al', team, 'op_me')).toBe('Al Diaz')
    expect(assigneeText('op_gone', team, 'op_me')).toBe('Someone no longer on this team')
    expect(assigneeText('op_al', null, 'op_me')).toBe('Someone on the team')
  })
})

describe('the Conversations next step', () => {
  const waiting = (id: string) => ({ id, contact_id: null, contact_name: id, last_message: 'hi', last_message_at: '2026-06-10T09:00:00Z' })
  it('is the longest-waiting customer, first in the order the server sends', () => {
    expect(longestWaiting([waiting('oldest'), waiting('newer')])?.id).toBe('oldest')
  })
  it('is nothing when everyone has had a reply', () => {
    expect(longestWaiting([])).toBeNull()
  })
  it('cuts a long message to fit the card and leaves a short one alone', () => {
    expect(shortQuote('  call me' + String.fromCharCode(10) + ' tomorrow ')).toBe('call me tomorrow')
    const cut = shortQuote('x'.repeat(400))
    expect([cut.length, cut.endsWith('…')]).toEqual([160, true])
  })
  it('marks every conversation with an AI reply waiting', () => {
    expect([...conversationsWithDrafts([{ conversation_id: 'a' }, { conversation_id: 'a' }, { conversation_id: 'b' }])]).toEqual(['a', 'b'])
  })
})
