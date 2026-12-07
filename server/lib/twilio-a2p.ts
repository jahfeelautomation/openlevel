import { ProviderError } from './provider-call'

/**
 * Read-only look at a location's A2P 10DLC registration in its own Twilio account (workflows/phone-compliance). Free.
 * Registering (brand and campaign fees) is not here: that spends money and is Bryan's.
 */
export interface A2pStatus {
  summary: 'registered' | 'pending' | 'brand_approved' | 'failed' | 'not_registered'
  brands: { sid: string; status: string; brandType: string | null; failureReason: string | null }[]
  campaigns: { sid: string; messagingServiceSid: string; status: string; useCase: string | null; errors: string[] }[]
}

export function createTwilioA2p(config: { accountSid: string; authToken: string; fetchImpl?: typeof fetch }) {
  const fetchImpl = config.fetchImpl ?? fetch
  const auth = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`
  async function get<T>(url: string): Promise<T> {
    const res = await fetchImpl(url, { headers: { authorization: auth } })
    if (!res.ok) throw new ProviderError('twilio', res.status)
    return (await res.json()) as T
  }
  return {
    async status(): Promise<A2pStatus> {
      const brandsRes = await get<{ data?: Record<string, any>[] }>('https://messaging.twilio.com/v1/a2p/BrandRegistrations?PageSize=100')
      const brands = (brandsRes.data ?? []).map((b) => ({
        sid: String(b.sid), status: String(b.status ?? 'UNKNOWN'), brandType: b.brand_type ?? null, failureReason: Array.isArray(b.failure_reason) ? b.failure_reason.join(', ') : (b.failure_reason ?? null),
      }))
      const svc = await get<{ services?: Record<string, any>[] }>('https://messaging.twilio.com/v1/Services?PageSize=100')
      const campaigns: A2pStatus['campaigns'] = []
      for (const s of svc.services ?? []) {
        const r = await get<{ compliance?: Record<string, any>[] }>(`https://messaging.twilio.com/v1/Services/${encodeURIComponent(String(s.sid))}/Compliance/Usa2p?PageSize=100`).catch((err: unknown) => {
          // A service with no registration answers 404. Any other failure must not read as "not registered".
          if (err instanceof ProviderError && err.status === 404) return { compliance: [] }
          throw err
        })
        for (const c of r.compliance ?? []) {
          campaigns.push({ sid: String(c.sid), messagingServiceSid: String(s.sid), status: String(c.campaign_status ?? 'UNKNOWN'), useCase: c.us_app_to_person_usecase ?? null, errors: Array.isArray(c.errors) ? c.errors.map(String) : [] })
        }
      }
      const up = (v: string) => v.toUpperCase()
      const summary: A2pStatus['summary'] = campaigns.some((c) => up(c.status) === 'VERIFIED')
        ? 'registered'
        : campaigns.some((c) => up(c.status) === 'IN_PROGRESS') || brands.some((b) => ['PENDING', 'IN_REVIEW'].includes(up(b.status)))
          ? 'pending'
          : campaigns.some((c) => up(c.status) === 'FAILED') || brands.some((b) => up(b.status) === 'FAILED')
            ? 'failed'
            : brands.some((b) => up(b.status) === 'APPROVED')
              ? 'brand_approved'
              : 'not_registered'
      return { summary, brands, campaigns }
    },
  }
}
export type TwilioA2p = ReturnType<typeof createTwilioA2p>
