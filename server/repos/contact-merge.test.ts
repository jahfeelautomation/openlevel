import { describe, expect, it } from 'vitest'
import { openTestShop } from '../notifications/test-shop'
import { ContactsRepo, LINKED_TABLES } from './contacts-repo'

type Shop = Awaited<ReturnType<typeof openTestShop>>

async function shopWithTwo() {
  const shop = await openTestShop()
  const repo = new ContactsRepo(shop.db, 'shop')
  const byPhone = await repo.upsertByMatch({ name: 'Sam Smith', phone: '555-201-0001' }, 'sms')
  const byEmail = await repo.upsertByMatch({ name: 'Samuel S', email: 'Sam@example.test' }, 'form')
  return { ...shop, repo, byPhone, byEmail }
}

async function add(db: Shop['db'], contactId: string) {
  await db.query(
    `INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id) VALUES ('c1','shop',$1,'email','test','x1')`,
    [contactId],
  )
  await db.query(`INSERT INTO contact_notes (id, location_id, contact_id, body) VALUES ('n1','shop',$1,'Likes mornings')`, [contactId])
  await db.query(`INSERT INTO calendars (id, location_id, name) VALUES ('cal','shop','Visits')`)
  await db.query(
    `INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at)
     VALUES ('a1','shop','cal',$1,'Visit', now(), now() + interval '1 hour')`,
    [contactId],
  )
}

describe('merging two contacts', () => {
  it('knows every table that points at a contact', async () => {
    const { db } = await openTestShop()
    const rows = await db.query<{ t: string }>(
      `SELECT conrelid::regclass::text AS t FROM pg_constraint
        WHERE contype = 'f' AND confrelid = 'contacts'::regclass AND conrelid <> 'contacts'::regclass
          -- a recap is one per contact and is written again from the history that moved
          AND conrelid <> 'contact_recaps'::regclass`,
    )
    expect([...LINKED_TABLES].sort()).toEqual(rows.map((r) => r.t).sort())
  })

  it('moves the history of the other contact onto the one that is kept', async () => {
    const { db, repo, byPhone, byEmail } = await shopWithTwo()
    await add(db, byEmail.id)
    const result = await repo.merge(byPhone.id, byEmail.id, 'zoe')
    expect(result.kind).toBe('merged')
    for (const table of ['conversations', 'contact_notes', 'appointments']) {
      expect(await db.query(`SELECT contact_id FROM ${table}`), table).toEqual([{ contact_id: byPhone.id }])
    }
  })

  it('does not leave the person in the same automation twice, so no message goes out twice', async () => {
    const { db, repo, byPhone, byEmail } = await shopWithTwo()
    for (const id of ['follow-up', 'other']) {
      await db.query(
        `INSERT INTO workflows (id, location_id, name, trigger_type) VALUES ($1, 'shop', $1, 'contact_created')`, [id])
    }
    const run = (id: string, workflow: string, contactId: string, status: string) => db.query(
      `INSERT INTO workflow_runs (id, location_id, workflow_id, contact_id, trigger_type, status, action_snapshot, next_position, resume_at)
       VALUES ($1, 'shop', $2, $3, 'contact_created', $4, '[{"type":"send_sms","config":{}}]', 0, now())`,
      [id, workflow, contactId, status])
    await run('kept', 'follow-up', byPhone.id, 'waiting')
    await run('double', 'follow-up', byEmail.id, 'waiting')
    await run('only', 'other', byEmail.id, 'waiting')
    await run('old', 'follow-up', byEmail.id, 'failed')
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    const rows = await db.query<{ id: string; status: string; contact_id: string; steps: { detail: string }[] }>(
      'SELECT id, status, contact_id, steps FROM workflow_runs ORDER BY id')
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      ['double', 'completed'], ['kept', 'waiting'], ['old', 'failed'], ['only', 'waiting'],
    ])
    expect(new Set(rows.map((r) => r.contact_id))).toEqual(new Set([byPhone.id]))
    expect(rows[0]!.steps.at(-1)).toMatchObject({ type: 'send_sms', status: 'skipped', detail: expect.stringContaining('merged') })
  })

  it('keeps the chosen name and main phone, and adds what was missing', async () => {
    const { db, repo, byPhone, byEmail } = await shopWithTwo()
    await db.query(`UPDATE contacts SET tags='{vip}', custom_fields='{"roof":"","gate":"12"}' WHERE id=$1`, [byPhone.id])
    await db.query(`UPDATE contacts SET tags='{vip,cash}', custom_fields='{"roof":"tile","gate":"99"}', owner_id='al' WHERE id=$1`, [byEmail.id])
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    expect(await repo.get(byPhone.id)).toMatchObject({
      name: 'Sam Smith', phones: ['+15552010001'], emails: ['sam@example.test'], tags: ['vip', 'cash'],
      custom_fields: { roof: 'tile', gate: '12' }, owner_id: 'al',
    })
  })

  it('hides the other contact for good: not in the list, not in Archived, not restorable', async () => {
    const { repo, byPhone, byEmail } = await shopWithTwo()
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    expect((await repo.list()).map((c) => c.id)).toEqual([byPhone.id])
    expect(await repo.listArchived()).toEqual([])
    expect(await repo.restore(byEmail.id)).toBeUndefined()
    expect((await repo.get(byEmail.id))?.merged_into).toBe(byPhone.id)
  })

  it('points earlier merges at the contact that is kept now', async () => {
    const { repo, byPhone, byEmail } = await shopWithTwo()
    const third = await repo.upsertByMatch({ name: 'S', phone: '555-201-0003' }, 'sms')
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    await repo.merge(third.id, byPhone.id, 'zoe')
    expect((await repo.get(byEmail.id))?.merged_into).toBe(third.id)
  })

  it('sends the next message from the old email to the kept contact', async () => {
    const { repo, byPhone, byEmail } = await shopWithTwo()
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    const { contact, created } = await repo.upsertByMatchReporting({ email: 'sam@example.test' }, 'form')
    expect({ id: contact.id, created }).toEqual({ id: byPhone.id, created: false })
  })

  it('lets a person make the old number the main one afterwards', async () => {
    const { repo, byPhone } = await shopWithTwo()
    const other = await repo.upsertByMatch({ name: 'Sam cell', phone: '555-201-0002' }, 'sms')
    await repo.merge(byPhone.id, other.id, 'zoe')
    const seen = { name: 'Sam Smith', phone: '+15552010001', email: null }
    expect((await repo.editDetails(byPhone.id, { phone: '+15552010002' }, seen, 'zoe')).kind).toBe('saved')
  })

  it('writes down who merged whom', async () => {
    const { db, repo, byPhone, byEmail } = await shopWithTwo()
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    const rows = await db.query<{ payload: unknown; actor_id: string }>(
      `SELECT payload, actor_id FROM timeline_events WHERE contact_id=$1 AND type='contact_merged'`, [byPhone.id],
    )
    expect(rows).toEqual([
      { actor_id: 'zoe', payload: { from: { id: byEmail.id, name: 'Samuel S', phones: [], emails: ['sam@example.test'] } } },
    ])
  })

  it('refuses itself, a contact from another business, and one already merged', async () => {
    const { db, repo, byPhone, byEmail } = await shopWithTwo()
    const theirs = await new ContactsRepo(db, 'other').upsertByMatch({ name: 'Theirs', phone: '555-201-0009' }, 'sms')
    expect((await repo.merge(byPhone.id, byPhone.id, 'zoe')).kind).toBe('same')
    expect((await repo.merge(byPhone.id, theirs.id, 'zoe')).kind).toBe('not_found')
    expect((await new ContactsRepo(db, 'other').get(theirs.id))?.archived_at).toBeNull()
    await repo.merge(byPhone.id, byEmail.id, 'zoe')
    expect((await repo.merge(byPhone.id, byEmail.id, 'zoe')).kind).toBe('not_found')
    expect((await repo.merge(byEmail.id, byPhone.id, 'zoe')).kind).toBe('not_found')
  })
})

