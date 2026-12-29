# Social posts: a scheduled post goes out at its time, once

One job: send a location's post to the channels picked for it, when its time comes or when someone presses Publish now.
Reading messages from Instagram and Messenger is a separate workflow ([social-inbox](../social-inbox/CONTEXT.md)). No AI.

## Inputs

- This run: one post, its words, photo address and picked channels
- Every run: the location's channel ids (Settings, Social) and its access keys in the vault

Do not load: other locations, contacts, conversations.

To change this workflow, start with these files:

- Sending, and the once-a-minute check: [post-due.ts](../../server/lib/social/post-due.ts)
- One call per channel: [post-publish.ts](../../server/lib/social/post-publish.ts)
- Routes: [social.ts](../../server/routes/social.ts)
- Screens: [SocialPage.tsx](../../src/features/social/SocialPage.tsx), [phone](../../mobile/app/%28app%29/social/index.tsx)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Write | Saves a draft, or a scheduled post with its time | None | Writes it, picks channels and a time |
| 2. Claim | Marks it "Going out", so only one sender can have it | None | None |
| 3. Send | Posts to each channel and saves what happened on each | None | None |
| 4. Tell | If a channel did not take it, says which one and why, in the bell and on phones | None | Fixes it and schedules it again |

## Rules

| # | Rule | Tested in |
|---|---|---|
| 1 | A post is sent once, even with two taps or two runs at the same moment | `server/routes/social.test.ts`, `server/lib/social/post-due.test.ts` |
| 2 | A draft never goes out by itself. Taking the time off a scheduled post makes it a draft | `server/routes/social.test.ts`, `server/lib/social/post-due.test.ts` |
| 3 | A post that did not go out is never tried again by itself | `server/lib/social/post-due.test.ts` |
| 4 | A post more than 6 hours late is held for a person | `server/lib/social/post-due.test.ts` |
| 5 | A post cut off partway is held after 15 minutes, because part of it may be live | `server/lib/social/post-due.test.ts` |
| 6 | One post that fails never holds up the next | `server/lib/social/post-due.test.ts` |

## Check

A person can see every post that did not go out, with the reason, at the top of Social Planner.
