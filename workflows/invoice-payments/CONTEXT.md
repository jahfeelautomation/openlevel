# Invoice payments: mark an invoice paid once, and only when the money matches

One job: take one payment, from Stripe, Square or a person, and either mark its invoice paid once or leave the invoice
alone and tell a person.

## Inputs

- This run: the payment, its invoice, and the links made for that invoice
- Every run: the location (sub-account), its connected payment provider, and that provider's signing key

Do not load: another location's invoices, or payments that don't belong to an invoice here.

To change this workflow, open only the group for the part you are changing. Each group plus this contract stays under
about 8,000 tokens.

- A payment from Stripe or Square (rules 1 to 9):
  - [server/routes/webhooks-payments.ts](../../server/routes/webhooks-payments.ts): only `POST /webhook`
  - [server/repos/invoices-repo.ts](../../server/repos/invoices-repo.ts): only `savePayment` to `hasPaymentReview`
  - [server/lib/payments/](../../server/lib/payments/): only `PaymentEvent` in `provider.ts`, and `parseEvent` in each
    adapter
  - [db/schema.sql](../../db/schema.sql): only the `invoices`, `invoice_checkout_links` and `invoice_payment_reviews`
    tables
- What a person can do (rules 10 to 13):
  - [server/routes/invoices.ts](../../server/routes/invoices.ts): only the routes from `PATCH /:id` down
  - [server/repos/invoices-repo.ts](../../server/repos/invoices-repo.ts): only `update` and the methods below it
- The screen (rules 14 to 16):
  - [src/features/payments/PaymentsPage.tsx](../../src/features/payments/PaymentsPage.tsx): only the functions from
    `choose` to `handleChecked`, the first load, the draft effect, and the payment and "changed" banners
  - [src/features/payments/payments-meta.ts](../../src/features/payments/payments-meta.ts): only `reviewText` and
    `failureText`

## Steps

OpenLevel never charges a card, moves money or gives refunds. It only writes down what happened.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Make a payment link (optional) | Asks the provider for a link for the invoice total. Saves every link, so a later payment can find its invoice | None | Clicks **Payment link** and gives it to the customer |
| 2. Get the payment | Checks the provider's signature, then finds the invoice in this location. Ignores payments that aren't for one | None | Or clicks **Record payment** for money received another way |
| 3. Check it | For Stripe and Square, checks that the money arrived and that the amount and currency match. For every payment, checks that the invoice isn't paid or void | None | For **Record payment**, checks the amount themselves |
| 4. Save it | Marks the invoice paid and adds the timeline entry in one save. If a Stripe or Square payment can't be applied, saves it for a person and leaves the invoice alone | None | None |
| 5. Check a payment that couldn't be applied | Shows it on the invoice until it's marked checked. Never applies it | None | Looks in Stripe or Square, decides what to do there, then clicks **Mark checked** |

## Rules

Code enforces these. Unless a proof says otherwise, it is a test in `server/routes/invoice-payments.test.ts`, which runs
the real routes and adapters on an in-memory Postgres with made-up signing keys. "App only" means a browser check on the
real screens with sample data and a stand-in for Stripe. Those checks aren't in the repo.

