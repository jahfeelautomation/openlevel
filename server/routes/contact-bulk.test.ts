import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppEnv } from '../app-env'
import type { Alert } from '../notifications/deliver'
import { openTestShop } from '../notifications/test-shop'
import { ContactsRepo } from '../repos/contacts-repo'
import { contactsRoute } from './contacts'

async function open() {
  const { db } = await openTestShop()
  const started: { contactId?: string | null; actorId?: string | null }[] = []
  const alerts: Alert[] = []
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'zoe')
    c.set('locationId', 'shop')
    await next()
  })
  app.route('/', contactsRoute({
    db,
    dispatch: async (e) => void started.push({ contactId: e.contactId, actorId: e.actorId }),
    notify: async (a) => void alerts.push(a),
  }))
  const bulk = async (body: unknown) => {
    const res = await app.request('/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    // biome-ignore lint/suspicious/noExplicitAny: test reads many reply shapes
    return { status: res.status, body: (await res.json()) as any }
  }
  const repo = new ContactsRepo(db, 'shop')
  const elsewhere = new ContactsRepo(db, 'other')
  const add = async (name: string, phone: string, to = repo) => (await to.upsertByMatch({ name, phone }, 'manual')).id
  const ann = await add('Ann Lee', '+16785550101')
  const bo = await add('Bo Diaz', '+16785550102')
  const cy = await add('Cy Holt', '+16785550103')
  const stranger = await add('Not Ours', '+16785550104', elsewhere)
  return { db, bulk, started, alerts, repo, elsewhere, ann, bo, cy, stranger }
}

describe('POST /bulk: one change to many contacts', () => {
  it('tags everyone who does not have the tag, and starts automations only for them', async () => {
    const s = await open()
    await s.repo.addTag(s.bo, 'vip')

    const r = await s.bulk({ ids: [s.ann, s.bo, s.cy], action: 'tag', tag: ' vip ' })

    expect(r.status).toBe(200)
    expect(r.body).toEqual({ ok: true, changed: 2, unchanged: 1, missing: 0 })
    for (const id of [s.ann, s.bo, s.cy]) expect((await s.repo.get(id))?.tags).toEqual(['vip'])
    expect(s.started.map((e) => e.contactId).sort()).toEqual([s.ann, s.cy].sort())
    expect(s.started.every((e) => e.actorId === 'zoe')).toBe(true)
  })

  it('writes down each new tag once', async () => {
    const s = await open()
    await s.bulk({ ids: [s.ann, s.ann, s.bo], action: 'tag', tag: 'vip' })
    await s.bulk({ ids: [s.ann, s.bo], action: 'tag', tag: 'vip' })

    const rows = await s.db.query<{ contact_id: string; source: string }>('SELECT contact_id, source FROM contact_tag_adds WHERE location_id = $1', ['shop'])
    expect(rows.map((r) => r.contact_id).sort()).toEqual([s.ann, s.bo].sort())
    expect(rows.every((r) => r.source === 'manual')).toBe(true)
  })

  it('never touches another business or a merged contact, and says how many it could not find', async () => {
    const s = await open()
    await s.repo.merge(s.ann, s.bo, 'zoe')

    const r = await s.bulk({ ids: [s.ann, s.bo, s.stranger, 'nobody'], action: 'tag', tag: 'vip' })

    expect(r.body).toEqual({ ok: true, changed: 1, unchanged: 0, missing: 3 })
    expect((await s.elsewhere.get(s.stranger))?.tags ?? []).toEqual([])
    expect(s.started.map((e) => e.contactId)).toEqual([s.ann])
  })

  it('takes a tag off without starting anything', async () => {
    const s = await open()
    await s.repo.addTag(s.ann, 'old')

    const r = await s.bulk({ ids: [s.ann, s.bo], action: 'untag', tag: 'old' })

    expect(r.body).toEqual({ ok: true, changed: 1, unchanged: 1, missing: 0 })
    expect((await s.repo.get(s.ann))?.tags).toEqual([])
    expect(s.started).toEqual([])
  })

  it('archives and restores', async () => {
    const s = await open()
    expect((await s.bulk({ ids: [s.ann, s.bo], action: 'archive' })).body).toEqual({ ok: true, changed: 2, unchanged: 0, missing: 0 })
    expect((await s.repo.list()).map((c) => c.id)).toEqual([s.cy])
    expect((await s.bulk({ ids: [s.ann, s.cy], action: 'restore' })).body).toEqual({ ok: true, changed: 1, unchanged: 1, missing: 0 })
    expect((await s.repo.list()).map((c) => c.id).sort()).toEqual([s.ann, s.cy].sort())
  })

  it('gives many contacts to one person with a single alert', async () => {
    const s = await open()
    await s.repo.setOwner(s.cy, 'al')

    const r = await s.bulk({ ids: [s.ann, s.bo, s.cy], action: 'owner', ownerId: 'al' })

    expect(r.body).toEqual({ ok: true, changed: 2, unchanged: 1, missing: 0 })
    for (const id of [s.ann, s.bo, s.cy]) expect((await s.repo.get(id))?.owner_id).toBe('al')
    expect(s.alerts).toHaveLength(1)
    expect(s.alerts[0]).toMatchObject({ kind: 'assigned', onlyTo: ['al'], actorId: 'zoe', target: { screen: 'contacts' } })
    expect(s.alerts[0]?.title).toMatch(/assigned you 2 contacts$/)
  })

  it('sends the usual alert, which opens the contact, when only one changed hands', async () => {
    const s = await open()
    await s.bulk({ ids: [s.ann], action: 'owner', ownerId: 'al' })
    expect(s.alerts).toHaveLength(1)
    expect(s.alerts[0]).toMatchObject({ target: { screen: 'contact', id: s.ann }, onlyTo: ['al'] })
  })

  it('clears the owner without an alert', async () => {
    const s = await open()
    await s.repo.setOwner(s.ann, 'al')
    const r = await s.bulk({ ids: [s.ann, s.bo], action: 'owner', ownerId: null })
    expect(r.body).toEqual({ ok: true, changed: 1, unchanged: 1, missing: 0 })
    expect((await s.repo.get(s.ann))?.owner_id).toBeNull()
    expect(s.alerts).toEqual([])
  })

  it('refuses an owner who is not on this team, and changes nothing', async () => {
    const s = await open()
    const r = await s.bulk({ ids: [s.ann], action: 'owner', ownerId: 'out' })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('Pick someone on this team.')
    expect((await s.repo.get(s.ann))?.owner_id).toBeNull()
  })

  it.each([
    ['nobody picked', { ids: [], action: 'archive' }],
    ['more than 500 people', { ids: Array.from({ length: 501 }, (_, i) => `c${i}`), action: 'archive' }],
    ['a blank tag', { ids: ['a'], action: 'tag', tag: '  ' }],
    ['no owner given', { ids: ['a'], action: 'owner' }],
    ['an unknown action', { ids: ['a'], action: 'delete' }],
  ])('refuses %s', async (_, body) => {
    const s = await open()
    expect((await s.bulk(body)).status).toBe(400)
  })
})
