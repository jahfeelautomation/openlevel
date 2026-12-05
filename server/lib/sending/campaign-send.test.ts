import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgliteDatabase } from '../../db/pglite-database'
import { CampaignRecipientsRepo } from '../../repos/campaign-recipients-repo'
import { type Campaign, CampaignsRepo } from '../../repos/campaigns-repo'
import { type Contact, ContactsRepo } from '../../repos/contacts-repo'
import { ProviderError } from '../provider-call'
import { planRecipients, resolveCampaignSender, sendWaitingRecipients } from './campaign-send'
import type { EmailSender, SmsSender } from './provider'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'locA'
let db: PgliteDatabase

beforeEach(async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'A','a')", [LOC])
})

/** Save a contact and read it back. Each gets its own address unless the test sets one. */
async function contact(id: string, over: Partial<Contact> = {}): Promise<Contact> {
  const c = { name: 'Jordan Doe', first_name: 'Derek', emails: [`${id}@example.com`], phones: [], tags: [], ...over }
  await db.query(
    'INSERT INTO contacts (id, location_id, name, first_name, emails, phones, tags) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, LOC, c.name, c.first_name, c.emails, c.phones, c.tags],
  )
  return (await new ContactsRepo(db, LOC).get(id)) as Contact
}

/** Save a campaign and its recipients as just started. */
async function start(contacts: Contact[], over: Partial<Campaign> = {}): Promise<Campaign> {
  const campaigns = new CampaignsRepo(db, LOC)
  const c = { name: 'June blast', channel: 'email', subject: 'Your cash offer', body: 'Hi {{first_name}}, offer inside.', ...over }
  await db.query(
    'INSERT INTO campaigns (id, location_id, name, channel, subject, body) VALUES ($1,$2,$3,$4,$5,$6)',
    ['cmp1', LOC, c.name, c.channel, c.subject, c.body],
  )
  return (await campaigns.start('cmp1', planRecipients(c.channel, contacts))) as Campaign
}

/** What is saved for each contact: [status, detail]. */
const saved = async () =>
  Object.fromEntries(
    (await new CampaignRecipientsRepo(db, LOC).listByCampaign('cmp1')).map((r): [string, [string, string | null]] => [
      r.contact_id ?? '',
      [r.status, r.detail],
    ]),
  )

const emailSender = () => ({
  name: 'brevo',
  sendEmail: vi.fn<EmailSender['sendEmail']>(async () => ({ externalId: 'm1', provider: 'brevo' })),
})
const smsSender = () => ({
  name: 'twilio',
  sendSms: vi.fn<SmsSender['sendSms']>(async () => ({ externalId: 's1', provider: 'twilio' })),
})

function deps(senders: { email?: EmailSender; sms?: SmsSender } = {}, throttleMs = 0) {
  return {
    db,
    resolveEmail: vi.fn(async () =>
      senders.email
        ? { ok: true as const, sender: senders.email }
        : { ok: false as const, reason: 'no email provider connected' },
    ),
    resolveSms: vi.fn(async () =>
      senders.sms
        ? { ok: true as const, sender: senders.sms }
        : { ok: false as const, reason: 'no sms provider connected' },
    ),
    throttleMs,
    sleep: vi.fn(async () => {}),
  }
}

async function send(d: ReturnType<typeof deps>, campaign: Campaign, customValues?: Record<string, string>) {
  const sender = await resolveCampaignSender(d, LOC, campaign.channel)
  if (!sender.ok) throw new Error(sender.reason)
  await sendWaitingRecipients(d, sender.send, campaign, customValues)
}

describe('provider gate', () => {
  it.each(['email', 'sms'])('refuses %s with the resolver reason when nothing is connected', async (channel) => {
    expect(await resolveCampaignSender(deps(), LOC, channel)).toEqual({
      ok: false,
      reason: `no ${channel} provider connected`,
    })
  })
})

