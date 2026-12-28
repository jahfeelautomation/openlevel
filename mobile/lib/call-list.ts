import { dayLabel } from './format'
import { phoneLabel } from './people'

export interface CallItem {
  id: string
  contact_id: string | null
  contact_name: string | null
  direction: 'inbound' | 'outbound'
  from_number: string | null
  to_number: string | null
  status: string
  duration_seconds: number | null
  recording_url: string | null
  transcript: string | null
  summary: string | null
  created_at: string
}

export type CallFilter = 'all' | 'missed' | 'voicemail'

const UNANSWERED = ['no-answer', 'busy', 'failed']
const DONE = [...UNANSWERED, 'completed', 'voicemail']
const NOT_REACHED: Record<string, string> = {
  'no-answer': 'You called, no answer',
  busy: 'You called, line was busy',
  failed: 'You called, it did not go through',
}

function lasted(seconds: number | null): string {
  if (!seconds) return ''
  const min = Math.floor(seconds / 60)
  const sec = seconds % 60
  return ', ' + [min && `${min} min`, sec && `${sec} sec`].filter(Boolean).join(' ')
}

function whatHappened(call: CallItem): string {
  const theirs = call.direction === 'inbound'
  if (call.status === 'voicemail') return 'Left a voicemail'
  if (!DONE.includes(call.status)) return theirs ? 'They are calling now' : 'Calling now'
  if (UNANSWERED.includes(call.status)) return theirs ? 'Missed call' : NOT_REACHED[call.status]!
  return (theirs ? 'They called' : 'You called') + lasted(call.duration_seconds)
}

export function callRow(call: CallItem) {
  const theirs = call.direction === 'inbound'
  const voicemail = call.status === 'voicemail'
  const who = call.contact_name?.trim() || (theirs ? call.from_number : call.to_number)
  return {
    who: who ? phoneLabel(who) : 'Hidden number',
    what: whatHappened(call),
    missed: voicemail || (theirs && UNANSWERED.includes(call.status)),
    voicemail,
    playable: Boolean(call.recording_url),
  }
}

/** The calls in the order given, under the day each one happened. */
export function callDays(list: CallItem[], now: Date, show: CallFilter) {
  const days: { title: string; data: CallItem[] }[] = []
  for (const call of list) {
    const row = callRow(call)
    if ((show === 'missed' && !row.missed) || (show === 'voicemail' && !row.voicemail)) continue
    const title = dayLabel(call.created_at, now)
    const last = days[days.length - 1]
    if (last?.title === title) last.data.push(call)
    else days.push({ title, data: [call] })
  }
  return days
}
