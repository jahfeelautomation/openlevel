import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { ContactsRepo } from '../repos/contacts-repo'
import { contactsRoute } from './contacts'

async function open() {
  const { db } = await openTestShop()
  const started: string[] = []
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/', contactsRoute({ db, dispatch: async (e) => void started.push(e.contactId ?? '') }))
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    // biome-ignore lint/suspicious/noExplicitAny: test reads many reply shapes
    return { status: res.status, body: (await res.json()) as any }
  }
  return { db, call, started, repo: new ContactsRepo(db, 'shop'), elsewhere: new ContactsRepo(db, 'other') }
}

describe('POST /:id/merge', () => {
  it('merges the other contact into this one, and the old link opens the kept one', async () => {
    const { call, repo } = await open()
    const keep = await repo.upsertByMatch({ name: 'Sam Smith', phone: '555-201-0001' }, 'sms')
    const from = await repo.upsertByMatch({ name: 'Sam', email: 'sam@example.test' }, 'form')

    const merged = await call('POST', `/${keep.id}/merge`, { fromId: from.id })
    expect(merged.status).toBe(200)
    expect(merged.body.contact).toMatchObject({ id: keep.id, emails: ['sam@example.test'] })

    const old = await call('GET', `/${from.id}`)
    expect(old.body.contact.id).toBe(keep.id)
    expect(old.body.timeline.some((e: { type: string }) => e.type === 'contact_merged')).toBe(true)
  })

  it('says why it cannot merge', async () => {
    const { call, repo, elsewhere } = await open()
    const keep = await repo.upsertByMatch({ name: 'Sam', phone: '555-201-0001' }, 'sms')
    const theirs = await elsewhere.upsertByMatch({ name: 'Sam', phone: '555-201-0001' }, 'sms')
    expect((await call('POST', `/${keep.id}/merge`, { fromId: keep.id })).status).toBe(400)
    expect((await call('POST', `/${keep.id}/merge`, { fromId: theirs.id })).status).toBe(404)
    expect((await call('POST', `/${keep.id}/merge`, {})).status).toBe(400)
  })
})

describe('GET /duplicates', () => {
  it('lists pairs that share a phone, an email or a full name, strongest first', async () => {
    const { db, call, repo } = await open()
    const a = await repo.upsertByMatch({ name: 'Ann Lee', phone: '555-201-0001', email: 'lee@example.test' }, 'sms')
    const b = await repo.upsertByMatch({ name: 'Bo Lee', phone: '555-201-0002', email: 'lee@example.test' }, 'sms')
    const c = await repo.upsertByMatch({ name: 'ann  lee', phone: '555-201-0003' }, 'sms')
    const d = await repo.upsertByMatch({ name: 'Dee', phone: '555-201-0004' }, 'sms')
    await db.query("UPDATE contacts SET phones = ARRAY['+15552010009','+15552010004'] WHERE id = $1", [c.id])

    const { body } = await call('GET', '/duplicates')
    const seen = body.pairs.map((p: { contacts: { id: string }[]; same: string[] }) => [p.contacts.map((x) => x.id).sort(), p.same])
    expect(seen).toEqual([
      [[c.id, d.id].sort(), ['phone']],
      [[a.id, b.id].sort(), ['email']],
      [[a.id, c.id].sort(), ['name']],
    ])
  })

  it('leaves out first names alone, names many people share, deleted and merged contacts, and other businesses', async () => {
    const { call, repo, elsewhere } = await open()
    for (const [i, name] of ['Mike', 'Mike', ...Array(6).fill('Unknown Caller')].entries()) {
      await repo.upsertByMatch({ name, phone: `555-201-010${i}` }, 'sms')
    }
    const kept = await repo.upsertByMatch({ name: 'Jo Park', phone: '555-201-0201' }, 'sms')
    const merged = await repo.upsertByMatch({ name: 'Jo Park', phone: '555-201-0202' }, 'sms')
    await repo.merge(kept.id, merged.id, 'zoe')
    const gone = await repo.upsertByMatch({ name: 'Jo Park', phone: '555-201-0203' }, 'sms')
    await repo.archive(gone.id)
    await elsewhere.upsertByMatch({ name: 'Jo Park', phone: '555-201-0204' }, 'sms')
    expect((await call('GET', '/duplicates')).body.pairs).toEqual([])
  })

  it('stops suggesting a pair someone said to keep separate', async () => {
    const { call, repo, elsewhere } = await open()
    const a = await repo.upsertByMatch({ name: 'Jo Park', phone: '555-201-0001' }, 'sms')
    const b = await repo.upsertByMatch({ name: 'Jo Park', phone: '555-201-0002' }, 'sms')
    const theirs = await elsewhere.upsertByMatch({ name: 'Jo Park', phone: '555-201-0002' }, 'sms')
    expect((await call('GET', '/duplicates')).body.pairs).toHaveLength(1)

    expect((await call('POST', '/duplicates/keep-separate', { ids: [a.id, theirs.id] })).status).toBe(404)
    expect((await call('POST', '/duplicates/keep-separate', { ids: [b.id, a.id] })).status).toBe(200)
    expect((await call('POST', '/duplicates/keep-separate', { ids: [a.id, b.id] })).status).toBe(200)
    expect((await call('GET', '/duplicates')).body.pairs).toEqual([])
  })
})

describe('adding someone who is already a contact', () => {
  it('fills in what was blank, changes nothing else, and says they were already there', async () => {
    const { call, repo, started } = await open()
    const first = await repo.upsertByMatch({ phone: '555-201-0001' }, 'sms')

    const added = await call('POST', '/', { name: 'Sam Smith', phone: '(555) 201-0001', email: 'Sam@Example.test' })
    expect(added.body).toMatchObject({ created: false, contact: { id: first.id, name: 'Sam Smith', emails: ['sam@example.test'] } })

    const again = await call('POST', '/', { name: 'Wrong Name', phone: '555-201-0001', email: 'other@example.test' })
    expect(again.body.contact).toMatchObject({ name: 'Sam Smith', emails: ['sam@example.test'] })
    expect(started).toEqual([])
  })

  it('still fills in the name when the email belongs to someone else', async () => {
    const { call, repo } = await open()
    await repo.upsertByMatch({ name: 'Bo', email: 'bo@example.test' }, 'form')
    await repo.upsertByMatch({ phone: '555-201-0001' }, 'sms')
    const added = await call('POST', '/', { name: 'Sam Smith', phone: '555-201-0001', email: 'bo@example.test' })
    expect(added.body.contact.name).toBe('Sam Smith')
    expect(added.body.contact.emails ?? []).toEqual([])
  })

  it('says when the contact is new', async () => {
    const { call } = await open()
    expect((await call('POST', '/', { name: 'New Person' })).body.created).toBe(true)
  })
})
