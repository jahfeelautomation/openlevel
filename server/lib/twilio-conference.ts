import { ProviderError } from './provider-call'

/**
 * The live-call controls for the dialer, over Twilio's REST API in the location's own account
 * (workflows/dialer/CONTEXT.md). Every dialer call is a conference of the team member and the customer, which is what
 * makes hold and transfer possible. The auth token is only a request header and never appears in an error.
 */
export interface DialerClientConfig {
  accountSid: string
  authToken: string
  fetchImpl?: typeof fetch
}

const esc = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** What the team member's browser leg runs: join the room, and end it when they hang up. */
export function agentLegTwiml(room: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial><Conference startConferenceOnEnter="true" endConferenceOnExit="true" beep="false">${esc(room)}</Conference></Dial></Response>`
}
/** What the customer's leg runs: `first` if there is any, then join the same room; if they hang up the call ends. */
export function customerLegTwiml(room: string, first = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${first}<Dial><Conference startConferenceOnEnter="true" endConferenceOnExit="true" beep="false">${esc(room)}</Conference></Dial></Response>`
}

export function createDialerClient(config: DialerClientConfig) {
  const fetchImpl = config.fetchImpl ?? fetch
  const auth = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`
  const base = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}`
  async function call<T>(url: string, body?: Record<string, string>): Promise<T> {
    const res = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: auth, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: body ? new URLSearchParams(body).toString() : undefined,
    })
    if (!res.ok) throw new ProviderError('twilio', res.status)
    return (await res.json()) as T
  }

  async function conferenceSid(room: string): Promise<string> {
    const r = await call<{ conferences?: { sid: string }[] }>(`${base}/Conferences.json?FriendlyName=${encodeURIComponent(room)}&Status=in-progress`)
    const sid = r.conferences?.[0]?.sid
    if (!sid) throw new ProviderError('twilio', 404)
    return sid
  }

  return {
    /** Rings the customer from the location's number into the room. Spends call minutes, by design, when a person dials. */
    async startCustomerLeg(req: { to: string; from: string; room: string; statusCallback?: string; first?: string }): Promise<{ sid: string }> {
      const body: Record<string, string> = { To: req.to, From: req.from, Twiml: customerLegTwiml(req.room, req.first) }
      if (req.statusCallback) {
        body.StatusCallback = req.statusCallback
        body.StatusCallbackMethod = 'POST'
      }
      const r = await call<{ sid?: string }>(`${base}/Calls.json`, body)
      if (!r.sid) throw new Error('twilio call response missing sid')
      return { sid: r.sid }
    },

    /** Where the customer's leg is now, in Twilio's words: queued, ringing, in-progress, completed, busy, no-answer... */
    async callStatus(callSid: string): Promise<string> {
      return (await call<{ status?: string }>(`${base}/Calls/${encodeURIComponent(callSid)}.json`)).status ?? 'unknown'
    },

    /** Puts the customer on hold, or takes them off. The team member keeps hearing the room. */
    async hold(room: string, customerCallSid: string, on: boolean): Promise<void> {
      const conf = await conferenceSid(room)
      await call(`${base}/Conferences/${conf}/Participants/${encodeURIComponent(customerCallSid)}.json`, { Hold: on ? 'true' : 'false' })
    },

    /**
     * Brings a third person into the room, and lets the team member leave without ending the call (a handoff).
     * Returns the new participant's call id.
     */
    async transfer(room: string, customerCallSid: string, to: string, from: string): Promise<{ sid: string }> {
      const conf = await conferenceSid(room)
      const list = await call<{ participants?: { call_sid: string; label?: string }[] }>(`${base}/Conferences/${conf}/Participants.json`)
      const agent = (list.participants ?? []).find((p) => p.call_sid !== customerCallSid && p.label !== 'third')
      if (agent) await call(`${base}/Conferences/${conf}/Participants/${encodeURIComponent(agent.call_sid)}.json`, { EndConferenceOnExit: 'false' })
      const added = await call<{ call_sid?: string }>(`${base}/Conferences/${conf}/Participants.json`, {
        From: from, To: to, EndConferenceOnExit: 'true', EarlyMedia: 'true', Label: 'third',
      })
      return { sid: added.call_sid ?? '' }
    },
  }
}
export type DialerClient = ReturnType<typeof createDialerClient>
