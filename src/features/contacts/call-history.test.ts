import { activityOf } from './contact-workspace'

const ev = (payload: Record<string, unknown>) => ({
  id: 'e1', location_id: 'l', contact_id: 'c', type: 'call', ref_table: 'calls', ref_id: 'x', payload,
  occurred_at: '2026-12-07T10:00:00Z', actor_type: null, actor_name: null, approved: false, approved_by_name: null,
}) as never

test('call rows read in words: answered with length, missed, and not answered', () => {
  const rows = activityOf('Dana', [
    ev({ direction: 'inbound', status: 'completed', duration_seconds: 125 }),
    ev({ direction: 'inbound', status: 'no-answer' }),
    ev({ direction: 'outbound', status: 'busy' }),
    ev({ direction: 'outbound', status: 'completed', duration_seconds: 9, recorded: true }),
    ev({ direction: 'outbound', status: 'failed' }),
  ], [])
  expect(rows.map((r) => r.title)).toEqual(['Call from Dana (2m 5s)', 'Missed call from Dana', 'Call to Dana not answered', 'Call to Dana (9s)', 'Call to Dana failed'])
  expect(rows[3]!.detail).toBe('Recorded')
})

test('a voicemail row names the caller, the length and the transcript', () => {
  const [row] = activityOf('Dana', [ev({ direction: 'inbound', status: 'voicemail', duration_seconds: 14, recorded: true, transcript: 'Call me back.' })], [])
  expect(row!.title).toBe('Voicemail from Dana (14s)')
  expect(row!.detail).toBe('Call me back.')
})
