import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { FakeDatabase } from '../db/fake-database'
import { campaignsRoute } from './campaigns'

function harness(db: FakeDatabase, locationId = 'locA') {
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', locationId)
    await next()
  })
  app.route('/', campaignsRoute({ db }))
  return app
}

function postJson(app: Hono<AppEnv>, path: string, body: unknown) {
  return app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('GET / lists campaigns scoped to the location', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'cmp1', location_id: 'locA', name: 'Spring blast' }])
  db.enqueue([{ campaign_id: 'cmp1', status: 'failed', n: 2 }]) // recipient counts
  const res = await harness(db).request('/')

  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    campaigns: [
      {
        id: 'cmp1',
        location_id: 'locA',
        name: 'Spring blast',
        delivery: { waiting: 0, sending: 0, sent: 0, failed: 2, uncertain: 0, skipped: 0 },
      },
    ],
  })
  expect(db.calls.map((x) => x.params)).toEqual([['locA'], ['locA']])
})

test('POST / creates a draft (201) with location_id set', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'cmp_new', location_id: 'locA', name: 'Cash offer', status: 'draft' }])
  const res = await postJson(harness(db), '/', { name: 'Cash offer', body: 'We buy houses' })

  expect(res.status).toBe(201)
  expect(await res.json()).toMatchObject({ ok: true, campaign: { id: 'cmp_new', status: 'draft' } })
  expect(db.calls[0]?.params[0]).toBe('locA')
})

test('POST / rejects an empty name (400)', async () => {
  const db = new FakeDatabase()
  const res = await postJson(harness(db), '/', { name: '', body: 'hi' })
  expect(res.status).toBe(400)
})

test('POST / rejects an empty body (400)', async () => {
  const db = new FakeDatabase()
  const res = await postJson(harness(db), '/', { name: 'No body', body: '' })
  expect(res.status).toBe(400)
})

test('GET /:id returns the campaign with its recipients', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'cmp1', location_id: 'locA', name: 'Spring blast' }]) // campaign
  db.enqueue([{ id: 'r1', campaign_id: 'cmp1' }]) // recipients
  const res = await harness(db).request('/cmp1')

  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    campaign: { id: 'cmp1', location_id: 'locA', name: 'Spring blast' },
    recipients: [{ id: 'r1', campaign_id: 'cmp1' }],
  })
  expect(db.calls[0]?.params).toEqual(['locA', 'cmp1']) // get campaign
  expect(db.calls[1]?.params).toEqual(['locA', 'cmp1']) // recipients by campaign
})

test('GET /:id is 404 when the campaign is not in this location', async () => {
  const db = new FakeDatabase()
  db.enqueue([]) // get -> none
  const res = await harness(db).request('/missing')
  expect(res.status).toBe(404)
})

test('POST /:id/send is 404 when the campaign is missing', async () => {
  const db = new FakeDatabase()
  db.enqueue([]) // get -> none
  const res = await harness(db).request('/missing/send', { method: 'POST' })
  expect(res.status).toBe(404)
})

test('POST /:id/send is 409 when the campaign is already sent', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'cmp1', status: 'sent', audience_tag: null }])
  const res = await harness(db).request('/cmp1/send', { method: 'POST' })
  expect(res.status).toBe(409)
})

test('POST /:id/send is 400 when the audience resolves to zero contacts', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'cmp1', status: 'draft', audience_tag: 'nobody' }]) // get campaign
  db.enqueue([]) // listByTag -> none
  const res = await harness(db).request('/cmp1/send', { method: 'POST' })
  expect(res.status).toBe(400)
})
