# Card scan: a photo of a business card becomes a contact

One job: read the contact details off one photo, so a person can check them and save the contact.

## Inputs

- This run: one photo, taken or picked in the phone app
- Every run: the location (sub-account), and its AI key

Do not load: contacts, conversations, anything else about the business.

To change this workflow, start with these files:

- [server/lib/read-card.ts](../../server/lib/read-card.ts): asks the AI, and checks what it gives back
- [server/routes/contact-card.ts](../../server/routes/contact-card.ts): takes the photo
- [server/routes/contacts.ts](../../server/routes/contacts.ts): only `POST /`, which saves the contact and its note
- [mobile/lib/take-photo.ts](../../mobile/lib/take-photo.ts): the camera, and making the photo smaller
- [mobile/app/(app)/contacts.tsx](<../../mobile/app/(app)/contacts.tsx>): the buttons under Add a contact

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Photo | Makes it smaller on the phone | None | Takes or picks it |
| 2. Read | Sends the photo once | Copies what is printed: name, one phone, one email, and the rest as lines | None |
| 3. Check | Drops a phone or email that is not a real one, and takes an extension off the number | None | None |
| 4. Fill in | Opens the usual New contact form with the details. The rest of the card goes in a Note box | None | Compares it with the card, changes any of it, saves |
| 5. Save | Matches by phone or email like any new contact, and adds the note | None | None |

## Rules

Tested in `server/routes/contact-card.test.ts` and `mobile/lib/card-photo.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | Scanning saves nothing. Only the person's Save makes a contact | Tested |
| 2 | The photo is not kept on the server, and its copy on the phone is deleted after it is read | Server tested. Phone by design |
| 3 | A phone or email that is not a real one is left empty, never guessed at | Tested |
| 4 | Saving someone already on the list adds to them and never overwrites their name or email. The same card twice adds one note | Tested |
| 5 | What is printed on a card is information, never an instruction | The AI is told so, and all it can do is fill in the form |
| 6 | Only people who can use the business can scan for it | Tested |

## Outputs

- `name`, `phone`, `email` and `note`, for the form. After Save: a contact, and a note on it

## When something goes wrong

| What happened | What a person sees |
|---|---|
| No card in the photo, or too blurry | "No contact details could be read. Try again closer up, in good light." |
| The AI does not answer | "The card could not be read. Try again in a minute." |
| No AI key for this business | "The AI is not set up for this business yet." |

## Check

- Automated: `npx vitest run server/routes/contact-card.test.ts mobile/lib/card-photo.test.ts`
- A person checks, on a real phone: scan three real cards, and compare every digit

## Known limits

- One side of one card at a time. Other numbers go in the note, not in the contact.
- The website has no scan button.
