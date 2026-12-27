import { describe, expect, it } from 'vitest'
import { callLabel, timelineRow } from './timeline'

const ev = (type: string, payload: object = {}, more: object = {}) => ({
  id: 'e1', type, payload, occurred_at: '2026-12-27T10:00:00Z', actor_type: null, ...more,
})
const row = (type: string, payload: object = {}, more: object = {}) => timelineRow(ev(type, payload, more), 'Maria')

describe('who did it', () => {
  it.each([
    [{ actor_type: 'person', actor_name: 'Al' }, 'By Al'],
    [{ actor_type: 'person' }, 'By a team member'],
    [{ actor_type: 'assistant', approved: true, approved_by_name: 'Zoe' }, 'Drafted by the assistant, approved by Zoe'],
    [{ actor_type: 'assistant', approved: false }, 'By the assistant, with no approval'],
    [{ actor_type: 'automation', actor_name: 'Follow up' }, 'By the automation "Follow up"'],
    [{ actor_type: 'automation' }, 'By an automation'],
    [{ actor_type: 'contact' }, 'By Maria'],
    [{ actor_type: 'public' }, 'From a public page'],
    [{ actor_type: null }, null],
  ])('%o', (more, who) => expect(row('note_added', {}, more).who).toBe(who))
})

describe('what happened', () => {
  it('names a message by its channel and direction', () => {
    expect(row('message', { direction: 'inbound', channel: 'sms', body: 'Hi' })).toMatchObject({ title: 'Text from Maria', detail: 'Hi', icon: 'message' })
    expect(row('message', { direction: 'outbound', channel: 'email', body: 'Yo' }).title).toBe('Email to Maria')
    expect(row('message', { direction: 'inbound', channel: 'instagram' }).title).toBe('Message from Maria')
  })
  it('shows a call with its words and recording', () => {
    expect(row('call', { direction: 'inbound', status: 'voicemail', duration_seconds: 65, recorded: true, summary: 'Wants a quote' }, { ref_id: 'c9' }))
      .toMatchObject({ title: 'Voicemail from Maria (1m 5s)', detail: 'Wants a quote', icon: 'voicemail', recordingOf: 'c9' })
    expect(row('call', { direction: 'inbound', status: 'completed', recorded: false }, { ref_id: 'c9' }).recordingOf).toBe(null)
  })
  it('names an opt-out and where it came from', () => {
    expect(row('opted_out', { channel: 'sms', address: '+16025550100', source: 'keyword' })).toMatchObject({
      title: 'Opted out of marketing texts', detail: 'Texted STOP from (602) 555-0100',
    })
    expect(row('opted_in', { channel: 'email', address: 'm@x.co', source: 'other' })).toMatchObject({
      title: 'Opted back in to marketing email', detail: 'Marked for m@x.co',
    })
    expect(row('opted_out', { channel: 'email', address: 'm@x.co', source: 'link' }).detail).toBe('Used the unsubscribe link for m@x.co')
  })
  it('never says an unsent automation text was sent', () => {
    const auto = (status: string) => row('automation_action', { channel: 'sms', status }).title
    expect(auto('sent')).toBe('Automation text sent')
    expect(auto('failed')).toBe('Automation text not sent: the provider refused it')
    expect(auto('uncertain')).toBe('Automation text may have gone out, not confirmed')
    expect(auto('logged')).toBe('Automation text, logged only, not sent')
    expect(row('automation_action').title).toBe('Automation step')
  })
  it('puts plain words on everything else', () => {
    expect(row('payment_received', { number: 'INV-7', total_cents: 12500 })).toMatchObject({ title: 'Payment received', detail: '$125 for invoice INV-7' })
    expect(row('contact_edited').title).toBe('Contact details changed')
    expect(row('contact_merged', { from: { name: 'Mia Sample', phones: ['+15550100111'], emails: ['mia@example.test'] } })).toMatchObject({
      title: 'Merged with a duplicate', detail: 'Mia Sample, (555) 010-0111, mia@example.test', icon: 'person',
    })
    expect(row('contact_merged').detail).toBeNull()
    expect(row('form_submitted').title).toBe('Form submitted')
    expect(row('').title).toBe('Activity')
  })
})

describe('calls', () => {
  it.each([
    [{ direction: 'inbound', status: 'completed', duration_seconds: 30 }, 'Call from Maria (30s)'],
    [{ direction: 'outbound', status: 'completed', duration_seconds: 0 }, 'Call to Maria'],
    [{ direction: 'inbound', status: 'no-answer' }, 'Missed call from Maria'],
    [{ direction: 'outbound', status: 'busy' }, 'Call to Maria not answered'],
    [{ direction: 'outbound', status: 'failed' }, 'Call to Maria failed'],
  ])('%o', (call, label) => expect(callLabel(call, 'Maria')).toBe(label))
})
