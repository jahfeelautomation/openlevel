import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { FakeDatabase } from '../db/fake-database'
import { contactsRoute } from './contacts'
import { teamRoute } from './team'

// Contact owner routes: the team list for the picker, and setting or clearing the owner.
// The database rules (only this location's team, only this location's contact) are proven
// on PGlite in server/repos/contact-owner.test.ts; these check the HTTP contract.

function harness(db: FakeDatabase) {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', 'locA')
    await next()
  })
  app.route('/contacts', contactsRoute({ db }))
  app.route('/team', teamRoute({ db }))
  return app
}

const put = (app: Hono<AppEnv>, path: string, body: unknown) =>
  app.request(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('GET /team lists this location team with id and name only', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'op1', name: 'Zoe Park' }])
  const res = await harness(db).request('/team')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ team: [{ id: 'op1', name: 'Zoe Park' }] })
  expect(db.calls[0]?.params).toEqual(['locA'])
  expect(db.calls[0]?.sql).not.toMatch(/email|password|role/i)
})

test('PUT /contacts/:id/owner sets the owner and returns the contact', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'c1', owner_id: 'op2' }])
  const res = await put(harness(db), '/contacts/c1/owner', { ownerId: 'op2' })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, contact: { id: 'c1', owner_id: 'op2' } })
  expect(db.calls[0]?.params).toEqual(['locA', 'op2', 'c1'])
})

test('PUT /contacts/:id/owner with null clears the owner', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'c1', owner_id: null }])
  const res = await put(harness(db), '/contacts/c1/owner', { ownerId: null })
  expect(res.status).toBe(200)
  expect(db.calls[0]?.params).toEqual(['locA', null, 'c1'])
})

test('PUT /contacts/:id/owner refuses someone not on this team with a plain reason', async () => {
  const db = new FakeDatabase()
  db.enqueue([]) // the write matched nothing
  db.enqueue([]) // that person has no access here
  const res = await put(harness(db), '/contacts/c1/owner', { ownerId: 'op_out' })
  expect(res.status).toBe(400)
  expect(await res.json()).toEqual({ error: 'Pick someone on this team.' })
  expect(db.calls[1]?.params).toEqual(['op_out', 'locA'])
})

test('PUT /contacts/:id/owner returns 404 when the contact is not in this location', async () => {
  const db = new FakeDatabase()
  db.enqueue([]) // the write matched nothing
  db.enqueue([{ '?column?': 1 }]) // the person is on this team
  const res = await put(harness(db), '/contacts/missing/owner', { ownerId: 'op2' })
  expect(res.status).toBe(404)
})

test('PUT /contacts/:id/owner with null on a missing contact returns 404', async () => {
  const db = new FakeDatabase()
  db.enqueue([])
  const res = await put(harness(db), '/contacts/missing/owner', { ownerId: null })
  expect(res.status).toBe(404)
  expect(db.calls).toHaveLength(1)
})

test('PUT /contacts/:id/owner rejects a body without ownerId', async () => {
  const db = new FakeDatabase()
  const res = await put(harness(db), '/contacts/c1/owner', {})
  expect(res.status).toBe(400)
  expect(db.calls).toHaveLength(0)
})
