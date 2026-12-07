import type { Database } from '../../db/database'
import type { Contact } from '../../repos/contacts-repo'
import { LocationsRepo } from '../../repos/locations-repo'
import { OptOutsRepo } from '../../repos/opt-outs-repo'
import { normalizeEmail, normalizePhone } from '../contact-match'
import { complianceFor } from '../phone-compliance'
import { textsBlocked } from '../text-opt-out'
import { blockedReason } from './campaign-send'
import type { SendResult } from './provider'
import { resolveEmailSender, resolveSmsSender, type SendingSettings } from './resolve'

/**
 * Automation text and email sends (workflows/automation-send/CONTEXT.md). Every check that decides whether a
 * send step may send lives here, so the real run and the dry run decide the same way.
 */

/** A location's automation sending switch. Missing means off. Only an owner changes it, through settings. */
export interface AutomationSendingSetting {
  on: boolean
  changedBy?: string | null
  changedAt?: string | null
}

/** Read fresh at every send step, so turning it off stops the next send of every run already going. */
export async function automationSending(db: Database, locationId: string): Promise<AutomationSendingSetting> {
  const location = await new LocationsRepo(db).getById(locationId)
  const raw = (location?.settings as Record<string, unknown> | undefined)?.automationSending as
    | Partial<AutomationSendingSetting>
    | undefined
  return {
    on: raw?.on === true,
    changedBy: typeof raw?.changedBy === 'string' ? raw.changedBy : null,
    changedAt: typeof raw?.changedAt === 'string' ? raw.changedAt : null,
  }
}

// ---- Texting hours: 8am to 9pm in the contact's state, the same window the text gateway uses ----

const ET = 'America/New_York'
const CT = 'America/Chicago'
const MT = 'America/Denver'
const PT = 'America/Los_Angeles'

/** Every time zone a state has. A state with two counts only when both are inside the window. */
export const STATE_ZONES: Record<string, string[]> = {
  AL: [CT], AK: ['America/Anchorage', 'America/Adak'], AZ: ['America/Phoenix'], AR: [CT], CA: [PT], CO: [MT],
  CT: [ET], DE: [ET], DC: [ET], FL: [ET, CT], GA: [ET], HI: ['Pacific/Honolulu'], ID: [MT, PT], IL: [CT],
  IN: [ET, CT], IA: [CT], KS: [CT, MT], KY: [ET, CT], LA: [CT], ME: [ET], MD: [ET], MA: [ET], MI: [ET, CT],
  MN: [CT], MS: [CT], MO: [CT], MT: [MT], NE: [CT, MT], NV: [PT, MT], NH: [ET], NJ: [ET], NM: [MT], NY: [ET],
  NC: [ET], ND: [CT, MT], OH: [ET], OK: [CT], OR: [PT, MT], PA: [ET], RI: [ET], SC: [ET], SD: [CT, MT],
  TN: [ET, CT], TX: [CT, MT], UT: [MT], VT: [ET], VA: [ET], WA: [PT], WV: [ET], WI: [CT], WY: [MT],
  PR: ['America/Puerto_Rico'],
}

export const TEXTING_HOURS = { from: 8, until: 21 } as const

export type Hours = { from: number; until: number }

function localHour(at: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).formatToParts(at)
  return Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
}

/** Whether a text may go now, or when it next may. An unknown state can't be checked, so it never may. */
export function textingWindow(
  state: string | null | undefined,
  at: Date,
  hours: Hours = TEXTING_HOURS,
): { ok: true } | { ok: false; unknownState: true } | { ok: false; nextAt: Date } {
  const zones = STATE_ZONES[(state ?? '').trim().toUpperCase()]
  if (!zones) return { ok: false, unknownState: true }
  const inside = (t: Date) =>
    zones.every((z) => {
      const h = localHour(t, z)
      return h >= hours.from && h < hours.until
    })
  if (inside(at)) return { ok: true }
  // The next quarter hour inside the window. It is always within a day.
  const step = 15 * 60_000
  let t = new Date(Math.ceil(at.getTime() / step) * step)
  for (let i = 0; i < 4 * 48 && !inside(t); i++) t = new Date(t.getTime() + step)
  return { ok: false, nextAt: t }
}

// ---- The message as it goes out ----

/** The email footer every automation email carries: who sent it, their postal address, and how to stop. */
export function emailFooter(business: string, postalAddress: string, unsubscribeLink: string): string {
  return `\n\n${business}\n${postalAddress}\nTo stop getting these emails from ${business}, open this link: ${unsubscribeLink}`
}

/** Where an automation email's unsubscribe link points. The id is the send's own unguessable id. */
export function unsubscribeLink(origin: string, locationId: string, sendId: string): string {
  return `${origin.replace(/\/+$/, '')}/api/public/unsubscribe/${locationId}/${sendId}`
}

