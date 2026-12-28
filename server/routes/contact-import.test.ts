import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { ContactsRepo } from '../repos/contacts-repo'
import { CustomFieldsRepo } from '../repos/custom-fields-repo'
import { OptOutsRepo } from '../repos/opt-outs-repo'
import { contactsRoute } from './contacts'

async function open() {
  const { db, sent } = await openTestShop()
  const started: string[] = []
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/', contactsRoute({ db, dispatch: async (e) => void started.push(e.triggerType) }))
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    // biome-ignore lint/suspicious/noExplicitAny: test reads many reply shapes
    return { status: res.status, body: (await res.json()) as any }
  }
  return { db, sent, post, started, repo: new ContactsRepo(db, 'shop'), elsewhere: new ContactsRepo(db, 'other') }
}

const pat = { name: 'Pat Rivers', phone: '971-555-0100', email: 'pat@example.com' }

describe('checking a file before it is imported', () => {
  it('counts new people, people already here, repeats and rows it cannot use, and saves nothing', async () => {
    const { post, repo } = await open()
    await repo.upsertByMatch({ name: 'Lee Stone', phone: '9715550111' }, 'manual')
    const { status, body } = await post('/import/check', {
      rows: [
        pat,
        { name: 'Lee', phone: '(971) 555-0111' },
        { name: 'P Rivers', phone: '+1 971 555 0100' },
        { email: 'PAT@example.com' },
        { name: 'No Contact' },
        { phone: '555-0100', email: 'kim@example.com' },
      ],
    })
    expect(status).toBe(200)
    expect(body).toEqual({
      ok: true,
      created: 2,
      matched: 1,
      repeated: 2,
      skipped: [{ row: 4, reason: 'no_phone_or_email' }],
      leftOut: [{ row: 5, what: 'phone' }],
    })
    expect(await repo.count()).toBe(1)
  })

  it('matches on a second saved phone, and on email only when the row has no phone', async () => {
    const { db, post, repo } = await open()
    const lee = await repo.upsertByMatch({ phone: '9715550111', email: 'home@example.com' }, 'manual')
    await db.query(`UPDATE contacts SET phones = phones || '{+19715550122}' WHERE id = $1`, [lee.id])
    const { body } = await post('/import/check', {
      rows: [{ phone: '9715550122' }, { email: 'home@example.com' }, { phone: '9715550133', email: 'home@example.com' }],
    })
    expect(body).toMatchObject({ created: 1, matched: 1, repeated: 1 })
  })

  it("never counts another business's contacts", async () => {
    const { post, elsewhere } = await open()
    await elsewhere.upsertByMatch(pat, 'manual')
    expect((await post('/import/check', { rows: [pat] })).body).toMatchObject({ created: 1, matched: 0 })
  })

  it('checks ten thousand rows in one go and refuses more', async () => {
    const { post } = await open()
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ phone: `971${String(2_000_000 + i)}` }))
    expect((await post('/import/check', { rows })).body).toMatchObject({ created: 10_000, matched: 0 })
    expect((await post('/import/check', { rows: [...rows, pat] })).status).toBe(400)
  })
})

describe('importing', () => {
  it('saves new people with the tag and marks where they came from', async () => {
    const { post, repo } = await open()
    const { body } = await post('/import', { rows: [{ ...pat, tags: ['vip', ' '] }], tag: 'Import Dec 27' })
    expect(body).toMatchObject({ ok: true, created: 1, matched: 0, skipped: [] })
    const [saved] = await repo.list()
    expect(saved).toMatchObject({ name: 'Pat Rivers', phones: ['+19715550100'], source: 'import' })
    expect([...saved!.tags].sort()).toEqual(['Import Dec 27', 'vip'])
  })

  it('fills in blanks on someone already here and never overwrites what is saved', async () => {
    const { post, repo } = await open()
    await repo.upsertByMatch({ name: 'Patricia', phone: '9715550100' }, 'manual')
    expect((await post('/import', { rows: [pat] })).body).toMatchObject({ created: 0, matched: 1 })
    const all = await repo.list()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ name: 'Patricia', emails: ['pat@example.com'] })
  })

  it('starts no automation', async () => {
    const { post, started, sent } = await open()
    await post('/import', { rows: [{ ...pat, tags: ['vip'] }], tag: 'Import' })
    expect(started).toEqual([])
    expect(sent).toEqual([])
  })

  it('can be sent twice without making anyone twice', async () => {
    const { post, repo } = await open()
    await post('/import', { rows: [pat], tag: 'Import' })
    expect((await post('/import', { rows: [pat], tag: 'Import' })).body).toMatchObject({ created: 0, matched: 1 })
    expect(await repo.count()).toBe(1)
  })

  it('saves custom fields by their type, only where the contact has none', async () => {
    const { db, post, repo } = await open()
    const fields = new CustomFieldsRepo(db, 'shop')
    const size = await fields.create({ label: 'Lot size', type: 'number' })
    const gate = await fields.create({ label: 'Gate code', type: 'text' })
    const known = await repo.upsertByMatch({ phone: pat.phone }, 'manual')
    await repo.setCustomField(known.id, gate.key, '1234')
    await post('/import', { rows: [{ ...pat, fields: { [size.key]: '40', [gate.key]: '9999', made_up: 'x' } }] })
    expect((await repo.get(known.id))!.custom_fields).toEqual({ [size.key]: 40, [gate.key]: '1234' })
  })

  it('marks people who must not be contacted, by phone and email', async () => {
    const { db, post } = await open()
    await post('/import', { rows: [{ ...pat, doNotContact: true }] })
    const optOuts = new OptOutsRepo(db, 'shop')
    expect(await optOuts.find('sms', '+19715550100')).toMatchObject({ source: 'person' })
    expect(await optOuts.find('email', 'pat@example.com')).toBeTruthy()
  })

  it('stops every phone and email the person already has, not only the ones in the row', async () => {
    const { db, post, repo } = await open()
    const saved = await repo.upsertByMatch({ name: 'Pat', email: 'pat@example.com' }, 'form')
    await db.query("UPDATE contacts SET phones = ARRAY['(971) 555-0142'], emails = emails || '{pat@work.example}' WHERE id = $1", [saved.id])
    await post('/import', { rows: [{ name: 'Pat', email: 'pat@example.com', doNotContact: true }] })
    const optOuts = new OptOutsRepo(db, 'shop')
    expect(await optOuts.find('sms', '+19715550142')).toBeTruthy()
    expect(await optOuts.find('email', 'pat@example.com')).toBeTruthy()
    expect(await optOuts.find('email', 'pat@work.example')).toBeTruthy()
  })

  it('carries on past a row it cannot use and says which one', async () => {
    const { post, repo } = await open()
    const { body } = await post('/import', { rows: [{ name: 'Nobody' }, pat] })
    expect(body).toMatchObject({ created: 1, skipped: [{ row: 0, reason: 'no_phone_or_email' }] })
    expect(await repo.count()).toBe(1)
  })

  it('takes five hundred rows at a time', async () => {
    const { post } = await open()
    expect((await post('/import', { rows: Array(501).fill(pat) })).status).toBe(400)
  })
})
