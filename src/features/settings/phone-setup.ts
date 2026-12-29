/** Phone settings: what a person types, turned into what the server keeps. Same words as the phone app (mobile/lib/setup.ts), held equal by a test. */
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

function clockLabel(clock: string): string {
  const [hour = 0, minute = 0] = clock.split(':').map(Number)
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}

/** Every half hour of the day, to pick hours from. */
export const HOURS = [
  ...Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`).map((id) => ({ id, label: clockLabel(id) })),
  { id: '24:00', label: 'Midnight' },
]

/** What happens when someone calls the business number. */
export interface Answering {
  forwardTo: string | null
  timezone: string
  hours: Hours
  greeting: string
  record: { on: boolean; notice: string }
  transcribe: { on: boolean }
  textBack: { on: boolean; message: string }
}

/** The changes to save. Throws a plain sentence when something is missing. */
export function answersToSave(saved: Answering, edited: Answering): Partial<Answering> {
  if ((edited.record.on || edited.transcribe.on) && !edited.record.notice.trim()) throw new Error('Write the notice customers hear first.')
  if (edited.textBack.on && !edited.textBack.message.trim()) throw new Error('Write the text to send after a missed call.')
  const changes = changesTo(saved, edited)
  if ('forwardTo' in changes) {
    const number = fullNumber(changes.forwardTo ?? '')
    if (number === null) throw new Error('The phone to ring is not a full phone number. Use one like (404) 555-0173.')
    changes.forwardTo = number || null
  }
  return changes
}

/** The numbers typed for a move, each with its country code. Throws a plain sentence naming the one that is wrong. */
export function numbersToMove(text: string): string[] {
  const typed = text.split(/[\n,]/).map((n) => n.trim()).filter(Boolean)
  if (!typed.length) throw new Error('Type the number you want to move.')
  return typed.map((n) => {
    const full = fullNumber(n)
    if (!full) throw new Error(`${n} is not a full phone number.`)
    return full
  })
}
