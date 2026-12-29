import { beforeEach, expect, test } from 'vitest'
import type { Alert } from '../../notifications/deliver'
import { openTestShop } from '../../notifications/test-shop'
import { SocialAccountsRepo } from '../../repos/social-accounts-repo'
import { SocialPostsRepo } from '../../repos/social-posts-repo'
import { publishDuePosts } from './post-due'

let shop: Awaited<ReturnType<typeof openTestShop>>
let posts: SocialPostsRepo
let account: string
let sent: string[]
let alerts: Alert[]
let broken: string | null
const DUE = '2027-01-05T15:00:00.000Z'

beforeEach(async () => {
  shop = await openTestShop()
  posts = new SocialPostsRepo(shop.db, 'shop')
  account = (await new SocialAccountsRepo(shop.db, 'shop').create({ platform: 'facebook', handle: 'Shop' })).id
  sent = []
  alerts = []
  broken = null
})

const run = (now: string) =>
  publishDuePosts({
    db: shop.db,
    now: () => new Date(now),
    notify: (a) => void alerts.push(a),
    throttleMs: 0,
    resolvePublisher: async () =>
      broken
        ? { ok: false, reason: broken }
        : { ok: true, publisher: { platform: 'facebook', publish: async (m) => { sent.push(m.text); return { platform: 'facebook', externalId: `live_${sent.length}` } } } },
  })
const post = (body: string, scheduledAt: string | null = DUE, accountIds = [account]) =>
  posts.create({ body, status: scheduledAt ? 'scheduled' : 'draft', scheduledAt, accountIds })

test('a scheduled post goes out at its time, once', async () => {
  const { id } = await post('Open house')
  await run('2027-01-05T14:59:00Z')
  expect(sent).toEqual([])
  await run('2027-01-05T15:00:10Z')
  await run('2027-01-05T15:01:10Z')
  expect(sent).toEqual(['Open house'])
  expect(await posts.get(id)).toMatchObject({ status: 'published', problem: null })
  expect((await posts.listTargets(id))[0]).toMatchObject({ status: 'published', external_id: 'live_1' })
  expect(alerts).toEqual([])
})

test('two runs at the same moment still send it once', async () => {
  await post('Open house')
  await post('Second one')
  await Promise.all([run('2027-01-05T15:00:10Z'), run('2027-01-05T15:00:10Z')])
  expect(sent.sort()).toEqual(['Open house', 'Second one'])
})

test('a draft never goes out by itself', async () => {
  await post('Not yet', null)
  await run('2027-01-05T15:00:10Z')
  expect(sent).toEqual([])
})

test('a post that cannot go out says why, tells the team once, and is not tried again', async () => {
  broken = 'no Facebook page is set'
  const { id } = await post('Open house')
  await run('2027-01-05T15:00:10Z')
  broken = null
  await run('2027-01-05T15:01:10Z')
  expect(sent).toEqual([])
  expect(await posts.get(id)).toMatchObject({ status: 'failed', problem: 'Facebook: no Facebook page is set' })
  expect(alerts).toHaveLength(1)
  expect(alerts[0]).toMatchObject({
    locationId: 'shop', kind: 'post_failed', title: 'A social post did not go out',
    body: 'Facebook: no Facebook page is set · Open house', target: { screen: 'social', id },
  })
})

test('one post that cannot go out does not hold up the next', async () => {
  await post('No channel', '2027-01-05T14:58:00.000Z', [])
  await post('Open house')
  await run('2027-01-05T15:00:10Z')
  expect(sent).toEqual(['Open house'])
  expect(alerts).toHaveLength(1)
})

test('a post hours late is held for a person instead of surprising everyone', async () => {
  const { id } = await post('Happy New Year')
  await run('2027-01-05T21:00:01Z')
  expect(sent).toEqual([])
  expect(await posts.get(id)).toMatchObject({ status: 'failed' })
  expect((await posts.get(id))?.problem).toContain('more than 6 hours late')
})

test('a post cut off halfway is never sent again by itself', async () => {
  const { id } = await post('Open house')
  await shop.db.query("UPDATE social_posts SET status='publishing', updated_at='2027-01-05T15:00:10Z' WHERE id=$1", [id])
  await run('2027-01-05T15:05:00Z')
  expect((await posts.get(id))?.status).toBe('publishing')
  await run('2027-01-05T15:16:00Z')
  expect(sent).toEqual([])
  expect((await posts.get(id))?.problem).toContain('Check the channel')
  expect(alerts).toHaveLength(1)
})

test('a post that reached only some channels says which one it missed', async () => {
  const page = (await new SocialAccountsRepo(shop.db, 'shop').create({ platform: 'linkedin', handle: 'Shop' })).id
  const { id } = await post('Open house', DUE, [account, page])
  await publishDuePosts({
    db: shop.db, now: () => new Date('2027-01-05T15:00:10Z'), notify: (a) => void alerts.push(a), throttleMs: 0,
    resolvePublisher: async (_db, _loc, platform) =>
      platform === 'linkedin'
        ? { ok: false, reason: 'no key' }
        : { ok: true, publisher: { platform, publish: async () => ({ platform, externalId: 'live' }) } },
  })
  expect((await posts.get(id))?.status).toBe('published')
  expect(alerts[0]).toMatchObject({ title: 'A social post missed a channel', body: 'LinkedIn: no key · Open house' })
})
