# Social inbox: Instagram and Messenger messages show in Conversations

One job: take a message someone sends to a location's Instagram account or Facebook Page and show it in Conversations,
linked to the right contact. This contract ends when the message is saved and linked. It is receive only: replies are
sent from the Instagram or Messenger app. Posting to social pages is a separate feature (Settings, Social). No AI.

## Inputs

- This run: one signed delivery from Meta, or one owner's visit to Settings, Instagram & Messenger
- Every run: the location's switch (`settings.social_inbox.on`), its row in `meta_connections`, and the server settings

Do not load: other locations, other contacts' messages, any other Meta app.

Server settings, by vault name and environment name. With any of the first four missing, nothing can be connected. With
the app secret or verify token missing, the webhook is a 404.

| Vault name | Environment name | What it is |
|---|---|---|
| `openlevel:meta:app_id` | `OPENLEVEL_META_APP_ID` | The Meta app's id |
| `openlevel:meta:app_secret` | `OPENLEVEL_META_APP_SECRET` | Checks each delivery's signature and finishes the sign-in |
| `openlevel:meta:verify_token` | `OPENLEVEL_META_VERIFY_TOKEN` | A random phrase, typed into the Meta app too |
| `openlevel:meta:token_key` | `OPENLEVEL_META_TOKEN_KEY` | 32 random bytes in base64. Encrypts the Page token. Losing it means connecting again |
| `openlevel:meta:login_config_id` | `OPENLEVEL_META_LOGIN_CONFIG_ID` | Optional: a Facebook Login for Business configuration |

The Page's access token is made during the sign-in, so it cannot live in the server settings. It is kept in
`meta_connections`, encrypted, and never logged or returned.

To change this workflow, start with these files:

- Webhook and sign-in return: [webhooks-meta.ts](../../server/routes/webhooks-meta.ts)
- Saving, linking and the background check: [meta-inbox.ts](../../server/lib/meta-inbox.ts)
- Settings: [social-inbox.ts](../../server/routes/social-inbox.ts), [meta-connection.ts](../../server/lib/meta-connection.ts),
  [meta-login.ts](../../server/lib/meta-login.ts), [meta-config.ts](../../server/lib/meta-config.ts)
- Every call to Meta: [meta-graph.ts](../../server/lib/meta-graph.ts)
- Screens: [social-view.ts](../../src/features/conversations/social-view.ts),
  [SocialInboxSettingsPage.tsx](../../src/features/settings/SocialInboxSettingsPage.tsx)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Connect | Builds the Facebook sign-in, checks every permission was given, signs the Page up for messages while keeping what it already sends this app, and saves the token encrypted | None | An owner presses Connect Facebook, signs in, and picks a Page if there are several |
| 2. Turn on | Starts off. Only an owner changes it, and only once a Page is connected | None | An owner turns it on |
| 3. A message arrives | Checks the signature over the raw bytes, finds the location by Page or Instagram account id, and saves the message once | None | None |
| 4. Link the contact | A person seen before keeps their contact. Otherwise asks Meta for the handle and finds the contact that has it, or makes one. If Meta cannot say, the message shows with no contact and it tries again later | None | None |
| 5. Show it | Handle, Instagram or Messenger badge, and the time left in Meta's 24-hour reply window | None | Reads it and replies in the Instagram or Messenger app |
| 6. Watch the connection | Checks with Meta every hour and marks it broken only on a clear answer | None | Sees the warning in Conversations and connects again |

Addresses: `GET` and `POST /api/public/meta/webhook`, and `GET /api/public/meta/callback`.

A contact has a handle when a line in one of its notes starts `@handle on Instagram` or `@handle commented on Instagram`,
or when it is tagged `source-instagram` and the handle is its name.

## Rules

Code enforces these. Each proof is a test name in [meta-inbox.test.ts](../../server/routes/meta-inbox.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | OpenLevel never sends to Instagram or Messenger itself, for a person, the assistant or an approved draft. The one exception is a person's reply on an Instagram thread copied from Beeper, which waits for the relay ([ig-reply-relay](../ig-reply-relay/CONTEXT.md)) | `a person, the assistant and an approved draft are all refused`, and every test checks that no send was made |
| 2 | Off by default, and while off nothing is saved | `starts off, and while off a signed message saves nothing` |
| 3 | Only an owner connects, disconnects or turns it on | `only an owner turns it on`, `only an owner can start` |
| 4 | A missing, wrong or changed signature is a 401 and saves nothing | `a missing, wrong or changed signature is a 401` |
| 5 | A repeated message id is saved once | `the same message id twice, or at the same time, is saved once` |
| 6 | A message goes only to the location that connected that account | `an account no location connected is ignored, and one location never gets another's message` |
| 7 | One person is one contact: matched by handle, never by a lookalike, never in another location, never guessed | `uses the contact whose note says`, `does not mistake the note`, `several first messages at once make one contact`, `when Meta cannot say who it is` |
| 8 | The token is encrypted for its own location and never shown | `one Page connects by itself`, `a token saved for one location cannot be opened as another's` |
| 9 | Connecting keeps what the Page already sends this app | `keeps the fields the Page already sends this app` |
| 10 | It starts no assistant draft and no automation, and a person cannot ask for a draft | `starts no assistant draft and no automation`, `an operator cannot ask the assistant for a draft either` |

## When something goes wrong

- The message cannot be saved: Meta is told to try again, and what was already saved is not repeated. A message the
  database will never accept is logged and left out, because Meta switches off a webhook that keeps failing.
- The connection is broken: Conversations and the settings page say what is wrong and what to do.
- One Meta app has one webhook address for Instagram. Pointing an app that another tool already uses at OpenLevel takes
  that tool's messages away. Give OpenLevel its own app, or have the other tool pass deliveries on.

## Needs Bryan (never done by this work)

Creating or changing a Meta app, App Review, business verification, signing in with Facebook, and turning it on.
