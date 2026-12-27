/** The parts of a contact in the phone's own address book that OpenLevel keeps. */
export interface PhoneContact {
  givenName?: string | null
  familyName?: string | null
  company?: string | null
  phones?: { number?: string | null }[]
  emails?: { address?: string | null }[]
}

const first = (values: (string | null | undefined)[]) => values.map((v) => v?.trim()).find(Boolean) ?? ''

export function draftFromPhone(from: PhoneContact) {
  const name = [from.givenName, from.familyName].map((part) => part?.trim()).filter(Boolean).join(' ')
  return {
    name: name || from.company?.trim() || '',
    phone: first((from.phones ?? []).map((p) => p.number)),
    email: first((from.emails ?? []).map((e) => e.address)),
  }
}
