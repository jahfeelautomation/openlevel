import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppEnv } from '../app-env'
import { openTestShop } from '../notifications/test-shop'
import { ContactsRepo } from '../repos/contacts-repo'
import { contactsRoute } from './contacts'

async function open() {
  const { db } = await openTestShop()
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/', contactsRoute({ db }))
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    // biome-ignore lint/suspicious/noExplicitAny: test reads many reply shapes
    return { status: res.status, body: (await res.json()) as any }
  }
  const repo = new ContactsRepo(db, 'shop')
  const person = (name: string, n: number) => repo.upsertByMatch({ name, phone: `555-201-000${n}` }, 'sms')
  return { db, call, repo, person, elsewhere: new ContactsRepo(db, 'other') }
}

describe('who referred a contact', () => {
  it('shows who sent them, and everyone that person has sent', async () => {
    const { call, person } = await open()
    const sam = await person('Sam Smith', 1)
    const taylor = await person('Taylor Reed', 2)

    expect((await call('PUT', `/${taylor.id}/referrer`, { contactId: sam.id })).status).toBe(200)

    expect((await call('GET', `/${taylor.id}`)).body.referrals).toEqual({
      by: { id: sam.id, name: 'Sam Smith' },
      sent: [],
    })
    expect((await call('GET', `/${sam.id}`)).body.referrals).toEqual({
      by: null,
      sent: [{ id: taylor.id, name: 'Taylor Reed' }],
    })
  })

  it('can be taken off again', async () => {
    const { call, person } = await open()
    const sam = await person('Sam Smith', 1)
    const taylor = await person('Taylor Reed', 2)
    await call('PUT', `/${taylor.id}/referrer`, { contactId: sam.id })
    expect((await call('PUT', `/${taylor.id}/referrer`, { contactId: null })).status).toBe(200)
    expect((await call('GET', `/${taylor.id}`)).body.referrals.by).toBeNull()
  })

  it('refuses a contact as their own referrer, and one from another business', async () => {
    const { call, person, elsewhere } = await open()
    const sam = await person('Sam Smith', 1)
    const stranger = await elsewhere.upsertByMatch({ name: 'Stranger', phone: '555-201-0009' }, 'sms')

    const self = await call('PUT', `/${sam.id}/referrer`, { contactId: sam.id })
    expect(self).toMatchObject({ status: 400, body: { error: 'A contact cannot refer themselves.' } })
    const other = await call('PUT', `/${sam.id}/referrer`, { contactId: stranger.id })
    expect(other).toMatchObject({ status: 400, body: { error: 'Pick a contact from this business.' } })
    expect((await call('GET', `/${sam.id}`)).body.referrals.by).toBeNull()
  })

  it('says when the contact is not here', async () => {
    const { call, person } = await open()
    const sam = await person('Sam Smith', 1)
    expect((await call('PUT', '/nobody/referrer', { contactId: sam.id })).status).toBe(404)
  })

  it('follows a referrer who is merged into another contact', async () => {
    const { call, person } = await open()
    const keep = await person('Sam Smith', 1)
    const from = await person('Sam S', 2)
    const taylor = await person('Taylor Reed', 3)
    await call('PUT', `/${taylor.id}/referrer`, { contactId: from.id })

    expect((await call('POST', `/${keep.id}/merge`, { fromId: from.id })).status).toBe(200)

    expect((await call('GET', `/${taylor.id}`)).body.referrals.by).toEqual({ id: keep.id, name: 'Sam Smith' })
  })

  it('keeps who referred the merged contact, but never makes someone their own referrer', async () => {
    const { call, person } = await open()
    const keep = await person('Taylor Reed', 1)
    const from = await person('Taylor', 2)
    const sam = await person('Sam Smith', 3)
    await call('PUT', `/${from.id}/referrer`, { contactId: sam.id })
    await call('PUT', `/${keep.id}/referrer`, { contactId: from.id })

    expect((await call('POST', `/${keep.id}/merge`, { fromId: from.id })).status).toBe(200)

    expect((await call('GET', `/${keep.id}`)).body.referrals).toEqual({
      by: { id: sam.id, name: 'Sam Smith' },
      sent: [],
    })
  })

  it('leaves archived contacts out of the list of people sent', async () => {
    const { call, repo, person } = await open()
    const sam = await person('Sam Smith', 1)
    const taylor = await person('Taylor Reed', 2)
    await call('PUT', `/${taylor.id}/referrer`, { contactId: sam.id })
    await repo.archive(taylor.id)
    expect((await call('GET', `/${sam.id}`)).body.referrals.sent).toEqual([])
  })
})
