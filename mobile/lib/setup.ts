/** The business settings pages: what a person types, turned into what the server keeps. No screen code in here. */
import { clockLabel } from './format'

/** A typed phone number with its country code, '' when empty, or null when it is not a full number. */
export function fullNumber(text: string): string | null {
  const typed = text.trim()
  if (!typed) return ''
  if (/[^\d\s()+.-]/.test(typed)) return null
  const digits = typed.replace(/\D/g, '')
  if (typed.startsWith('+')) return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null
  if (digits.length === 10) return `+1${digits}`
  return digits.length === 11 && digits.startsWith('1') ? `+${digits}` : null
}

/** Only the settings a person changed, so saving an old screen cannot undo a newer choice. */
export function changesTo<T extends object>(saved: T, edited: T): Partial<T> {
  const out: Partial<T> = {}
  for (const key of Object.keys(edited) as (keyof T)[]) {
    if (JSON.stringify(saved[key]) !== JSON.stringify(edited[key])) out[key] = edited[key]
  }
  return out
}

export const DAYS = [
  { id: 'mon', label: 'Monday' }, { id: 'tue', label: 'Tuesday' }, { id: 'wed', label: 'Wednesday' }, { id: 'thu', label: 'Thursday' },
  { id: 'fri', label: 'Friday' }, { id: 'sat', label: 'Saturday' }, { id: 'sun', label: 'Sunday' },
] as const
export type DayName = (typeof DAYS)[number]['id']
export type Span = [open: string, close: string]
export type Hours = Partial<Record<DayName, Span | null>> | null

const ALL_DAY: Span = ['00:00', '24:00']

/** The hours for one day, or null when closed. With no hours at all the business is always open. */
export const dayHours = (hours: Hours, day: DayName): Span | null => (hours ? (hours[day] ?? null) : ALL_DAY)

/** Sets one day and writes the others out in full, so choosing Saturday's hours cannot close the rest of the week. */
export function setDay(hours: Hours, day: DayName, span: Span | null): Record<DayName, Span | null> {
  const all = Object.fromEntries(DAYS.map((d) => [d.id, dayHours(hours, d.id)])) as Record<DayName, Span | null>
  return { ...all, [day]: span }
}

export function hoursLine(hours: Hours): string {
  if (!hours) return 'Always open'
  const open = DAYS.filter((d) => dayHours(hours, d.id)).length
  return open ? `Open ${open} ${open === 1 ? 'day' : 'days'} a week` : 'Closed every day'
}

/** The owner's phone and text switches (PHONE_FEATURES in server/lib/phone-settings.ts). All start off. */
export const SWITCHES = [
  { id: 'texting', title: 'Send texts', detail: 'Text contacts from Conversations', ask: 'Your team can send real texts from your Twilio number. Twilio charges for each one.' },
  { id: 'dialer', title: 'Call from the app', detail: 'Place calls from your business number', ask: 'Your team can place real calls from your Twilio number. Twilio charges for each one.' },
  { id: 'inbound_calls', title: 'Answer calls', detail: 'Calls to your number ring you, then go to voicemail', ask: 'Calls to your connected number will follow the hours and greeting in Answering calls.' },
  { id: 'numbers', title: 'Manage numbers', detail: 'Look up, connect and buy phone numbers', ask: 'An owner can look up, connect and buy numbers here. Buying always asks again first.' },
  { id: 'agent_may_text', title: 'AI may text', detail: 'The AI agent can send texts by itself', ask: 'The AI agent can text your contacts without you approving each one. People who opted out are never texted.' },
  { id: 'agent_may_call', title: 'AI may call', detail: 'The AI agent can place calls by itself', ask: 'The AI agent can call your contacts without you approving each one.' },
] as const
export type SwitchId = (typeof SWITCHES)[number]['id']

/** A box that was emptied is saved as nothing, not as an empty word. */
export const emptyIsNone = (changes: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, typeof value === 'string' ? value.trim() || null : value]))

/** The same, with the named phone boxes given their country code. Throws a plain sentence when one is wrong. */
export function withNumbers(changes: object, boxes: Record<string, string>): Record<string, unknown> {
  const out = emptyIsNone(changes)
  for (const [key, name] of Object.entries(boxes)) {
    if (!(key in out)) continue
    const number = fullNumber(String(out[key] ?? ''))
    if (number === null) throw new Error(`${name} is not a full phone number. Use one like (404) 555-0173.`)
    out[key] = number || null
  }
  return out
}

/** Every half hour of the day, to pick opening hours from. */
export const HOURS = [
  ...Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`).map((id) => ({ id, label: clockLabel(id) })),
  { id: '24:00', label: 'Midnight' },
]