describe('email', () => {
  it('personalizes the subject and body for each contact', async () => {
    const email = emailSender()
    const people = [await contact('c1'), await contact('c2', { first_name: 'Mia', name: 'Mia Ortiz' })]

    await send(deps({ email }), await start(people, { subject: 'Offer for {{first_name}}' }))

    expect(email.sendEmail).toHaveBeenCalledTimes(2)
    expect(email.sendEmail).toHaveBeenCalledWith({
      to: 'c1@example.com',
      toName: 'Jordan Doe',
      subject: 'Offer for Derek',
      text: 'Hi Derek, offer inside.',
      signal: expect.any(AbortSignal),
    })
    expect(email.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'c2@example.com', toName: 'Mia Ortiz', subject: 'Offer for Mia' }),
    )
    expect(await saved()).toEqual({ c1: ['sent', null], c2: ['sent', null] })
  })

  it('falls back to the campaign name when there is no subject and renders custom values', async () => {
    const email = emailSender()
    const campaign = await start([await contact('c1')], { subject: null, body: 'From {{custom_values.business_name}}' })

    await send(deps({ email }), campaign, { business_name: 'Alex Cash Offers' })

    expect(email.sendEmail.mock.calls[0]?.[0]).toMatchObject({ subject: 'June blast', text: 'From Alex Cash Offers' })
  })

  it('skips a contact with no email address and keeps going', async () => {
    const email = emailSender()
    await send(deps({ email }), await start([await contact('c1', { emails: [] }), await contact('c2')]))

    expect(await saved()).toEqual({ c1: ['skipped', 'no email address'], c2: ['sent', null] })
    expect(email.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('uses the address saved at the start, even if the contact changes before their turn', async () => {
    const email = emailSender()
    const campaign = await start([await contact('c1')])
    await db.query("UPDATE contacts SET emails='{new@example.com}'")

    await send(deps({ email }), campaign)

    expect(email.sendEmail.mock.calls.map(([m]) => m.to)).toEqual(['c1@example.com'])
  })
})

describe('sms', () => {
  it('sends to the first phone number', async () => {
    const sms = smsSender()
    const person = await contact('c1', { phones: ['+16025550123', '+16025550199'] })

    await send(deps({ sms }), await start([person], { channel: 'sms', body: 'Hi {{first_name}}' }))

    expect(sms.sendSms.mock.calls).toEqual([
      [{ to: '+16025550123', body: 'Hi Derek', signal: expect.any(AbortSignal) }],
    ])
    expect(await saved()).toEqual({ c1: ['sent', null] })
  })

  it('skips a contact with no phone number', async () => {
    const sms = smsSender()
    await send(deps({ sms }), await start([await contact('c1')], { channel: 'sms' }))

    expect(await saved()).toEqual({ c1: ['skipped', 'no phone number'] })
    expect(sms.sendSms).not.toHaveBeenCalled()
  })
})

describe('suppression', () => {
  it('never sends to a contact tagged unsubscribed or dnd (case-insensitive)', async () => {
    const email = emailSender()
    const people = [
      await contact('c1', { tags: ['seller', 'Unsubscribed'] }),
      await contact('c2', { tags: ['DND'] }),
      await contact('c3'),
    ]

    await send(deps({ email }), await start(people))

    expect(await saved()).toEqual({ c1: ['skipped', 'unsubscribed'], c2: ['skipped', 'dnd'], c3: ['sent', null] })
    expect(email.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('saves an opted-out address as skipped when the campaign starts, before any sending (workflows/opt-outs)', async () => {
    const people = [
      await contact('c1', { emails: ['Gone@Example.com'] }),
      await contact('c2', { phones: ['(602) 555-0123'], emails: [] }),
      await contact('c3'),
    ]
    expect(planRecipients('email', people, new Set(['gone@example.com']))[0]).toEqual({ contactId: 'c1', status: 'skipped', detail: 'opted out' })
    expect(planRecipients('sms', people, new Set(['+16025550123']))[1]).toEqual({ contactId: 'c2', status: 'skipped', detail: 'opted out' })
    expect(planRecipients('email', people, new Set(['gone@example.com']))[2]).toMatchObject({ status: 'waiting' })
  })
})

describe('provider problems and throttle', () => {
  it('saves a fixed reason for each problem and still sends the rest', async () => {
    const email = emailSender()
    email.sendEmail.mockImplementation(async ({ to }) => {
      if (to.startsWith('refused')) throw new ProviderError('brevo', 400)
      if (to.startsWith('unclear')) throw new ProviderError('brevo', 500)
      if (to.startsWith('broken')) throw new Error('secret detail')
      return { externalId: 'm1', provider: 'brevo' }
    })
    const people: Contact[] = []
    for (const id of ['refused', 'unclear', 'broken', 'fine']) people.push(await contact(id))

    await send(deps({ email }), await start(people))

    expect(await saved()).toEqual({
      refused: ['failed', 'the provider refused it (400)'],
      unclear: ['uncertain', 'the provider did not confirm it'],
      broken: ['uncertain', 'the provider did not confirm it'],
      fine: ['sent', null],
    })
    expect(email.sendEmail).toHaveBeenCalledTimes(4)
  })

  it('pauses between provider calls but not before the first or around skips', async () => {
    const email = emailSender()
    const d = deps({ email }, 250)
    const people = [await contact('c1'), await contact('c2', { emails: [] }), await contact('c3'), await contact('c4')]

    await send(d, await start(people))

    expect(d.sleep).toHaveBeenCalledTimes(2)
    expect(d.sleep).toHaveBeenCalledWith(250)
  })
})

describe('an old run that wakes up after Continue', () => {
  it('sends to nobody twice and cannot change a result already marked uncertain', async () => {
    const email = emailSender()
    const d = deps({ email })
    const campaign = await start([await contact('c1'), await contact('c2'), await contact('c3')])
    email.sendEmail.mockImplementationOnce(async () => {
      // The old run goes quiet during its first call. Someone continues and finishes the campaign.
      await db.query("UPDATE campaigns SET updated_at = now() - interval '3 minutes'")
      await send(d, (await new CampaignsRepo(db, LOC).takeOver('cmp1')) as Campaign)
      return { externalId: 'late', provider: 'brevo' }
    })

    await send(d, campaign)

    expect(email.sendEmail.mock.calls.map(([m]) => m.to).sort()).toEqual([
      'c1@example.com',
      'c2@example.com',
      'c3@example.com',
    ])
    const statuses = Object.values(await saved()).map(([status]) => status)
    expect(statuses.sort()).toEqual(['sent', 'sent', 'uncertain'])
  })
})

describe('finishing and activity', () => {
  it('does not finish while anyone is waiting or being messaged', async () => {
    const campaigns = new CampaignsRepo(db, LOC)
    const recipients = new CampaignRecipientsRepo(db, LOC)
    await start([await contact('c1')])
    const id = (await recipients.listWaiting('cmp1'))[0]?.id ?? ''

    expect(await campaigns.finish('cmp1')).toBeUndefined()
    await recipients.move(id, 'waiting', 'sending')
    expect(await campaigns.finish('cmp1')).toBeUndefined()
    await recipients.move(id, 'sending', 'sent')
    expect(await campaigns.finish('cmp1')).toMatchObject({ status: 'sent', sent_count: 1 })
  })

  it('counts each saved step as activity, so a long campaign does not look stopped', async () => {
    const campaigns = new CampaignsRepo(db, LOC)
    const recipients = new CampaignRecipientsRepo(db, LOC)
    await start([await contact('c1'), await contact('c2')])
    const id = (await recipients.listWaiting('cmp1'))[0]?.id ?? ''

    await db.query("UPDATE campaigns SET updated_at = now() - interval '3 minutes'")
    expect(await campaigns.get('cmp1')).toMatchObject({ can_continue: true })
    await recipients.move(id, 'waiting', 'sending')
    expect(await campaigns.get('cmp1')).toMatchObject({ can_continue: false })
    expect(await campaigns.takeOver('cmp1')).toBeUndefined()
  })
})
