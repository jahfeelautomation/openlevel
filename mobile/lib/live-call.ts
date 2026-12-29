/** The call on this phone right now: what it shows and what may happen next. Pure, so it is tested without a phone. */
import { phoneLabel } from './people'
import { fullNumber } from './setup'

export interface LiveCall {
  /** The server's name for a call placed here. An incoming call has none. */
  ref: string | null
  direction: 'in' | 'out'
  who: string
  number: string
  contactId: string | null
  locationId: string | null
  state: 'calling' | 'connected' | 'reconnecting' | 'ended'
  /** When it connected and when it ended, in milliseconds. */
  since: number | null
  until: number | null
  muted: boolean
  held: boolean
  problem: string | null
}

export type CallEvent =
  | { type: 'connected' | 'ended'; at: number }
  | { type: 'reconnecting' }
  | { type: 'muted' | 'held'; on: boolean }
  | { type: 'failed'; why: string }

const FRESH = { state: 'calling', since: null, until: null, muted: false, held: false, problem: null } as const

export const outgoingCall = (call: { ref: string; locationId: string; to: string; name?: string | null; contactId?: string | null }): LiveCall => ({
  ...FRESH, direction: 'out', ref: call.ref, who: call.name?.trim() || phoneLabel(call.to), number: call.to, contactId: call.contactId ?? null, locationId: call.locationId,
})

/** `told` is what the server sent along with the ring: the contact and the business that was called. */
export const incomingCall = ({ from, told }: { from: string; told: Record<string, unknown> }): LiveCall => {
  const text = (key: string) => (typeof told[key] === 'string' && told[key] ? (told[key] as string) : null)
  const isNumber = (value: string) => /^\+\d{8,15}$/.test(value)
  // Someone who is not a contact comes with their number as the name.
  const name = text('name') ?? (isNumber(from) ? from : 'Hidden number')
  return { ...FRESH, direction: 'in', ref: null, who: isNumber(name) ? phoneLabel(name) : name, number: from, contactId: text('contactId'), locationId: text('locationId') }
}

export const callEnded = (call: LiveCall) => call.state === 'ended'

export function callStep(call: LiveCall, event: CallEvent): LiveCall {
  if (callEnded(call)) return call
  switch (event.type) {
    case 'connected':
      return { ...call, state: 'connected', since: call.since ?? event.at }
    case 'reconnecting':
      return { ...call, state: 'reconnecting' }
    case 'muted':
      return { ...call, muted: event.on }
    case 'held':
      return { ...call, held: event.on }
    case 'failed':
      return { ...call, state: 'ended', problem: event.why }
    case 'ended':
      return { ...call, state: 'ended', until: event.at }
  }
}

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const [hours, minutes, seconds] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
  return hours ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`
}

export function callLine(call: LiveCall, now: number): string {
  if (call.problem) return call.problem
  const time = call.since === null ? null : clock((call.until ?? now) - call.since)
  if (callEnded(call)) return time ? `Call ended, ${time}` : 'Call ended'
  if (call.state === 'reconnecting') return 'Weak signal, reconnecting'
  if (!time) return 'Calling'
  if (call.held) return `On hold, ${time}`
  return call.muted ? `${time}, muted` : time
}

/** What the keypad holds after a key. A plus only counts as the first one. */
export function pressKey(typed: string, key: string): string {
  if (key === 'back') return typed.slice(0, -1)
  return key === '+' && typed ? typed : typed + key
}

export const dialled = (typed: string) => phoneLabel(typed)

/** The number to call, or null until it is a whole one. Short numbers such as 911 belong in the phone's own dialer. */
export const callNumber = (typed: string) => (/[*#]/.test(typed) ? null : fullNumber(typed) || null)

export const newRef = () => `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`

const WHY: Record<number, string> = {
  20104: 'The call timed out before it started. Call again.',
  31005: 'No connection. Check your signal and call again.',
  31401: 'OpenLevel cannot use the microphone. Allow it in your phone settings, then call again.',
  53405: 'No connection. Check your signal and call again.',
}

/** Twilio's numbered reasons in plain words. */
export const callProblem = (error: unknown) => WHY[(error as { code?: number } | null)?.code ?? 0] ?? 'The call could not go through. Try again in a moment.'

/** What the speaker button does next: a way to listen, `ask` when there are more than two, or nothing. */
export function nextSound<T extends { type: string }>(all: T[], now: { type: string } | undefined): T | 'ask' | null {
  if (all.length < 2) return null
  if (all.length > 2 || all.some((one) => one.type === 'bluetooth')) return 'ask'
  return all.find((one) => one.type === (now?.type === 'speaker' ? 'earpiece' : 'speaker')) ?? null
}

/** The contact a typed number belongs to. */
export function personWith<T extends { phones?: string[] | null }>(people: T[], typed: string): T | undefined {
  const number = callNumber(typed)
  return number ? people.find((person) => person.phones?.some((phone) => callNumber(phone) === number)) : undefined
}

/** The customer on the typed number picked up, so the keypad is done with it. */
export const reached = (call: LiveCall | null, typed: string) =>
  call?.direction === 'out' && call.since !== null && call.number === callNumber(typed)