/** The public web address unsubscribe links use, from PUBLIC_APP_URL. Empty when unset. */
export function publicAppUrl(): string {
  const raw = (process.env.PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[^\s/]+$/.test(raw) ? raw : ''
}

export interface SendDeps {
  db: Database
  resolveEmail?: typeof resolveEmailSender
  resolveSms?: typeof resolveSmsSender
  /** The public web address for unsubscribe links. Defaults to PUBLIC_APP_URL. */
  publicOrigin?: string
}

/** One provider call for an automation send. */
export type AutomationSender = (
  msg: { to: string; toName?: string; subject: string; body: string; headers?: Record<string, string> },
  signal: AbortSignal,
) => Promise<SendResult>

export type SendPlan =
  | { kind: 'skip'; detail: string }
  | {
      kind: 'ready'
      channel: 'sms' | 'email'
      address: string
      optOutKey: string
      /** The text or email body as written in the step, merge fields filled in. */
      body: string
      subject: string | null
      /** For email: the business name and postal address for the footer. */
      footer: { business: string; postalAddress: string; origin: string } | null
      /** When set, texting hours say wait until then. */
      waitUntil: Date | null
      send: AutomationSender
    }

const label = (channel: 'sms' | 'email') => (channel === 'sms' ? 'Text' : 'Email')

/**
 * Decide whether this send step may send now, reading only. Every reason not to send is a plain skip, and a
 * text outside texting hours says when it may go. Order: the contact, its address, opt-outs, the location's
 * provider, then texting hours or the email's postal address and unsubscribe address.
 */
export async function planSend(
  deps: SendDeps,
  locationId: string,
  channel: 'sms' | 'email',
  contact: Contact | null,
  rendered: { body: string; subject: string | null },
  at: Date,
): Promise<SendPlan> {
  const skip = (why: string): SendPlan => ({ kind: 'skip', detail: `${label(channel)} not sent: ${why}` })
  if (!contact) return skip('no contact')
  const blocked = blockedReason(contact)
  if (blocked) return skip(blocked === 'archived' ? 'the contact is archived' : `the contact is tagged "${blocked}"`)
  const raw = (channel === 'email' ? contact.emails[0] : contact.phones[0])?.trim()
  if (!raw) return skip(channel === 'email' ? 'no email address' : 'no phone number')
  const optOutKey = channel === 'email' ? normalizeEmail(raw) : normalizePhone(raw)
  if (channel === 'sms' ? await textsBlocked(deps.db, locationId, contact.id) : await new OptOutsRepo(deps.db, locationId).find('email', optOutKey)) {
    return skip(channel === 'sms' ? 'they texted STOP' : 'they unsubscribed')
  }
  if (!rendered.body.trim()) return skip('the message is empty')

  if (channel === 'sms') {
    const found = await (deps.resolveSms ?? resolveSmsSender)(deps.db, locationId)
    if (!found.ok) return skip(`no texting provider is connected (${found.reason})`)
    const quiet = (await complianceFor(deps.db, locationId)).hours
    const window = textingWindow(contact.state, at, quiet)
    if (!window.ok && 'unknownState' in window) {
      return skip("the contact has no US state, so texting hours (8am to 9pm where they are) can't be checked")
    }
    return {
      kind: 'ready', channel, address: raw, optOutKey, body: rendered.body, subject: null, footer: null,
      waitUntil: window.ok ? null : window.nextAt,
      send: ({ to, body }, signal) => found.sender.sendSms({ to, body, signal }),
    }
  }

  const found = await (deps.resolveEmail ?? resolveEmailSender)(deps.db, locationId)
  if (!found.ok) return skip(`no email provider is connected (${found.reason})`)
  const location = await new LocationsRepo(deps.db).getById(locationId)
  const sending = ((location?.settings as Record<string, unknown> | undefined)?.sending ?? {}) as SendingSettings
  const postalAddress = (sending.postalAddress ?? '').trim()
  if (!postalAddress) return skip('no postal address is set for this business (Settings, Sending)')
  const origin = deps.publicOrigin ?? publicAppUrl()
  if (!origin) return skip('no public web address is set for unsubscribe links (PUBLIC_APP_URL)')
  return {
    kind: 'ready', channel, address: raw, optOutKey, body: rendered.body, subject: rendered.subject ?? '',
    footer: { business: location?.name ?? 'this business', postalAddress, origin },
    waitUntil: null,
    send: ({ to, toName, subject, body, headers }, signal) =>
      found.sender.sendEmail({ to, toName, subject, text: body, headers, signal }),
  }
}
