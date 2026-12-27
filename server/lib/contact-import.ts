import { normalizeEmail, normalizePhone } from './contact-match'

/** One row of an imported file. Contract: workflows/contact-import/CONTEXT.md */
export interface ImportRow {
  name?: string
  phone?: string
  email?: string
}

export type SkipReason = 'no_phone_or_email' | 'bad_phone' | 'bad_email'

export type CleanedRow =
  | { ok: true; row: ImportRow; leftOut: ('phone' | 'email')[] }
  | { ok: false; reason: SkipReason }

/** The first phone number in a cell, ready to save, or null when it can't be read for certain. */
function readPhone(cell: string): string | null {
  // A spreadsheet that shows 9.71555E+09 has already lost the last digits.
  if (/\d[.,]?\d*e[+-]?\d+/i.test(cell)) return null
  const first = cell
    .split(/[,;/|\n]|\bor\b/i)
    .find((part) => /\d/.test(part))
    ?.replace(/(?:\bext(?:ension)?\b\.?|x|#)\s*\d+\s*$/i, '')
    .replace(/\.0+\s*$/, '')
  const phone = normalizePhone(first ?? '')
  const international = first?.trim().startsWith('+')
  const enough = international ? /^\+[1-9]\d{7,14}$/ : /^\+[1-9]\d{9,14}$/
  // Ten digits get a 1 in front, and a US number never has 0 or 1 right after it.
  return enough.test(phone) && !/^\+1[01]/.test(phone) ? phone : null
}

const readEmail = (cell: string): string | null =>
  cell.match(/[^\s@<>,;:]+@[^\s@<>,;]+\.[^\s@<>,;]+/)?.[0].toLowerCase() ?? null

/** What a row will be saved as, and what was left out of it. A row with nothing to reach the person by is not used,
 *  so importing the same file again never makes anyone twice. */
export function cleanRow(raw: ImportRow): CleanedRow {
  const cells = { phone: raw.phone?.trim(), email: raw.email?.trim() }
  const name = raw.name?.trim().replace(/\s+/g, ' ')
  const phone = cells.phone ? readPhone(cells.phone) : null
  const email = cells.email ? readEmail(cells.email) : null
  if (!phone && !email) {
    return { ok: false, reason: cells.phone ? 'bad_phone' : cells.email ? 'bad_email' : 'no_phone_or_email' }
  }
  const leftOut: ('phone' | 'email')[] = []
  if (cells.phone && !phone) leftOut.push('phone')
  if (cells.email && !email) leftOut.push('email')
  return {
    ok: true,
    row: { ...(name && { name }), ...(phone && { phone }), ...(email && { email: normalizeEmail(email) }) },
    leftOut,
  }
}
