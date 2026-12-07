import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { hangupTwiml, inboundSettings, openNow, ringTwiml, twilioMediaUrl, voicemailTwiml } from '../lib/inbound-calls'
import { missedCallTextback } from '../lib/missed-call-textback'
import { publicOrigin } from '../lib/public-origin'
import { admitTwilio } from '../lib/twilio-webhook'
import { CallsRepo } from '../repos/calls-repo'

const xmlResponse = (c: { text: (b: string, s: 200, h: Record<string, string>) => Response }, body: string) =>
  c.text(body, 200, { 'content-type': 'text/xml' })

export interface InboundVoiceDeps {
  db: Database
  dispatch?: WorkflowDispatch
  /** Injectable for tests: the HTTP call to Twilio for the missed-call text. */
  fetchImpl?: typeof fetch
  /** Injectable for tests: the clock. */
  now?: () => Date
}

/**
 * Public Twilio voice webhooks for calls TO a location's own number (workflows/inbound-calls/CONTEXT.md). Mounted
 * under /api/public/voice/inbound with NO session auth: the location's own Twilio signature is the only credential,
 * and the location's "inbound calls" switch must be on (else 404).
 *
 *   POST /twilio/:locationId                a call comes in: ring the team in open hours, else take a message
 *   POST /twilio/:locationId/dial-done      the ring ended: hang up if answered, else take a message
 *   POST /twilio/:locationId/voicemail-done the message was left (or the caller hung up)
 *   POST /twilio/:locationId/transcription  Twilio's transcript of the message
 *   POST /twilio/:locationId/recording      the recording of a consented, answered call
 */
export function inboundVoiceRoute(deps: InboundVoiceDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const admit = (c: Parameters<typeof admitTwilio>[0]) => admitTwilio(c, deps.db, 'inbound_calls')

  const baseOf = (c: Parameters<typeof publicOrigin>[0], loc: string) => `${publicOrigin(c)}/api/public/voice/inbound/twilio/${loc}`

  app.post('/twilio/:locationId', async (c) => {
    const a = await admit(c)
    if (a instanceof Response) return a
    const sid = a.params.get('CallSid')
    const from = a.params.get('From')
    if (!sid || !from) return c.json({ ok: true, ignored: true })
    const calls = new CallsRepo(deps.db, a.locationId)
    await calls.upsertExternal({
      provider: 'twilio',
      externalId: sid,
      direction: 'inbound',
      status: 'ringing',
      fromNumber: from,
      toNumber: a.params.get('To'),
    })
    const settings = await inboundSettings(deps.db, a.locationId)
    const base = baseOf(c, a.locationId)
    if (settings.forwardTo && openNow(settings, (deps.now ?? (() => new Date()))())) return xmlResponse(c, ringTwiml(settings, base))
    return xmlResponse(c, voicemailTwiml(settings, base))
  })

  app.post('/twilio/:locationId/dial-done', async (c) => {
    const a = await admit(c)
    if (a instanceof Response) return a
    const answered = a.params.get('DialCallStatus') === 'completed'
    if (answered) return xmlResponse(c, hangupTwiml())
    const settings = await inboundSettings(deps.db, a.locationId)
    return xmlResponse(c, voicemailTwiml(settings, baseOf(c, a.locationId)))
  })

  app.post('/twilio/:locationId/voicemail-done', async (c) => {
    const a = await admit(c)
    if (a instanceof Response) return a
    const sid = a.params.get('CallSid')
    if (!sid) return xmlResponse(c, hangupTwiml())
    const url = twilioMediaUrl(a.params.get('RecordingUrl'))
    const length = Number(a.params.get('RecordingDuration') ?? '0') || 0
    const left = !!url && length > 0
    const calls = new CallsRepo(deps.db, a.locationId)
    const { call } = await calls.upsertExternal({
      provider: 'twilio',
      externalId: sid,
      direction: 'inbound',
      status: left ? 'voicemail' : 'no-answer',
      fromNumber: a.params.get('From'),
      toNumber: a.params.get('To'),
      durationSeconds: left ? length : null,
      recordingUrl: left ? url : null,
    })
    // The caller is a contact before the history row is written, so an unknown caller's message is on a contact too.
    await missedCallTextback(deps.db, a.locationId, call, { fetchImpl: deps.fetchImpl, now: deps.now?.() })
    const linked = (await calls.get(call.id)) ?? call
    await calls.recordHistory(linked.id)
    return xmlResponse(c, hangupTwiml())
  })

  app.post('/twilio/:locationId/transcription', async (c) => {
    const a = await admit(c)
    if (a instanceof Response) return a
    const sid = a.params.get('CallSid')
    const text = (a.params.get('TranscriptionText') ?? '').trim()
    if (!sid || !text || a.params.get('TranscriptionStatus') === 'failed') return c.json({ ok: true, ignored: true })
    const calls = new CallsRepo(deps.db, a.locationId)
    const { call } = await calls.upsertExternal({
      provider: 'twilio',
      externalId: sid,
      direction: 'inbound',
      status: 'voicemail',
      transcript: text,
    })
    await calls.recordHistory(call.id)
    return c.json({ ok: true })
  })

  app.post('/twilio/:locationId/recording', async (c) => {
    const a = await admit(c)
    if (a instanceof Response) return a
    // A recording is kept only while the location still has recording on, with its notice.
    const settings = await inboundSettings(deps.db, a.locationId)
    const sid = a.params.get('CallSid')
    const url = twilioMediaUrl(a.params.get('RecordingUrl'))
    if (!settings.record.on || !sid || !url) return c.json({ ok: true, ignored: true })
    const { call } = await new CallsRepo(deps.db, a.locationId).upsertExternal({
      provider: 'twilio',
      externalId: sid,
      direction: 'inbound',
      status: 'in-progress',
      recordingUrl: url,
    })
    return c.json({ ok: true, id: call.id })
  })

  return app
}
