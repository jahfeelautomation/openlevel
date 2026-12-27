/**
 * Contact identity helpers. A contact is deduped within a location by a
 * normalized phone (preferred) or email. The key is always location-scoped so
 * the same phone in two locations stays two distinct contacts.
 */

export function normalizePhone(raw: string): string {
  const kept = raw.replace(/[^\d+]/g, '')
  const digits = kept.replace(/\+/g, '')
  if (kept.startsWith('+')) return '+' + digits
  if (digits.length === 10) return '+1' + digits
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits
  return '+' + digits
}

// What Twilio sends for a caller who hid their number: ANONYMOUS, RESTRICTED, UNKNOWN, BLOCKED and UNAVAILABLE spelled
// on a phone keypad.
const HIDDEN_CALLERS = new Set(['266696687', '7378742833', '8656696', '2562533', '86282452253'])

/** The number someone called from, or null when they hid it, so a hidden call never becomes a blank contact. */
export function callerPhone(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '')
  return raw && digits && !HIDDEN_CALLERS.has(digits) ? normalizePhone(raw) : null
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export function matchKey(
  locationId: string,
  c: { phone?: string; email?: string },
): string | null {
  // A phone only dedupes if it carries at least one digit. Otherwise normalizePhone
  // collapses junk like " ", "()", or "abc" to a bare "+", and every such contact
  // would share the key `<loc>|phone|+` — merging unrelated people into one record.
  // A digit-free phone falls through to email, then to an anonymous (keyless) insert.
  if (c.phone) {
    const phone = normalizePhone(c.phone)
    if (/\d/.test(phone)) return `${locationId}|phone|${phone}`
  }
  if (c.email) {
    const email = normalizeEmail(c.email)
    if (email) return `${locationId}|email|${email}`
  }
  return null
}
