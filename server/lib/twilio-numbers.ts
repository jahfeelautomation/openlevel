import { ProviderError } from './provider-call'

/**
 * Twilio's number APIs for one location's own account (workflows/phone-numbers/CONTEXT.md). Reads are free. `buy`,
 * `connectWebhooks` and `submitPort` change the account (and `buy` spends money), so nothing calls them without an
 * owner, the Numbers switch and a typed confirmation: the route enforces that, this file only speaks HTTP. The auth
 * token is used for the request header and never appears in an error.
 */
export interface TwilioNumbersConfig {
  accountSid: string
  authToken: string
  fetchImpl?: typeof fetch
}

export interface OwnedNumber {
  sid: string
  e164: string
  friendlyName: string | null
  voiceUrl: string | null
  smsUrl: string | null
}
export interface AvailableNumber {
  e164: string
  friendlyName: string | null
  locality: string | null
  region: string | null
  capabilities: { voice: boolean; sms: boolean; mms: boolean }
}

export function createTwilioNumbers(config: TwilioNumbersConfig) {
  const fetchImpl = config.fetchImpl ?? fetch
  const auth = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`
  const base = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}`

  async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await fetchImpl(url, { ...init, headers: { authorization: auth, ...(init.headers ?? {}) } })
    if (!res.ok) throw new ProviderError('twilio', res.status)
    return (await res.json()) as T
  }
  const form = (p: Record<string, string>) => ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(p).toString(),
  })

  return {
    async listOwned(): Promise<OwnedNumber[]> {
      const data = await call<{ incoming_phone_numbers?: Record<string, string | null>[] }>(`${base}/IncomingPhoneNumbers.json?PageSize=1000`)
      return (data.incoming_phone_numbers ?? []).map((n) => ({
        sid: String(n.sid),
        e164: String(n.phone_number),
        friendlyName: n.friendly_name ?? null,
        voiceUrl: n.voice_url || null,
        smsUrl: n.sms_url || null,
      }))
    },

    async searchAvailable(q: { country: string; areaCode?: string; contains?: string; limit?: number }): Promise<AvailableNumber[]> {
      const p = new URLSearchParams({ PageSize: String(Math.min(q.limit ?? 10, 20)), SmsEnabled: 'true', VoiceEnabled: 'true' })
      if (q.areaCode) p.set('AreaCode', q.areaCode)
      if (q.contains) p.set('Contains', q.contains)
      const data = await call<{ available_phone_numbers?: Record<string, any>[] }>(
        `${base}/AvailablePhoneNumbers/${encodeURIComponent(q.country)}/Local.json?${p.toString()}`,
      )
      return (data.available_phone_numbers ?? []).map((n) => ({
        e164: String(n.phone_number),
        friendlyName: n.friendly_name ?? null,
        locality: n.locality ?? null,
        region: n.region ?? null,
        capabilities: { voice: !!n.capabilities?.voice, sms: !!n.capabilities?.SMS, mms: !!n.capabilities?.MMS },
      }))
    },

    /** SPENDS MONEY: buys the number on the account. Only the route's owner + switch + confirmation reach this. */
    async buy(e164: string): Promise<OwnedNumber> {
      const n = await call<Record<string, string | null>>(`${base}/IncomingPhoneNumbers.json`, form({ PhoneNumber: e164 }))
      if (!n.sid) throw new Error('twilio buy response missing sid')
      return { sid: String(n.sid), e164: String(n.phone_number ?? e164), friendlyName: n.friendly_name ?? null, voiceUrl: null, smsUrl: null }
    },

    /** Points the number's incoming call and text webhooks at OpenLevel. Changes a live number. */
    async connectWebhooks(sid: string, urls: { voiceUrl: string; smsUrl: string; callStatusUrl: string }): Promise<void> {
      await call(`${base}/IncomingPhoneNumbers/${encodeURIComponent(sid)}.json`, form({
        // An app sid wins over a plain URL, so both are cleared. StatusCallback on a number is the CALL status callback.
        VoiceApplicationSid: '', SmsApplicationSid: '',
        VoiceUrl: urls.voiceUrl, VoiceMethod: 'POST', SmsUrl: urls.smsUrl, SmsMethod: 'POST',
        StatusCallback: urls.callStatusUrl, StatusCallbackMethod: 'POST',
      }))
    },

    /**
     * Starts a port-in with Twilio's Porting API. The carrier PIN and account number are passed through and never
     * saved. NOT yet proven against a real port: the first real one must be checked by a person.
     */
    async submitPort(req: {
      numbers: string[]
      customerName: string
      customerType: 'Business' | 'Individual'
      losingCarrierAccountNumber: string
      losingCarrierPin?: string
      addressSid?: string
      notificationEmails: string[]
      targetPortInDate?: string
    }): Promise<{ sid: string }> {
      const body = {
        account_sid: config.accountSid,
        notification_emails: req.notificationEmails,
        target_port_in_date: req.targetPortInDate,
        losing_carrier_information: {
          customer_name: req.customerName,
          customer_type: req.customerType,
          account_number: req.losingCarrierAccountNumber,
          account_telephone_number: req.numbers[0],
          ...(req.addressSid ? { address_sid: req.addressSid } : {}),
        },
        phone_numbers: req.numbers.map((phone_number) => ({ phone_number, ...(req.losingCarrierPin ? { pin: req.losingCarrierPin } : {}) })),
      }
      const res = await fetchImpl('https://numbers.twilio.com/v1/Porting/PortIn', {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new ProviderError('twilio', res.status)
      const data = (await res.json()) as { port_in_request_sid?: string }
      if (!data.port_in_request_sid) throw new Error('twilio port response missing sid')
      return { sid: data.port_in_request_sid }
    },
  }
}
export type TwilioNumbers = ReturnType<typeof createTwilioNumbers>
