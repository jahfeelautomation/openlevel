# Design: make the useful thing stand out

One job: every screen shows its single most useful next step loudest, shows anything waiting on a person's
decision clearly, and keeps everything else quiet.

## Inputs

- Reference (every change): the owner's design, the desktop and phone contact page (kept in the private project
  notes). Its colors are below as tokens.
- This change: the screen being restyled

Do not load: other screens' code, or the workflow contracts of features the screen only shows.

To change the look, start with these files:

- [src/index.css](../../src/index.css): the tokens under `@theme`
- [src/features/shell/AppShell.tsx](../../src/features/shell/AppShell.tsx): the side menu
- [src/components/ui/next-step-card.tsx](../../src/components/ui/next-step-card.tsx): the next-step card
- [src/features/conversations/ReviewPanel.tsx](../../src/features/conversations/ReviewPanel.tsx): the suggestion card
- [src/features/today/](../../src/features/today/) and [src/features/review/](../../src/features/review/): Today and
  Needs review

## Tokens

Set once in `src/index.css` under `@theme`. Screens use the token names, never raw colors.

| Token | Value | Use |
|---|---|---|
| `ink` | `#18352a` | The side menu, the next-step card, primary buttons, headings |
| `ink-soft` | `#2b493b` | The active item in the side menu |
| `lime` | `#d5eca2` | The one action on the next-step card, the logo tile, the active menu icon |
| `canvas` | `#f4f6f1` | The page behind everything |
| `surface` | `#fffffc` | Cards and rows |
| `panel` | `#e8efe5` | Side panels and quiet badges |
| `suggest` | `#f5f1d5` | Anything AI suggested that nothing has saved or sent yet |
| `suggest-button` | `#e9e3bf` | Edit, Reject and Dismiss on a suggestion |

`brand` maps to the ink greens and `slate` to green-grays, so every screen moved to the design at once. `rose`,
`amber` and `emerald` stay for warnings, due dates and done.

## The three kinds of thing on a screen

| Kind | Looks like | Example |
|---|---|---|
| The next step (one per screen, at most) | Dark `ink` card, white heading, one lime button | The next task on Today and on a contact |
| A decision waiting on a person | `suggest` card headed "Agent suggestion / Not sent", the text, Approve (ink), Edit and Reject | An AI reply draft |
| Everything else | `surface` rows on `canvas` | Lists, activity |

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Side menu | Shows the six main jobs first: Today, Contacts, Deals, Conversations, Calendar, Needs review. Every other screen is under More, which opens by itself on those screens. Settings sits at the bottom | None | Picks a screen |
| 2. Today (the home screen) | Picks the next step: open tasks the person owns or nobody owns, late first, then due today, then upcoming, then undated. Lists conversations where the customer wrote last and no reply was sent (longest waiting first), bookings in the next 7 days, and what is late or due today, and links to Needs review when AI replies wait. Each item says why it is there and links to its conversation or contact | None | Opens it and replies, or does the task |
| 3. Needs review | Lists every AI reply still waiting, newest first, with who it is for and what they wrote. Replies a newer customer message made out of date are left off here; they show in their conversation | Wrote the reply earlier (reply-approval) | Approves, edits or rejects each one, with the same rules as in the conversation |

## Rules

| # | Rule | Proof |
|---|---|---|
| 1 | The next step is the most urgent open task that is mine or unowned; done tasks and other people's tasks never show | `src/features/today/next-step.test.ts`. App |
| 2 | Needs review shows waiting replies only, newest first, with the contact and their message; approved, rejected and out-of-date replies never show | `server/routes/needs-review.test.ts`. App |
| 3 | Needs review never shows another location's replies | `server/routes/needs-review.test.ts` |
| 4 | Approving from Needs review follows reply-approval: one send, nothing sent without a click | The same `ReviewPanel` and server route; app |
| 5 | Waiting for a reply lists open conversations where the customer wrote last; only a sent reply takes one off (not sent, failed, unconfirmed or sending do not); closed ones and other locations never show | `server/routes/today-unanswered.test.ts`. App |
| 6 | Coming up lists bookings in the next 7 days, soonest first, never cancelled, no-show or past ones, each with the booked person's name (never a name from another location) | `src/features/today/next-step.test.ts`, `server/routes/appointments-contact-name.test.ts`. App |

"App" means checked in the web app with sample data (`ui-proof/design` in the private project notes).

## Check

- Automated: `npx vitest run src/features/today server/routes/needs-review.test.ts server/routes/today-unanswered.test.ts`
- Each restyled screen is checked in the web app on desktop (1440 wide) and phone (375 wide), and the screen's older
  proofs still pass.
- A person checks: on each screen, is the most useful thing the first thing you see?

## Known limits

- The font is Lato, regular and bold only, self-hosted under `src/assets/fonts/lato` with its license. Medium shows as
  regular and semibold as bold.
- Most screens only took the new colors; only Today, Needs review, the contact page and the side menu use the three
  kinds above so far. Planned next, in this order: Contacts list, Deals, Conversations, Calendar, Tasks; then the
  screens under More (Automations, Invoices and payments, Campaigns, Forms, Reporting, Settings and the rest).
- Needs review and Waiting for a reply show at most 50 each.
- Waiting for a reply counts any sent reply, even one that does not answer the question.
- Coming up shows every booking at this location, not only the person's own.
