import { FakeDatabase } from '../db/fake-database'
import { CampaignRecipientsRepo } from './campaign-recipients-repo'

test('bulkInsert builds one value group per contact, reusing $1/$2', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'r1' }, { id: 'r2' }])
  const repo = new CampaignRecipientsRepo(db, 'locA')

  await repo.bulkInsert('cmp1', ['c1', 'c2'])
  const call = db.calls[0]!
  // location is $1, campaign is $2, then (id, contact) pairs from $3 up.
  expect(call.params[0]).toBe('locA')
  expect(call.params[1]).toBe('cmp1')
  expect(call.params).toContain('c1')
  expect(call.params).toContain('c2')
  expect(call.sql).toContain('($3,$1,$2,$4)')
  expect(call.sql).toContain('($5,$1,$2,$6)')
})

test('bulkInsert is a no-op on an empty audience (no query)', async () => {
  const db = new FakeDatabase()
  const repo = new CampaignRecipientsRepo(db, 'locA')

  const out = await repo.bulkInsert('cmp1', [])
  expect(out).toEqual([])
  expect(db.calls).toHaveLength(0)
})

test('listByCampaign scopes to location + campaign', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'r1' }])
  const repo = new CampaignRecipientsRepo(db, 'locA')

  await repo.listByCampaign('cmp1')
  expect(db.calls[0]?.params).toEqual(['locA', 'cmp1'])
})

test('move scopes to the location and needs the expected status', async () => {
  const db = new FakeDatabase()
  db.enqueue([{ id: 'r1' }])
  db.enqueue([])
  const repo = new CampaignRecipientsRepo(db, 'locA')

  expect(await repo.move('r1', 'waiting', 'sending')).toBe(true)
  expect(await repo.move('r1', 'waiting', 'sending')).toBe(false)
  expect(db.calls[0]?.params).toEqual(['locA', 'r1', 'waiting', 'sending', null])
  expect(db.calls[0]?.sql).toMatch(/location_id=\$1 AND id=\$2 AND status=\$3/)
})

test('listWaiting and countsByCampaign scope the read to the location ($1)', async () => {
  const db = new FakeDatabase()
  const repo = new CampaignRecipientsRepo(db, 'locA')

  await repo.listWaiting('cmp1')
  await repo.countsByCampaign()
  expect(db.calls.map((c) => c.params)).toEqual([['locA', 'cmp1'], ['locA']])
  for (const c of db.calls) expect(c.sql).toMatch(/WHERE location_id = \$1/i)
})
