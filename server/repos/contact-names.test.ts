import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestShop } from '../notifications/test-shop'
import { CallsRepo } from './calls-repo'
import { OpportunitiesRepo } from './opportunities-repo'

type Shop = Awaited<ReturnType<typeof openTestShop>>

/** A phone screen has no contact list beside it, so a deal and a call bring the name along. */
describe('who a deal or a call is with', () => {
  let shop: Shop
  beforeEach(async () => {
    shop = await openTestShop()
    await shop.db.query(`INSERT INTO contacts (id, location_id, name, phones) VALUES
      ('c1', 'shop', 'Dana Reed', '{+15035550111}'), ('c2', 'shop', NULL, '{+15035550122}')`)
    await shop.db.query(`INSERT INTO pipelines (id, location_id, name) VALUES ('p1', 'shop', 'Jobs')`)
    await shop.db.query(`INSERT INTO pipeline_stages (id, location_id, pipeline_id, name) VALUES ('s1', 'shop', 'p1', 'New')`)
  })
  afterEach(async () => {
    await (shop.db as { close?: () => Promise<void> }).close?.()
  })

  it('names the customer on each deal, by phone when there is no name', async () => {
    await shop.db.query(`INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, position) VALUES
      ('o1', 'shop', 'p1', 's1', 'c1', 'Fence', 1), ('o2', 'shop', 'p1', 's1', 'c2', 'Deck', 2), ('o3', 'shop', 'p1', 's1', NULL, 'Shed', 3)`)
    const repo = new OpportunitiesRepo(shop.db, 'shop')
    expect((await repo.listByPipeline('p1')).map((o) => o.contact_name)).toEqual(['Dana Reed', '+15035550122', null])
    expect((await repo.get('o1'))?.contact_name).toBe('Dana Reed')
    expect(await new OpportunitiesRepo(shop.db, 'other').listByPipeline('p1')).toEqual([])
    expect(await new OpportunitiesRepo(shop.db, 'other').get('o1')).toBeUndefined()
  })

  it('names the customer on each call', async () => {
    await shop.db.query(`INSERT INTO calls (id, location_id, contact_id, direction, status, provider) VALUES
      ('k1', 'shop', 'c1', 'inbound', 'completed', 'twilio')`)
    expect((await new CallsRepo(shop.db, 'shop').list()).map((c) => c.contact_name)).toEqual(['Dana Reed'])
    expect(await new CallsRepo(shop.db, 'other').list()).toEqual([])
  })
})
