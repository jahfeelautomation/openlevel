import { zValidator } from '@hono/zod-validator'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { resolvePaymentProvider } from '../lib/payments/resolve'
import { resolveReviewSource } from '../lib/reviews/resolve'
import { complianceFor, complianceSchema, saveCompliance } from '../lib/phone-compliance'
import { resolveTwilioAccount } from '../lib/sending/twilio-account'
import { type TwilioA2p, createTwilioA2p } from '../lib/twilio-a2p'
import { inboundSettings, inboundSettingsSchema, saveInboundSettings } from '../lib/inbound-calls'
import { PHONE_FEATURES, phoneSettings, setPhoneFeature } from '../lib/phone-settings'
import { automationSending } from '../lib/sending/automation-send'
import { resolveEmailSender, resolveSmsSender } from '../lib/sending/resolve'
import { OperatorsRepo } from '../repos/operators-repo'
import { resolveSocialPublisher } from '../lib/social/resolve'
import { resolveVoiceProvider } from '../lib/voice/resolve'
import { LocationSettingsRepo } from '../repos/location-settings-repo'

/**
 * The AI Agent settings patch. Every field optional — a PATCH touches only what
 * it sends. The string fields allow empty (clearing persona/instructions reverts
 * the agent to its sane defaults). Facts are trimmed and empties dropped so a
 * trailing blank row from the editor is ignored rather than rejected. The caps
 * are payload-abuse guards on a stored settings blob, not limits on a meaningful
 * business quantity.
 */
const agentPatchSchema = z.object({
  replyMode: z.enum(['approve-first', 'autonomous']).optional(),
  enabled: z.boolean().optional(),
  persona: z.string().trim().max(4000).optional(),
  instructions: z.string().trim().max(8000).optional(),
  facts: z
    .array(z.string().max(1000))
    .max(200)
    .optional()
    .transform((arr) => (arr ? arr.map((f) => f.trim()).filter((f) => f.length > 0) : undefined)),
})

/**
 * AI Agent settings for the current location (GHL "Conversation AI" settings).
 * Mounted behind operatorAuth + locationAccess, so the location is the operator's
 * own. Two safe operations:
 *   - GET  /agent  reads the current reply mode + persona/instructions/facts
 *   - PATCH /agent merges a change atomically (LocationSettingsRepo)
 *
 * The reply mode is the load-bearing safety control: 'approve-first' (the default)
 * makes the agent draft for human approval and withholds all write tools;
 * 'autonomous' lets it act. Changing settings only stores text/flags — it never
 * sends a message or moves money.
 */
/**
 * The Payments settings patch (Module 48). The operator picks WHICH processor
 * the location uses and, for Square, that account's location id. The processor
 * keys themselves are never accepted here — they live in the vault and resolve
 * by name, so a settings write can never leak or store a credential.
 */
const paymentsPatchSchema = z.object({
  provider: z.enum(['stripe', 'square', 'none']).optional(),
  squareLocationId: z.string().trim().max(200).nullish(),
})

/**
 * The Sending settings patch (Module 49). The operator picks WHICH providers
 * carry their campaigns (Brevo email / Twilio SMS) and the sender identity —
 * never the credentials, which live in the vault and resolve by name.
 */
const sendingPatchSchema = z.object({
  emailProvider: z.enum(['brevo', 'none']).optional(),
  fromEmail: z.string().trim().max(320).nullish(),
  fromName: z.string().trim().max(200).nullish(),
  smsProvider: z.enum(['twilio', 'none']).optional(),
  smsFrom: z.string().trim().max(32).nullish(),
  postalAddress: z.string().trim().max(500).nullish(),
  /** The owner's own cell for new-lead texts, in E.164 (+14805551234). Empty clears it. */
  leadAlertTo: z
    .string()
    .trim()
    .regex(/^(\+[1-9]\d{7,14})?$/, 'Use the full number with country code, like +14805551234')
    .nullish()
    .transform((v) => (v === '' ? null : v)),
})

const automationSendingSchema = z.object({ on: z.boolean() })
const phoneSwitchSchema = z.object({ feature: z.enum(PHONE_FEATURES), on: z.boolean() })

/**
 * The Social settings patch (Module 50/51). The operator stores WHICH channels
 * the location publishes as — the Facebook page id, Instagram user id, LinkedIn
 * author URN — plus the Google Business Profile account/location ids that
 * review sync reads from. Only these non-secret ids; the page/access tokens
 * are never accepted here — they live in the vault and resolve by name (D-36).
 */
