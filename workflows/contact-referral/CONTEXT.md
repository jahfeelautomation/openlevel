# Contact referral: who sent this person

One job: remember which contact sent another contact, and show it from both sides.

## Inputs

- This run: one contact, and the contact who sent them (or nobody)
- Every run: nothing else

Do not load: contacts of another business, message text, the AI agent's settings.

To change this workflow, start with these files:

- [server/routes/contacts.ts](../../server/routes/contacts.ts): `PUT /contacts/:id/referrer`, and `referrals` in `GET /contacts/:id`
- [server/repos/contacts-repo.ts](../../server/repos/contacts-repo.ts): `setReferrer` and `referrals`
- Website: [referrals.ts](../../src/features/contacts/referrals.ts), [ContactReferrer.tsx](../../src/features/contacts/ContactReferrer.tsx)
- Phone app: [referrals.ts](../../mobile/lib/referrals.ts), `mobile/app/contact/[id].tsx`

The website and the phone app each keep their own copy of the same small file. Change both.

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Choose | Lists this business's contacts, without the one that is open | None | Picks who sent them, or clears it |
| 2. Save | Checks both contacts belong to this business | None | None |
| 3. Show | Names the sender on one page and everyone they sent on the other | None | Opens either contact |

## Rules

Code enforces these. The tests are in `server/routes/contact-referral.test.ts`,
`src/features/contacts/referrals.test.ts` and `mobile/lib/referrals.test.ts`.

- A person picks who sent a contact. The AI agent has no tool for it.
- A contact cannot refer themselves.
- The sender must be a live contact of the same business. Archived and merged contacts cannot be picked.
- When two contacts are merged, the kept contact keeps who sent them, and gains it if it was missing. Everyone the
  other contact sent now counts for the kept one.
- Archived and merged people are left out of the list of who a contact has sent.

## Output

`contacts.referred_by`, and nothing else. No automation starts, no message is sent and no reward is paid.

Affiliates are a different feature: partners with a link and a commission. See `src/features/affiliates`.