describe('matching on any saved number or email', () => {
  it('finds a contact by a second phone or by the email saved next to a phone', async () => {
    const { db } = await openTestShop()
    const repo = new ContactsRepo(db, 'shop')
    const sam = await repo.upsertByMatch({ name: 'Sam', phone: '555-201-0001', email: 'sam@example.test' }, 'manual')
    await db.query(`UPDATE contacts SET phones = phones || '{+15552010002}'::text[] WHERE id=$1`, [sam.id])
    expect((await repo.upsertByMatch({ phone: '555-201-0002' }, 'sms')).id).toBe(sam.id)
    expect((await repo.upsertByMatch({ email: 'SAM@example.test' }, 'form')).id).toBe(sam.id)
  })

  it('does not join a new phone to someone else because the email is the same', async () => {
    const { db } = await openTestShop()
    const repo = new ContactsRepo(db, 'shop')
    const sam = await repo.upsertByMatch({ name: 'Sam', phone: '555-201-0001', email: 'home@example.test' }, 'form')
    const pat = await repo.upsertByMatch({ name: 'Pat', phone: '555-201-0002', email: 'home@example.test' }, 'form')
    expect(pat.id).not.toBe(sam.id)
  })

  it('never matches across businesses', async () => {
    const { db } = await openTestShop()
    const a = await new ContactsRepo(db, 'shop').upsertByMatch({ phone: '555-201-0001' }, 'sms')
    const b = await new ContactsRepo(db, 'other').upsertByMatch({ phone: '555-201-0001' }, 'sms')
    expect(b.id).not.toBe(a.id)
  })
})