| # | Rule | Proof |
|---|---|---|
| 1 | Stripe and Square payments mark an invoice paid only if the amount and currency match exactly. Capital letters in the currency don't matter, and Square tips aren't counted | `a payment that cannot be applied goes to a person, once, and the invoice stays the same (%s)`: too little, too much, no amount, another currency, no currency. `a Square payment with a tip still matches, because the tip is not part of the invoice` |
| 2 | A Stripe checkout counts only after Stripe says it's paid | `an unpaid checkout does not pay the invoice until Stripe says the money arrived`, `a failed delayed payment leaves the invoice unpaid`, and `only a checkout Stripe says is paid counts (%s, %s)` in `stripe-adapter.test.ts` |
| 3 | An invoice is marked paid at most once, even with repeated or same-time payments. The same payment sent again changes nothing | `the same payment sent again changes nothing`, `two copies of one payment at the same time save one payment and one timeline entry`, `two different payments at the same time pay the invoice once, and the other goes to a person`, `recording a payment twice at the same time saves one payment and one timeline entry` |
| 4 | The payment and its timeline entry are saved together, or neither is | `the payment and its timeline entry are saved together, so a retry can finish the job`, `an invoice with no contact is paid without a timeline entry` |
| 5 | If a payment is for an invoice here but can't be applied, the invoice stays the same and one record is saved for a person. If that save fails, the provider is asked to try again | `a payment that cannot be applied goes to a person, once, and the invoice stays the same (%s)`, `an amount that is not whole cents goes to a person with no amount saved`, `if the record for a person cannot be saved, the processor is asked to send the payment again` |
| 6 | Once a payment is saved for a person, code never applies it, even after the invoice changes or the record is checked | `a payment sent to a person is never applied by code later, even after it is checked`, `a payment sent to a person just before the save is still not applied` |
| 7 | If the invoice changes just before the save, the payment is checked again. If it changes again, the provider is asked to send the payment again | `an invoice changed just before the save is checked again (%s)`, `if the invoice keeps changing, the processor is asked to send the payment again` |
| 8 | Payments that aren't for an invoice in this location are ignored and save nothing. A link or a payment to check from another location or provider doesn't change what happens here | `a payment unrelated to any invoice is ignored and saves nothing (%s)`, `a payment sent to another location cannot touch this invoice (%s)`, `a link saved for one processor does not match a payment from another`, `a link saved in another location does not match a payment here`, `a payment to check with the same ID %s does not stop this payment` |
| 9 | Every saved link can still be matched to its invoice, including older ones | `a payment through an older Square link still finds its invoice`, `updating the database keeps links made before this change, and is safe to repeat` |
| 10 | Changing the items or currency clears the current link. Saving the same items and currency keeps it | `changing the items clears the link, and paying the old amount goes to a person`, `changing the currency clears the link, but saving the same items and currency keeps it` |
| 11 | A new link is given out only if the invoice is still open and its items and currency haven't changed. If two are made at once, both people get the same one | `a link is not handed out if the invoice changed while it was being made, but it can still be matched (%s)`, `two links made at the same time give both people the same link, and both can be matched`, `a link someone else just made is not handed out if the invoice was then %s`, `the old link is not handed out if the items changed while a new one was made` |
| 12 | A paid or void invoice can't be edited, sent, voided, paid by hand or given a link. The error says whether it is paid or void, and that nothing was changed. If a payment arrives just before one of those saves, the payment is kept | `a paid or void invoice cannot be changed (%s)`, `an invoice in another location is not found (%s)`, `a payment that arrives just before a person saves is kept (%s)` |
| 13 | Marking a payment checked changes only that record, in this location and on its own invoice | `the invoice list shows payments to check, and checking one changes only that record` |
| 14 | If an action is refused or can't be confirmed, the screen says why, naming the invoice, before the latest invoices load. If it can't be confirmed, it asks the person to check before trying again. A failed save that the server didn't refuse doesn't reload, so the edits stay. One action runs at a time, and a slow answer doesn't change another invoice or copy its link. A payment to check shows on its invoice and in the list, on a phone too | App only. On the old screen, each of the 12 browser proofs had at least one failing check. The phone-size proof was written after the screen code |
| 15 | If the invoices or contacts can't load when the page opens, the screen says so and offers **Try again**. It never shows "No invoices yet" or zero totals instead | App only |
| 16 | If the open invoice changes while the person has unsaved edits, the edits stay and the screen names the invoice and says it changed. **Load latest** drops the edits. **Save** keeps the person's version. If the invoice was paid or voided, the edits are dropped and the screen says why. The person's own save isn't reported as a change | App only |

Checked by breaking the code on purpose, one rule at a time: 71 server breaks, then 17 screen breaks, then 9 for rules 15
and 16. Every break that
the tests missed got a new test, except these second checks. No request can get past the first check, so breaking the
second one changes nothing a person or provider sees:

- The location checks inside the payment save and the link save. Both get an invoice already found in this location, and
  invoice IDs are unique.
- The first check in **Record payment**. The save refuses a paid or void invoice anyway, with the same message.
- The banner's own checks that the open invoice can still be edited and is the one that changed. The banner is cleared
  whenever the invoice is paid, voided or another one is picked. The checks only stop it showing for a moment first.