const socialPatchSchema = z.object({
  facebookPageId: z.string().trim().max(200).nullish(),
  instagramUserId: z.string().trim().max(200).nullish(),
  linkedinAuthorUrn: z.string().trim().max(200).nullish(),
  googleAccountId: z.string().trim().max(200).nullish(),
  googleLocationId: z.string().trim().max(200).nullish(),
})

/** The platforms with real publishing adapters; each gets an honest readout. */
const SOCIAL_PLATFORMS = ['facebook', 'instagram', 'linkedin', 'x'] as const

/**
 * The Voice settings patch (Module 52). The operator picks WHICH voice provider
 * the location uses — Twilio for plain bridge calls (reusing the SMS account),
 * Vapi for the AI voice agent — plus the non-secret numbers/ids. The Twilio
 * token and Vapi key are never accepted here; they live in the vault and
 * resolve by name (D-36).
 */
const voicePatchSchema = z.object({
  provider: z.enum(['twilio', 'vapi', 'none']).optional(),
  fromNumber: z.string().trim().max(32).nullish(),
  operatorNumber: z.string().trim().max(32).nullish(),
  vapiAssistantId: z.string().trim().max(200).nullish(),
  vapiPhoneNumberId: z.string().trim().max(200).nullish(),
})

export function settingsRoute(deps: {
  db: Database
  /** Injectable for tests — defaults to the real settings+vault resolvers. */
  resolvePayments?: typeof resolvePaymentProvider
  resolveEmail?: typeof resolveEmailSender
  resolveSms?: typeof resolveSmsSender
  resolveSocial?: typeof resolveSocialPublisher
  resolveReviews?: typeof resolveReviewSource
  resolveVoice?: typeof resolveVoiceProvider
  /** Injectable for tests: the read-only 10DLC status client. */
  a2pClient?: (cfg: { accountSid: string; authToken: string }) => TwilioA2p
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const resolvePayments = deps.resolvePayments ?? resolvePaymentProvider
  const resolveEmail = deps.resolveEmail ?? resolveEmailSender
  const resolveSms = deps.resolveSms ?? resolveSmsSender
  const resolveSocial = deps.resolveSocial ?? resolveSocialPublisher
  const resolveReviews = deps.resolveReviews ?? resolveReviewSource
  const resolveVoice = deps.resolveVoice ?? resolveVoiceProvider

  async function isOwner(c: Context<AppEnv>): Promise<boolean> {
    const operatorId = c.get('operatorId')
    const operator = operatorId ? await new OperatorsRepo(deps.db).getById(operatorId) : undefined
    return operator?.role === 'owner'
  }

  /** Per-channel honest readout: connected only when the chosen provider's
   *  keys actually resolve, with the refusal reason when they don't. */
  async function sendingStatus(loc: string) {
    const [email, sms] = await Promise.all([resolveEmail(deps.db, loc), resolveSms(deps.db, loc)])
    return {
      email: email.ok ? { connected: true } : { connected: false, reason: email.reason },
      sms: sms.ok ? { connected: true } : { connected: false, reason: sms.reason },
    }
  }

  app.get('/agent', async (c) => {
    const loc = c.get('locationId')
    const view = await new LocationSettingsRepo(deps.db, loc).getAgentSettings()
    return c.json(view)
  })

  app.patch('/agent', zValidator('json', agentPatchSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    const repo = new LocationSettingsRepo(deps.db, loc)
    // Letting the assistant answer customers by itself removes the person who approves each reply, so only an owner
    // can turn it on (the same rule as automation sending). Anyone can turn it back to approve-first, and saving the
    // page with the mode unchanged is never refused.
    if (input.replyMode === 'autonomous' && (await repo.getAgentSettings()).replyMode !== 'autonomous' && !(await isOwner(c))) {
      return c.json({ error: 'Only an owner can let the assistant reply to customers by itself.' }, 403)
    }
    const view = await repo.updateAgentSettings(input)
    return c.json({ ok: true, ...view })
  })

  // Payments (Module 48): which processor this location connected. `connected`
  // is the honest readout — true only when the chosen provider's keys actually
  // resolve, so the UI can say "connected" without lying about missing keys.
  app.get('/payments', async (c) => {
    const loc = c.get('locationId')
    const view = await new LocationSettingsRepo(deps.db, loc).getPaymentsSettings()
    const resolved = await resolvePayments(deps.db, loc)
    return c.json({ ...view, connected: resolved.ok, ...(resolved.ok ? {} : { reason: resolved.reason }) })
  })

  app.patch('/payments', zValidator('json', paymentsPatchSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    const view = await new LocationSettingsRepo(deps.db, loc).updatePaymentsSettings(input)
    const resolved = await resolvePayments(deps.db, loc)
    return c.json({ ok: true, ...view, connected: resolved.ok, ...(resolved.ok ? {} : { reason: resolved.reason }) })
  })

  // Sending (Module 49): which providers carry this location's campaigns.
  app.get('/sending', async (c) => {
    const loc = c.get('locationId')
    const view = await new LocationSettingsRepo(deps.db, loc).getSendingSettings()
    return c.json({ ...view, ...(await sendingStatus(loc)) })
  })

  app.patch('/sending', zValidator('json', sendingPatchSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    const repo = new LocationSettingsRepo(deps.db, loc)
    // Which provider carries this business's texts and emails, and the number and address they come from, decide
    // what goes out in the business's name, so only an owner can change them. Saving the page with them unchanged
    // (or changing the sender name, postal address or alert number) is never refused.
    const guarded = [input.emailProvider, input.smsProvider, input.fromEmail, input.smsFrom].some((v) => v !== undefined)
    const current = guarded ? await repo.getSendingSettings() : undefined
    const same = (a: string | null | undefined, b: string | null) => a === undefined || (a || null) === (b?.trim() || null)
    const changesSender =
      current !== undefined &&
      (!same(input.emailProvider, current.emailProvider) ||
      !same(input.smsProvider, current.smsProvider) ||
      !same(input.fromEmail, current.fromEmail) ||
      !same(input.smsFrom, current.smsFrom))
    if (changesSender && !(await isOwner(c))) {
      return c.json({ error: 'Only an owner can change which service sends texts and emails, or the number and address they come from.' }, 403)
    }
    const view = await repo.updateSendingSettings(input)
    return c.json({ ok: true, ...view, ...(await sendingStatus(loc)) })
  })

  // Automation sending (workflows/automation-send/CONTEXT.md): off unless an owner turns it on. With it off,
  // automation text and email steps are only logged. Agents and the assistant have no tool for it, and an
  // operator whose role is not owner (such as the agents login) is refused.
  app.get('/automation-sending', async (c) => {
    const loc = c.get('locationId')
    const setting = await automationSending(deps.db, loc)
    let changedByName: string | null = null
    if (setting.changedBy) changedByName = (await new OperatorsRepo(deps.db).getById(setting.changedBy))?.name ?? null
    return c.json({ on: setting.on, changedAt: setting.changedAt, changedBy: changedByName, ...(await sendingStatus(loc)) })
  })

  app.put('/automation-sending', zValidator('json', automationSendingSchema), async (c) => {
    const loc = c.get('locationId')
    const operatorId = c.get('operatorId')
    const operator = operatorId ? await new OperatorsRepo(deps.db).getById(operatorId) : undefined
    if (operator?.role !== 'owner') {
      return c.json({ error: 'Only an owner can turn automation sending on or off.' }, 403)
    }
    await new LocationSettingsRepo(deps.db, loc).setAutomationSending(c.req.valid('json').on, operator.id)
    const setting = await automationSending(deps.db, loc)
    return c.json({ ok: true, on: setting.on, changedAt: setting.changedAt, changedBy: operator.name ?? null })
  })

  // Phone and text switches (workflows/two-way-sms/CONTEXT.md): all off unless an owner turns one on. Agents and
  // the assistant have no tool for it, and an operator whose role is not owner (the agents login) is refused.
  app.get('/phone', async (c) => {
    const settings = await phoneSettings(deps.db, c.get('locationId'))
    return c.json({ switches: settings })
  })

  app.put('/phone', zValidator('json', phoneSwitchSchema), async (c) => {
    const loc = c.get('locationId')
    const operatorId = c.get('operatorId')
    const operator = operatorId ? await new OperatorsRepo(deps.db).getById(operatorId) : undefined
    if (operator?.role !== 'owner') return c.json({ error: 'Only an owner can turn phone and text features on or off.' }, 403)
    const { feature, on } = c.req.valid('json')
    await setPhoneFeature(deps.db, loc, feature, on, operator.id)
    return c.json({ ok: true, switches: await phoneSettings(deps.db, loc) })
  })

  // How the location answers calls to its own number: ring-to number, hours, greeting, recording notice, text-back.
  // Saving it never turns calls on (that is the owner-only switch above). Only an owner can change it.
  app.get('/phone-inbound', async (c) => c.json({ settings: await inboundSettings(deps.db, c.get('locationId')) }))

  app.put('/phone-inbound', zValidator('json', inboundSettingsSchema), async (c) => {
    const loc = c.get('locationId')
    const operatorId = c.get('operatorId')
    const operator = operatorId ? await new OperatorsRepo(deps.db).getById(operatorId) : undefined
    if (operator?.role !== 'owner') return c.json({ error: 'Only an owner can change how calls are answered.' }, 403)
    await saveInboundSettings(deps.db, loc, c.req.valid('json'))
    return c.json({ ok: true, settings: await inboundSettings(deps.db, loc) })
  })

  // Texting rules a location can only make stricter: quiet hours inside the federal 8am to 9pm window, and the HELP
  // reply. Only an owner changes them. Contract: workflows/phone-compliance/CONTEXT.md
  app.get('/phone-compliance', async (c) => {
    const { locationName, ...v } = await complianceFor(deps.db, c.get('locationId'))
    return c.json({ settings: v, locationName })
  })

  app.put('/phone-compliance', zValidator('json', complianceSchema), async (c) => {
    const loc = c.get('locationId')
    const operatorId = c.get('operatorId')
    const operator = operatorId ? await new OperatorsRepo(deps.db).getById(operatorId) : undefined
    if (operator?.role !== 'owner') return c.json({ error: 'Only an owner can change texting rules.' }, 403)
    // The patch is checked together with what is already saved, so changing one end of the hours can never leave a
    // backwards pair that quietly resets the owner's other choice.
    const patch = c.req.valid('json')
    const current = await complianceFor(deps.db, loc)
    const merged = complianceSchema.safeParse({ quietFrom: patch.quietFrom ?? current.hours.from, quietUntil: patch.quietUntil ?? current.hours.until })
    if (!merged.success) return c.json({ error: 'Quiet hours must end after they start, inside 8am to 9pm.' }, 400)
    await saveCompliance(deps.db, loc, patch)
    const { locationName: _n, ...v } = await complianceFor(deps.db, loc)
    return c.json({ ok: true, settings: v })
  })

  // A2P 10DLC registration status, read from the location's own Twilio account. Read-only and free. Registering
  // (brand and campaign fees) is not done here.
  app.get('/phone-compliance/a2p', async (c) => {
    const account = await resolveTwilioAccount(deps.db, c.get('locationId'))
    if (!account.ok) return c.json({ summary: 'unknown', reason: account.reason })
    try {
      return c.json(await (deps.a2pClient ?? ((cfg) => createTwilioA2p(cfg)))({ accountSid: account.accountSid, authToken: account.authToken }).status())
    } catch (err) {
      const status = (err as { status?: number }).status
      const reason = status === 401 || status === 403 ? 'Twilio refused the saved keys. They may have changed.' : 'Twilio did not answer. Try again.'
      return c.json({ summary: 'unknown', reason }, 502)
    }
  })

  /** Per-platform honest readout: connected only when the channel's ids +
   *  vault key actually build a working publisher, with the refusal reason
   *  when they don't. google_business has no publish adapter — its readout
   *  comes from the review-sync resolver instead (Module 51). */
  async function socialStatus(loc: string) {
    const entries = await Promise.all([
      ...SOCIAL_PLATFORMS.map(async (platform) => {
        const r = await resolveSocial(deps.db, loc, platform)
        return [platform, r.ok ? { connected: true } : { connected: false, reason: r.reason }] as const
      }),
      (async () => {
        const r = await resolveReviews(deps.db, loc, 'google')
        return ['google_business', r.ok ? { connected: true } : { connected: false, reason: r.reason }] as const
      })(),
    ])
    return Object.fromEntries(entries)
  }

  // Social (Module 50): the channel ids this location publishes as.
  app.get('/social', async (c) => {
    const loc = c.get('locationId')
    const view = await new LocationSettingsRepo(deps.db, loc).getSocialSettings()
    return c.json({ ...view, channels: await socialStatus(loc) })
  })

  app.patch('/social', zValidator('json', socialPatchSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    const view = await new LocationSettingsRepo(deps.db, loc).updateSocialSettings(input)
    return c.json({ ok: true, ...view, channels: await socialStatus(loc) })
  })

  // Voice (Module 52): which voice provider this location connected. Same
  // honest readout as payments — connected only when the chosen provider's
  // keys + numbers actually resolve into a working adapter.
  app.get('/voice', async (c) => {
    const loc = c.get('locationId')
    const view = await new LocationSettingsRepo(deps.db, loc).getVoiceSettings()
    const resolved = await resolveVoice(deps.db, loc)
    return c.json({ ...view, connected: resolved.ok, ...(resolved.ok ? {} : { reason: resolved.reason }) })
  })

  app.patch('/voice', zValidator('json', voicePatchSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    const view = await new LocationSettingsRepo(deps.db, loc).updateVoiceSettings(input)
    const resolved = await resolveVoice(deps.db, loc)
    return c.json({ ok: true, ...view, connected: resolved.ok, ...(resolved.ok ? {} : { reason: resolved.reason }) })
  })

  return app
}
