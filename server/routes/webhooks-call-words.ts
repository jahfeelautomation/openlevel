import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { type OnCallWords, recordFinishedCall } from '../lib/call-triggers'
import { inboundSettings } from '../lib/inbound-calls'
import { admitTwilio } from '../lib/twilio-webhook'
import type { Notify } from '../notifications/people-alerts'
import { CallsRepo } from '../repos/calls-repo'

/**
 * What is said on a call, sent by Twilio a sentence at a time (workflows/call-words/CONTEXT.md). Public and signed, and
 * 404 until the location turned "Turn calls into text" on with a notice to say. Used by every kind of call.
 *
 *   POST /twilio/:locationId
 */
export function callWordsRoute(deps: { db: Database; dispatch?: WorkflowDispatch; notify?: Notify; onCallWords?: OnCallWords }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.post('/twilio/:locationId', async (c) => {
    const a = await admitTwilio(c, deps.db, async (db, id) => (await inboundSettings(db, id)).transcribe.on)
    if (a instanceof Response) return a
    const sid = a.params.get('CallSid')
    const event = a.params.get('TranscriptionEvent')
    const calls = new CallsRepo(deps.db, a.locationId)
    if (sid && event === 'transcription-content') {
      const words = whatWasSaid(a.params)
      // Nothing is shown until the call is over, but a line that arrives after that is still added.
      if (words) {
        await calls.hear(sid, words)
        await calls.writeDown(sid, false)
      }
    }
    if (sid && event === 'transcription-stopped') {
      const id = await calls.writeDown(sid, true)
      if (id) await recordFinishedCall(deps.db, a.locationId, id, deps.dispatch, deps.notify, deps.onCallWords)
    }
    if (event === 'transcription-error') console.error('call words failed', a.params.get('TranscriptionErrorCode') ?? 'unknown')
    return c.json({ ok: true })
  })

  return app
}

/** One finished sentence, or null. The inbound track is always the person on this leg, which is always the customer. */
function whatWasSaid(p: URLSearchParams): { place: number; who: 'customer' | 'business'; words: string } | null {
  const place = Number(p.get('SequenceId'))
  if (p.get('Final') !== 'true' || !Number.isSafeInteger(place) || place < 0 || place > 2_000_000_000) return null
  try {
    const { transcript } = JSON.parse(p.get('TranscriptionData') ?? '') as { transcript?: unknown }
    const words = typeof transcript === 'string' ? transcript.replace(/\s+/g, ' ').trim().slice(0, 5000) : ''
    return words ? { place, who: p.get('Track') === 'outbound_track' ? 'business' : 'customer', words } : null
  } catch {
    return null
  }
}