- The open-invoice check in the helper that pays sample invoices. Only sample data uses it.
- On the screen, **Save** can be clicked during another action. The click is ignored, but no proof checks it.

## Outputs

- A paid invoice, with the payment method and, for Stripe or Square, the payment's ID (`provider_payment_id`)
- One `payment_received` timeline entry, if the invoice has a contact
- A row in `invoice_payment_reviews` for each Stripe or Square payment that couldn't be applied
- A row in `invoice_checkout_links` for each link

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The amount or currency is different, often from an older link | A payment to check. The invoice stays unpaid | Looks in Stripe or Square, then decides whether to refund it there, ask for the rest, or use **Record payment** |
| A void invoice is paid, or a paid invoice is paid again | A payment to check | Usually refunds the customer in Stripe or Square |
| Stripe says the checkout isn't paid yet | Nothing. The invoice stays unpaid | Waits. Stripe sends another event if the money arrives |
| A save fails | Nothing from that save. The provider gets an error and should send the payment again | Checks the provider's webhook page if the invoice stays unpaid |
| The customer paid while a person was using an older screen | The payment. The person's change isn't saved | Reads the message and checks the updated invoice |
| The invoices can't load when the page opens | Nothing | Clicks **Try again** |
| The open invoice changed while a person was editing it | The other change. The person's edits stay on screen, unsaved | Saves to keep their version, or clicks **Load latest** |
| The invoice changed while a link was being made | The link, but only to match a payment. It isn't given out | Checks the invoice and makes a new link |

## Check

- Automated: `npx vitest run server/routes/invoice-payments.test.ts server/routes/invoices.test.ts
  server/routes/webhooks-payments.test.ts server/repos/invoices-repo.test.ts server/lib/payments`
- In the app: use sample data and a stand-in provider. Pay an invoice while its **Record payment** window is open, then
  confirm. It should say the invoice is already paid, and show one payment. Pay another invoice the wrong amount. It
  should stay unpaid and show the payment until you click **Mark checked**. Repeat the second check on a phone-size
  screen
- A person checks: what to do about each payment that couldn't be applied

## Known limits

- **Real Postgres, Stripe and Square are untested.** The tests run one query at a time, so they don't prove what happens
  when two servers save at the same moment.
- Older links still work at the provider. OpenLevel doesn't cancel them. Stripe links expire after 24 hours by default,
  but the screen still shows the expired one until the items or currency change. The API can replace it.
- Square payments are matched by the order ID from when the link was made. Square's documents, as far as they were
  checked, don't promise that the payment has the same ID. If it doesn't, the payment is ignored.
- There is one payment for each invoice. Part payments go to a person. Refunds aren't tracked.
- The amount paid isn't saved on the invoice. **Record payment** doesn't ask for an amount.
- A paid invoice can't be reopened or voided, even if the payment was recorded by mistake.
- Invoices paid before this change have no payment ID. If the provider sends one of those payments again, it goes to a
  person. Old paid invoices that were later sent again or voided aren't repaired.
- If a provider's account uses an older Stripe version that reports converted amounts, a payment in another currency goes
  to a person.
- If the provider makes a link but saving it fails, the link isn't given out or saved.
- Stop the old server before updating the database. A link that the old server makes after the update isn't saved in the
  list of links until the next update.
- Links saved on invoices edited before this change aren't cleared. A payment through one for the old amount goes to a
  person.
- If the invoice is edited while copies of one payment are handled at the same moment, real Postgres might both save a
  payment to check and apply that payment. This comes from reading the code and wasn't tested.
- A tab opened before a link was cleared can still copy the old link.
- If an action fails after the person switches sub-accounts, no message is shown.
- Picking another invoice, or clicking **New**, drops unsaved edits without asking.
- Saving after someone else's change replaces their change. There is no merge. The banner says it changed first.
- The screen shows the amount of a payment to check only in US dollars. For other currencies, it says to check the
  amount in Stripe or Square.
- The server can't tell an AI using an operator login from a person. The in-app assistant and the MCP have no invoice
  tools.
- Sending an invoice only marks it sent. Its timeline entry is a separate save. This contract doesn't cover subscriptions,
  coupons or products.
