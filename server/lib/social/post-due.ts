import type { Database } from '../../db/database'
import type { Notify } from '../../notifications/people-alerts'
import { oneLine } from '../../notifications/from-event'
import { SocialAccountsRepo } from '../../repos/social-accounts-repo'
import { type SocialPost, SocialPostsRepo } from '../../repos/social-posts-repo'
import { publishSocialPost, type PublishSocialPostDeps, type PublishSocialPostResult } from './post-publish'

/** A post this late, for example after a long outage, waits for a person instead of going out as old news. */
const TOO_LATE_HOURS = 6
/** Sending takes seconds. One still going after this was cut off, and part of it may already be live. */
const CUT_OFF_MINUTES = 15

const LABELS: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', google_business: 'Google Business',
  linkedin: 'LinkedIn', tiktok: 'TikTok', x: 'X', youtube: 'YouTube',
}

/** Send one claimed post to its channels and save what happened on each. The "Publish now" button and the
 *  clock both come through here. The caller claims the post first, so it can only be sent once. */
export async function sendPost(deps: PublishSocialPostDeps, post: SocialPost, now = new Date()): Promise<PublishSocialPostResult> {
  const repo = new SocialPostsRepo(deps.db, post.location_id)
  const targets = await repo.listTargets(post.id)
  const accounts = await new SocialAccountsRepo(deps.db, post.location_id).list()
  const platforms = new Map(accounts.map((a) => [a.id, a.platform]))
  const result = await publishSocialPost(deps, {
    locationId: post.location_id,
    post: { body: post.body, mediaUrl: post.media_url ?? undefined },
    targets: targets.map((t) => ({ accountId: t.account_id, platform: platforms.get(t.account_id) ?? 'unknown' })),
  })
  if (result.ok) {
    await repo.recordTargetOutcomes(post.id, result.outcomes)
    await repo.publish(post.id, now.toISOString())
  }
  return result
}

export interface DuePostDeps extends PublishSocialPostDeps {
  notify?: Notify
  now?: () => Date
}

/** Sends every scheduled post whose time has come. Runs every minute. A post that does not go out is marked
 *  with the reason and the team is told. It is never tried again by itself, so nothing is ever posted twice. */
export async function publishDuePosts(deps: DuePostDeps): Promise<void> {
  const { db } = deps
  const now = deps.now?.() ?? new Date()

  const held = await db.query<SocialPost>(
    `UPDATE social_posts SET status = 'failed', updated_at = $1::timestamptz,
            problem = CASE status WHEN 'publishing'
              THEN 'Sending was cut off partway. Check the channel before you send it again.'
              ELSE 'Its time came more than ${TOO_LATE_HOURS} hours late, so it was held for you to check.' END
      WHERE (status = 'publishing' AND updated_at < $1::timestamptz - make_interval(mins => ${CUT_OFF_MINUTES}))
         OR (status = 'scheduled' AND scheduled_at < $1::timestamptz - make_interval(hours => ${TOO_LATE_HOURS}))
      RETURNING *`,
    [now],
  )
  for (const post of held) await tell(deps, post, 'A social post did not go out', post.problem ?? '')

  for (;;) {
    const [post] = await db.query<SocialPost>(
      `UPDATE social_posts SET status = 'publishing', updated_at = $1::timestamptz
        WHERE status = 'scheduled' AND id = (
          SELECT id FROM social_posts WHERE status = 'scheduled' AND scheduled_at <= $1::timestamptz
           ORDER BY scheduled_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING *`,
      [now],
    )
    if (!post) return
    try {
      const result = await sendPost(deps, post, now)
      const problem = result.outcomes
        .filter((o) => o.status === 'failed')
        .map((o) => `${LABELS[o.platform] ?? o.platform}: ${o.detail}`)
        .join('; ') || (result.ok ? '' : 'No channel is picked for this post.')
      if (!result.ok) await new SocialPostsRepo(db, post.location_id).fail(post.id, problem)
      if (problem) await tell(deps, post, result.ok ? 'A social post missed a channel' : 'A social post did not go out', problem)
    } catch (err) {
      // Left as "publishing": the cut-off rule above hands it to a person, because part of it may be live.
      console.error('A scheduled social post was cut off:', err instanceof Error ? err.message : err)
    }
  }
}

async function tell(deps: DuePostDeps, post: SocialPost, title: string, problem: string): Promise<void> {
  try {
    await deps.notify?.({
      locationId: post.location_id,
      kind: 'post_failed',
      eventKey: `post_failed:${post.id}:${post.scheduled_at ? new Date(post.scheduled_at).getTime() : 'now'}`,
      title,
      body: oneLine([problem, post.body].filter(Boolean).join(' · ')),
      target: { screen: 'social', id: post.id },
    })
  } catch (err) {
    console.error('Could not raise an alert:', err instanceof Error ? err.message : err)
  }
}
