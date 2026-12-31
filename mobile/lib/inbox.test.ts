import { inboxList, inboxRow } from './inbox'

const chat = (over: object = {}) => ({
  id: 'c1', channel: 'sms', provider: 'twilio', status: 'open', assignee: null,
  contact: { id: 'p1', name: 'Dana Ruiz', phones: ['+15035550101'] },
  last_message: 'Can you come Tuesday?', last_direction: 'inbound' as const, last_status: 'received', last_files: 0,
  last_message_at: '2026-12-27T18:00:00Z', waiting: true, ...over,
})

describe('inboxRow', () => {
  it('shows who wrote and what they said', () => {
    expect(inboxRow(chat())).toEqual({ who: 'Dana Ruiz', what: 'Can you come Tuesday?', problem: null, waiting: true })
  })
  it('says when the last word was ours', () => {
    expect(inboxRow(chat({ last_message: 'See you then', last_direction: 'outbound', last_status: 'sent', waiting: false })).what)
      .toBe('You: See you then')
  })
  it('counts pictures when there are no words', () => {
    expect(inboxRow(chat({ last_message: '', last_files: 1 })).what).toBe('1 picture or file')
    expect(inboxRow(chat({ last_message: null, last_files: 3 })).what).toBe('3 pictures or files')
  })
  it('keeps the message on one line', () => {
    expect(inboxRow(chat({ last_message: 'Hi\n\nare you   there' })).what).toBe('Hi are you there')
  })
  it('names a conversation with nothing in it', () => {
    expect(inboxRow(chat({ last_message: null, last_direction: null, last_status: null, waiting: false })).what).toBe('No messages yet')
  })
  it('flags our message that did not go out', () => {
    expect(inboxRow(chat({ last_direction: 'outbound', last_status: 'failed' })).problem).toBe('Not sent')
    expect(inboxRow(chat({ last_direction: 'outbound', last_status: 'uncertain' })).problem).toBe('Not confirmed')
    expect(inboxRow(chat({ last_direction: 'outbound', last_status: 'queued' })).problem).toBe('Waiting to send')
  })
  it('uses the social name for Instagram and Messenger', () => {
    expect(inboxRow(chat({ provider: 'meta', channel: 'instagram', contact: null, contact_name: null, handle: 'dana' })).who).toBe('@dana')
  })
  it('shows the phone number when there is no name', () => {
    expect(inboxRow(chat({ contact: { id: 'p1', name: null, phones: ['+15035550101'] } })).who).toBe('(503) 555-0101')
  })
})

describe('inboxList', () => {
  const list = [
    chat({ id: 'new', last_message_at: '2026-12-27T18:00:00Z' }),
    chat({ id: 'old', last_message_at: '2026-12-26T18:00:00Z', assignee: 'me' }),
    chat({ id: 'answered', waiting: false, assignee: 'me' }),
    chat({ id: 'closed', status: 'closed', waiting: false, assignee: 'me' }),
  ]
  const ids = (show: 'open' | 'waiting' | 'mine' | 'closed') => inboxList(list, show, 'me').map((c) => c.id)
  it('puts whoever has waited longest first', () => expect(ids('waiting')).toEqual(['old', 'new']))
  it('keeps closed ones out of the way', () => {
    expect(ids('open')).toEqual(['new', 'old', 'answered'])
    expect(ids('closed')).toEqual(['closed'])
  })
  it('shows only the ones given to me', () => expect(ids('mine')).toEqual(['old', 'answered']))
})
