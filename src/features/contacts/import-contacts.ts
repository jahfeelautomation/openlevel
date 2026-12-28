import type { ContactImportCheck, ContactImportResult, ContactImportSkip } from '../../lib/api'
import {
  type ColumnUse,
  chunks,
  decodeText,
  IMPORT_CHUNK,
  IMPORT_MAX,
  type ImportRow,
  parseCsv,
  readTable,
  type Table,
} from '../../lib/csv'

/** The people in a chosen file, or what is wrong with it. */
export function openList(bytes: ArrayBuffer): { table: Table } | { problem: string } {
  const text = decodeText(bytes)
  if (text.startsWith('PK\u0003\u0004')) {
    return { problem: 'This is an Excel workbook. In Excel choose File, Save As, CSV, then pick that file here.' }
  }
  const table = readTable(parseCsv(text))
  if (!table.rows.length) return { problem: 'There is nobody in this file.' }
  if (table.rows.length > IMPORT_MAX) {
    const [has, most] = [table.rows.length, IMPORT_MAX].map((n) => n.toLocaleString('en-US'))
    return { problem: `This file has ${has} people. Split it into files of ${most} or fewer.` }
  }
  return { table }
}

/** A phone or an email is how a person is matched, so one of them is needed. */
export const usable = (uses: ColumnUse[]) => uses.includes('phone') || uses.includes('email')

const some = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** What pressing Import will do, one plain line each. */
export function checkLines(check: ContactImportCheck): string[] {
  const phones = check.leftOut.filter((l) => l.what === 'phone').length
  const emails = check.leftOut.length - phones
  const lines: [number, string, string][] = [
    [check.created, 'new contact', 'new contacts'],
    [
      check.matched,
      'already in your contacts, so blanks are filled in and nothing is overwritten',
      'already in your contacts, so blanks are filled in and nothing is overwritten',
    ],
    [check.repeated, 'repeated in this file, saved once', 'repeated in this file, saved once'],
    [check.skipped.length, 'can’t be used', 'can’t be used'],
    [
      phones,
      'phone number doesn’t look right, so that person is saved with their email',
      'phone numbers don’t look right, so those people are saved with their email',
    ],
    [
      emails,
      'email doesn’t look right, so that person is saved with their phone',
      'emails don’t look right, so those people are saved with their phone',
    ],
  ]
  return lines.filter(([n]) => n > 0).map(([n, one, many]) => some(n, one, many))
}

const WHY: Record<ContactImportSkip['reason'], string> = {
  no_phone_or_email: 'No phone or email',
  bad_phone: 'Phone number doesn’t look right',
  bad_email: 'Email doesn’t look right',
}

export function skippedPeople(rows: ImportRow[], skipped: ContactImportSkip[]) {
  return skipped.map(({ row, reason }) => {
    const person = rows[row]
    return { who: person?.name || person?.phone || person?.email || `Row ${row + 1}`, why: WHY[reason] }
  })
}

export interface ImportProgress extends ContactImportResult {
  /** How many rows the server has answered for. */
  sent: number
}

/**
 * Sends the list part by part. If a part fails this throws, and the last
 * progress reported says where to carry on. Sending a part twice is safe: the
 * server matches the people it already saved.
 */
export async function importAll(
  rows: ImportRow[],
  send: (part: ImportRow[]) => Promise<ContactImportResult>,
  onProgress: (soFar: ImportProgress) => void,
  from: ImportProgress = { sent: 0, created: 0, matched: 0, skipped: [] },
): Promise<ImportProgress> {
  let soFar = from
  for (const part of chunks(rows.slice(from.sent), IMPORT_CHUNK)) {
    const { created, matched, skipped } = await send(part)
    soFar = {
      sent: soFar.sent + part.length,
      created: soFar.created + created,
      matched: soFar.matched + matched,
      skipped: [...soFar.skipped, ...skipped.map((s) => ({ ...s, row: s.row + soFar.sent }))],
    }
    onProgress(soFar)
  }
  return soFar
}

export const defaultTag = (today: Date) =>
  `Import ${today.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
