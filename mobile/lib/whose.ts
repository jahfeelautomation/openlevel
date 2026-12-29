/** Just me or my team, the same as the website: src/features/today/whose.ts. lib/same-as-web.test.ts keeps them the same. */
export interface Teammate { id: string; name: string | null }

/** "me" is what I have and what nobody has. "team" is everything. Contract: workflows/design/CONTEXT.md */
export type Whose = 'me' | 'team'

const isMine = (inCharge: string | null | undefined, me: string | null) => !inCharge || inCharge === me

export function pick<T extends { in_charge?: string | null }>(rows: T[], whose: Whose, me: string | null): T[] {
  return whose === 'team' ? rows : rows.filter((row) => isMine(row.in_charge, me))
}

/** "2 more with your team" when Just me leaves some out, or null. */
export function withTeam(rows: { in_charge?: string | null }[], whose: Whose, me: string | null): string | null {
  const more = rows.length - pick(rows, whose, me).length
  return more ? `${more} more with your team` : null
}

/** The teammate who has it, or null when it is mine or nobody's. */
export function whoHas(inCharge: string | null | undefined, team: Teammate[], me: string | null): string | null {
  return isMine(inCharge, me) ? null : (team.find((person) => person.id === inCharge)?.name ?? 'A teammate')
}

export const WORDS: Record<Whose, { choice: string; today: string; waiting: string }> = {
  me: { choice: 'Just me', today: 'What is yours, and anything nobody has yet.', waiting: 'Waiting on you' },
  team: { choice: 'My team', today: 'Everything your team has on. The next step is still yours.', waiting: 'Waiting on your team' },
}
