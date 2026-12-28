export type Referral = { id: string; name: string | null }

/** What to call someone in a referral (workflows/contact-referral/CONTEXT.md). */
export const referralName = (person: Referral) => person.name?.trim() || 'Someone without a name'

/** How many people a contact has sent; nothing to say when there are none. */
export const sentLine = (count: number) => (count ? `Has sent ${count} ${count === 1 ? 'person' : 'people'}` : '')
