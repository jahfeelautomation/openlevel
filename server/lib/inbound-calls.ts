import { z } from 'zod'
import type { Database } from '../db/database'
import { LocationsRepo } from '../repos/locations-repo'

/**
 * How a location answers calls to its own number (workflows/inbound-calls/CONTEXT.md). Lives under
 * `settings.phoneInbound`, apart from the on/off switch in `settings.phone`, so editing the greeting can never turn
 * calls on. Nothing here is a secret.
 */
export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

export const inboundSettingsSchema = z.object({
  /** Where an open-hours call rings (E.164). Without it every call goes to voicemail. */
  forwardTo: z.string().trim().regex(/^\+\d{8,15}$/).nullable().optional(),
  timezone: z.string().trim().max(64).optional(),
  /** Per day: [open, close] as HH:MM, or null for closed. Missing hours means always open. */
  hours: z.record(z.enum(DAYS), z.tuple([hhmm, hhmm]).nullable()).nullable().optional(),
  greeting: z.string().trim().max(500).optional(),
  record: z.object({ on: z.boolean(), notice: z.string().trim().max(500) }).optional(),
  textBack: z.object({ on: z.boolean(), message: z.string().trim().max(320) }).optional(),
})
export type InboundSettingsPatch = z.infer<typeof inboundSettingsSchema>

export interface InboundSettings {
  forwardTo: string | null
  timezone: string
  hours: Partial<Record<(typeof DAYS)[number], [string, string] | null>> | null
  greeting: string
  record: { on: boolean; notice: string }
  textBack: { on: boolean; message: string }
}

export const DEFAULT_GREETING = 'Sorry we missed your call. Please leave a message after the beep.'
export const DEFAULT_RECORD_NOTICE = 'This call may be recorded for quality and training.'

export function readInboundSettings(settings: unknown): InboundSettings {
  const raw = (((settings as Record<string, unknown> | null | undefined)?.phoneInbound ?? {}) as Partial<InboundSettings>)
  const parsed = inboundSettingsSchema.safeParse(raw)
  const v: InboundSettingsPatch = parsed.success ? parsed.data : {}
  return {
    forwardTo: v.forwardTo ?? null,
    timezone: v.timezone || 'America/New_York',
    hours: v.hours ?? null,
    greeting: v.greeting || DEFAULT_GREETING,
    // Recording needs the switch AND words to say to the caller first. No notice means no recording.
    record: { on: v.record?.on === true && !!v.record.notice, notice: v.record?.notice || DEFAULT_RECORD_NOTICE },
    textBack: { on: v.textBack?.on === true && !!v.textBack.message, message: v.textBack?.message ?? '' },
  }
}

export async function inboundSettings(db: Database, locationId: string): Promise<InboundSettings> {
  const location = await new LocationsRepo(db).getById(locationId)
  return readInboundSettings(location?.settings)
}

export async function saveInboundSettings(db: Database, locationId: string, patch: InboundSettingsPatch): Promise<void> {
  await db.query(
    `UPDATE locations
        SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{phoneInbound}',
              COALESCE(settings -> 'phoneInbound', '{}'::jsonb) || $2::jsonb, true)
      WHERE id = $1`,
    [locationId, JSON.stringify(patch)],
  )
}

/** Is the business open at this moment, in its own time zone? No hours set means always open. */
export function openNow(s: InboundSettings, at: Date): boolean {
  if (!s.hours) return true
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: s.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  } catch {
    return false // an unreadable time zone never opens the phone
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const day = DAYS[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))]
  const today = day ? s.hours[day] : null
  if (!today) return false
  const now = `${get('hour')}:${get('minute')}`
  return now >= today[0] && now < today[1]
}

const esc = (v: string) =>
  v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
const xml = (inner: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`

export const hangupTwiml = () => xml('<Hangup/>')

export function voicemailTwiml(s: InboundSettings, base: string): string {
  return xml(
    `<Say>${esc(s.greeting)}</Say>` +
      `<Record maxLength="120" playBeep="true" action="${esc(`${base}/voicemail-done`)}" ` +
      `transcribe="true" transcribeCallback="${esc(`${base}/transcription`)}"/>` +
      `<Hangup/>`,
  )
}

export function ringTwiml(s: InboundSettings, base: string): string {
  const notice = s.record.on ? `<Say>${esc(s.record.notice)}</Say>` : ''
  const rec = s.record.on
    ? ` record="record-from-answer-dual" recordingStatusCallback="${esc(`${base}/recording`)}" recordingStatusCallbackEvent="completed"`
    : ''
  return xml(
    `${notice}<Dial timeout="20" answerOnBridge="true" action="${esc(`${base}/dial-done`)}"${rec}>` +
      `<Number>${esc(s.forwardTo ?? '')}</Number></Dial>`,
  )
}

/** Only Twilio's own https hosts are kept as a recording address. */
export function twilioMediaUrl(raw: string | null): string | null {
  return raw && /^https:\/\/[a-z0-9.-]+\.twilio\.com\//i.test(raw) ? raw : null
}
