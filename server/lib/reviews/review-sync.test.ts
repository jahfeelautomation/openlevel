import { describe, expect, it, vi } from 'vitest'
import { FakeDatabase } from '../../db/fake-database'
import type { Alert } from '../../notifications/deliver'
import type { ResolvedReviewSource } from './resolve'
import { syncReviews } from './review-sync'

function resolverFor(map: Record<string, ResolvedReviewSource>) {
  return vi.fn(async (_db: unknown, _loc: string, source: string) => {
    const resolved = map[source]
    if (!resolved) throw new Error(`unexpected source ${source}`)
    return resolved
  })
}

describe('syncReviews', () => {
  it('imports + updates per connected source and reports unconnected ones honestly', async () => {
    const db = new FakeDatabase()
    db.enqueue([{ id: 'rv1', location_id: 'locA', inserted: true }]) // first upsert -> new row
    db.enqueue([{ id: 'rv2', location_id: 'locA', inserted: false }]) // second upsert -> refresh
    const resolveSource = resolverFor({
      google: {
        ok: true,
        reviewSource: {
          source: 'google',
          fetchReviews: async () => [
            { externalId: 'gr_1', rating: 5, body: 'Great.', reviewerName: 'M', createdAt: null },
            { externalId: 'gr_2', rating: 4, body: null, reviewerName: null, createdAt: null },
          ],
        },
      },
      facebook: { ok: false, reason: 'facebook page id is not configured' },
    })

    const results = await syncReviews({ db, resolveSource }, 'locA')

    expect(results).toEqual([
      { source: 'google', ok: true, imported: 1, updated: 1 },
      { source: 'facebook', ok: false, reason: 'facebook page id is not configured' },
    ])
    // every upsert is scoped to the location ($1)
    expect(db.calls).toHaveLength(2)
    expect(db.calls[0]?.params?.[0]).toBe('locA')
    expect(db.calls[1]?.params?.[0]).toBe('locA')
    expect(resolveSource).toHaveBeenCalledWith(db, 'locA', 'google')
    expect(resolveSource).toHaveBeenCalledWith(db, 'locA', 'facebook')
  })

  it('reports a platform fetch failure as that source reason without sinking the other source', async () => {
    const db = new FakeDatabase()
    db.enqueue([{ id: 'rv_fb', location_id: 'locA', inserted: true }])
    const resolveSource = resolverFor({
      google: {
        ok: true,
        reviewSource: {
          source: 'google',
          fetchReviews: async () => {
            throw new Error('google reviews fetch failed: 403')
          },
        },
      },
      facebook: {
        ok: true,
        reviewSource: {
          source: 'facebook',
          fetchReviews: async () => [
            { externalId: 'og_1', rating: 5, body: null, reviewerName: null, createdAt: null },
          ],
        },
      },
    })

    const results = await syncReviews({ db, resolveSource }, 'locA')

    expect(results).toEqual([
      // adapter errors carry only the HTTP status — safe to surface verbatim
      { source: 'google', ok: false, reason: 'google reviews fetch failed: 403' },
      { source: 'facebook', ok: true, imported: 1, updated: 0 },
    ])
  })

  it('counts an empty platform answer as an honest zero', async () => {
    const db = new FakeDatabase()
    const resolveSource = resolverFor({
      google: {
        ok: true,
        reviewSource: { source: 'google', fetchReviews: async () => [] },
      },
      facebook: { ok: false, reason: 'facebook page token is not configured' },
    })

    const results = await syncReviews({ db, resolveSource }, 'locA')
    expect(results[0]).toEqual({ source: 'google', ok: true, imported: 0, updated: 0 })
    expect(db.calls).toHaveLength(0) // nothing fabricated
  })
})

describe('alerts for reviews that came in', () => {
  const review = (id: string, rating: number, body: string | null, reviewerName: string | null) =>
    ({ externalId: id, rating, body, reviewerName, createdAt: null })
  async function sync(reviews: ReturnType<typeof review>[], inserted: boolean[]) {
    const db = new FakeDatabase()
    reviews.forEach((r, i) => db.enqueue([{
      id: `rv${i}`, location_id: 'locA', contact_id: null, rating: r.rating, body: r.body, reviewer_name: r.reviewerName, inserted: inserted[i],
    }]))
    const alerts: Alert[] = []
    const resolveSource = resolverFor({
      google: { ok: true, reviewSource: { source: 'google', fetchReviews: async () => reviews } },
      facebook: { ok: false, reason: 'not connected' },
    })
    await syncReviews({ db, resolveSource, notify: async (a) => void alerts.push(a), by: 'zoe' }, 'locA')
    return alerts
  }

  it('one new review says who and what, and leaves out the person who pressed Sync', async () => {
    const alerts = await sync([review('g1', 5, 'Great work', 'Mia'), review('g2', 4, null, null)], [true, false])
    expect(alerts).toMatchObject([{ kind: 'review', actorId: 'zoe', title: '5 star review from Mia', body: 'Great work', target: { screen: 'reviews' } }])
  })

  it('a first import of many is one alert, not one each', async () => {
    const alerts = await sync([review('g1', 5, 'a', 'Mia'), review('g2', 2, 'b', 'Bo'), review('g3', 4, 'c', 'Cy')], [true, true, true])
    expect(alerts).toMatchObject([{ kind: 'review', actorId: 'zoe', title: '3 new reviews', body: 'Lowest is 2 stars', target: { screen: 'reviews' } }])
  })

  it('nothing new is no alert', async () => {
    expect(await sync([review('g1', 5, 'a', 'Mia')], [false])).toEqual([])
  })
})
