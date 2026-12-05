import { zValidator } from '@hono/zod-validator'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import {
  type CampaignSendDeps,
  type CampaignSender,
  planRecipients,
  resolveCampaignSender,
  sendWaitingRecipients,
} from '../lib/sending/campaign-send'
import { publicOrigin } from '../lib/public-origin'
import { LocationsRepo } from '../repos/locations-repo'
import { CampaignRecipientsRepo, noDelivery } from '../repos/campaign-recipients-repo'
import { type Campaign, CampaignsRepo } from '../repos/campaigns-repo'
import { ContactListsRepo } from '../repos/contact-lists-repo'
import { ContactsRepo } from '../repos/contacts-repo'
import { OptOutsRepo } from '../repos/opt-outs-repo'
import { CustomValuesRepo } from '../repos/custom-values-repo'

const CHANNELS = ['sms', 'email'] as const

const createCampaignSchema = z.object({
  name: z.string().min(1),
  channel: z.enum(CHANNELS).default('sms'),
  subject: z.string().nullable().optional(),
  body: z.string().min(1),
  audienceTag: z.string().nullable().optional(),
  /** A saved contact list instead of a tag (workflows/contact-lists). Not both. */
  audienceListId: z.string().min(1).nullable().optional(),
})

// Cap a single blast so an accidental "all contacts" send can't fan out unbounded.
const MAX_AUDIENCE = 5000

const ALREADY_STARTED = 'This campaign was already started.'
const CANNOT_CONTINUE = 'This campaign is still sending or has nothing to continue.'

/**
 * Marketing campaigns for the current location. Mounted behind operatorAuth +
 * locationAccess. Messages go out through the LOCATION's own provider (Brevo
 * email / Twilio SMS). With no provider connected, sending is a 409 and nothing
 * changes. POST /:id/send starts a draft once. POST /:id/continue is for a send
 * that stopped partway. Rules: workflows/campaign-send/CONTEXT.md
 */
export function campaignsRoute(deps: CampaignSendDeps & { db: Database }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  /** Send to everyone still waiting, then report what is saved. */
  const run = async (
    c: Context<AppEnv>,
    loc: string,
    send: CampaignSender,
    campaign: Campaign,
    customValues: Record<string, string>,
  ) => {
    const location = await new LocationsRepo(deps.db).getById(loc)
    await sendWaitingRecipients(deps, send, campaign, customValues, {
      origin: publicOrigin(c),
      business: location?.name ?? 'us',
    })
    const campaigns = new CampaignsRepo(deps.db, loc)
    const updated = (await campaigns.finish(campaign.id)) ?? (await campaigns.get(campaign.id))
    const counts = await new CampaignRecipientsRepo(deps.db, loc).countsByCampaign()
    return { ok: true, campaign: updated, delivery: counts.get(campaign.id) ?? noDelivery() }
  }

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    const campaigns = await new CampaignsRepo(deps.db, loc).list()
    const counts = await new CampaignRecipientsRepo(deps.db, loc).countsByCampaign()
    return c.json({ campaigns: campaigns.map((x) => ({ ...x, delivery: counts.get(x.id) ?? noDelivery() })) })
  })

  app.post('/', zValidator('json', createCampaignSchema), async (c) => {
    const loc = c.get('locationId')
    const input = c.req.valid('json')
    if (input.audienceListId) {
      if (input.audienceTag) return c.json({ error: 'Choose a tag or a saved list for the audience, not both.' }, 400)
      if (!(await new ContactListsRepo(deps.db, loc).get(input.audienceListId))) {
        return c.json({ error: 'That saved list is not in this location.' }, 400)
      }
    }
    const campaign = await new CampaignsRepo(deps.db, loc).create(input)
    return c.json({ ok: true, campaign }, 201)
  })

  app.get('/:id', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const campaign = await new CampaignsRepo(deps.db, loc).get(id)
    if (!campaign) return c.json({ error: 'not found' }, 404)
    const recipients = await new CampaignRecipientsRepo(deps.db, loc).listByCampaign(id)
    return c.json({ campaign, recipients })
  })

  app.post('/:id/send', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const campaigns = new CampaignsRepo(deps.db, loc)

    const campaign = await campaigns.get(id)
    if (!campaign) return c.json({ error: 'not found' }, 404)
    if (campaign.status !== 'draft') return c.json({ error: ALREADY_STARTED }, 409)

    // A saved list's members are worked out now. A missing or unreadable list refuses the send;
    // it never falls back to everyone, and a list too big for one send is refused, not cut short.
    let audience
    if (campaign.audience_list_id) {
      const members = await new ContactListsRepo(deps.db, loc).members(campaign.audience_list_id, new Date(), MAX_AUDIENCE + 1)
      if (!members.ok) return c.json({ error: members.reason }, 409)
      if (members.contacts.length > MAX_AUDIENCE) {
        return c.json({ error: `That list has more than ${MAX_AUDIENCE} contacts, which is more than one campaign sends.` }, 409)
      }
      audience = members.contacts
    } else {
      const contactsRepo = new ContactsRepo(deps.db, loc)
      audience = campaign.audience_tag
        ? await contactsRepo.listByTag(campaign.audience_tag)
        : await contactsRepo.list(MAX_AUDIENCE)
    }
    if (audience.length === 0) return c.json({ error: 'no matching contacts' }, 400)

    const customValues = await new CustomValuesRepo(deps.db, loc).map()
    const sender = await resolveCampaignSender(deps, loc, campaign.channel)
    if (!sender.ok) return c.json({ error: sender.reason }, 409)

    const optedOut = await new OptOutsRepo(deps.db, loc).addresses(campaign.channel === 'email' ? 'email' : 'sms')
    const started = await campaigns.start(id, planRecipients(campaign.channel, audience, optedOut))
    if (!started) return c.json({ error: ALREADY_STARTED }, 409)
    return c.json(await run(c, loc, sender.send, started, customValues))
  })

  app.post('/:id/continue', async (c) => {
    const loc = c.get('locationId')
    const id = c.req.param('id')
    const campaigns = new CampaignsRepo(deps.db, loc)

    const campaign = await campaigns.get(id)
    if (!campaign) return c.json({ error: 'not found' }, 404)
    if (!campaign.can_continue) return c.json({ error: CANNOT_CONTINUE }, 409)

    const sender = await resolveCampaignSender(deps, loc, campaign.channel)
    if (!sender.ok) return c.json({ error: sender.reason }, 409)

    const customValues = await new CustomValuesRepo(deps.db, loc).map()
    const taken = await campaigns.takeOver(id)
    if (!taken) return c.json({ error: CANNOT_CONTINUE }, 409)
    return c.json(await run(c, loc, sender.send, taken, customValues))
  })

  return app
}
