// Reading a contact list out of a CSV file, before anything is sent. Which rows
// can be used, and who is already a contact, is the server's call
// (server/routes/contact-import.ts); this only turns a file into rows.

/** The most people in one file, and in one request. The server has the same limits. */
export const IMPORT_MAX = 10_000
export const IMPORT_CHUNK = 500

/** What a column is used for. '' leaves the column out. */
export type ColumnUse = '' | 'name' | 'first' | 'last' | 'phone' | 'email' | 'tags' | 'dnc' | `field:${string}`

export interface Table {
  headers: string[]
  rows: string[][]
}

export interface ImportRow {
  name?: string
  phone?: string
  email?: string
  tags?: string[]
  fields?: Record<string, string>
  doNotContact?: boolean
}

/** File bytes to text. Excel saves in three different ways depending on the menu item. */
export function decodeText(bytes: ArrayBuffer): string {
  const start = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength))
  if (start[0] === 0xff && start[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (start[0] === 0xfe && start[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** Comma, semicolon or tab: whichever the first line uses most. */
function separatorOf(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (const c of text) {
    if (c === '"') quoted = !quoted
    else if (quoted) continue
    else if (c === '\n' || c === '\r') break
    else if (c in counts) counts[c]!++
  }
  return Object.entries(counts).reduce((best, next) => (next[1] > best[1] ? next : best))[0]
}

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '').replace(/^[\r\n]+/, '')
  const separator = separatorOf(text)
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  const endRow = () => {
    row.push(cell.trim())
    cell = ''
    if (row.some(Boolean)) rows.push(row)
    row = []
  }

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[i++]
      else quoted = false
    } else if (c === '"' && !cell.trim()) {
      cell = ''
      quoted = true
    } else if (c === separator) {
      row.push(cell.trim())
      cell = ''
    } else if (c === '\n' || c === '\r') {
      endRow()
    } else {
      cell += c
    }
  }
  endRow()
  return rows
}

const looksLikeEmail = (cell: string) => /^\S+@\S+\.\S+$/.test(cell)
const looksLikePhone = (cell: string) =>
  /^[+(]?[\d\s().-]+$/.test(cell) && [10, 11].includes(cell.replace(/\D/g, '').length)

export function readTable(all: string[][]): Table {
  const width = all.reduce((most, row) => Math.max(most, row.length), 0)
  const first = all[0] ?? []
  const named = !first.some((cell) => looksLikeEmail(cell) || looksLikePhone(cell))
  return {
    headers: Array.from({ length: width }, (_, i) => (named && first[i]) || `Column ${i + 1}`),
    rows: named ? all.slice(1) : all,
  }
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const NAMES: [ColumnUse, RegExp][] = [
  ['first', /^(first|given)( name)?$|^fname$/],
  ['last', /^(last|family)( name)?$|^surname$|^lname$/],
  ['name', /^((full|contact|customer|client|lead|owner) )?name$|^(contact|customer|client)$/],
  ['dnc', /^(dnc|dnd|do not (call|contact|disturb|text|email)|opt(ed)? out|unsubscribed?)$/],
  ['email', /^(primary |contact |work |home )?e ?mail( address)?( 1)?( value)?$/],
  ['phone', /^(primary |contact |work |home )?(phone|mobile|cell|telephone|cell phone|mobile phone)( number)?( 1)?( value)?$/],
  ['tags', /^(tags?|labels?)$/],
]

export function guessColumns(table: Table, fields: { key: string; label: string }[]): ColumnUse[] {
  const taken = new Set<ColumnUse>()
  const take = (use: ColumnUse | undefined): ColumnUse => {
    if (!use || taken.has(use)) return ''
    taken.add(use)
    return use
  }
  const uses = table.headers.map((header) => {
    const name = plain(header)
    const field = fields.find((f) => plain(f.label) === name || plain(f.key) === name)
    return take(NAMES.find(([, pattern]) => pattern.test(name))?.[0] ?? (field && `field:${field.key}`))
  })

  // Nothing in the names said phone or email: go by what is in the cells.
  const sample = table.rows.slice(0, 50)
  const byCells = (use: ColumnUse, looksRight: (cell: string) => boolean) => {
    if (taken.has(use)) return
    const at = uses.findIndex((current, i) => {
      const cells = sample.map((row) => row[i]).filter(Boolean) as string[]
      return !current && cells.length > 0 && cells.filter(looksRight).length > cells.length / 2
    })
    if (at >= 0) uses[at] = take(use)
  }
  byCells('phone', looksLikePhone)
  byCells('email', looksLikeEmail)
  return uses
}

const CLEAR_NO = new Set(['', 'no', 'n', 'false', '0', 'off', 'none', 'null', 'n a'])

function splitTags(cell: string): string[] {
  const seen = new Set<string>()
  return cell
    .split(/[,;|]/)
    .map((tag) => tag.trim().slice(0, 100))
    .filter((tag) => tag && !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()))
    .slice(0, 50)
}

export function buildRows(rows: string[][], uses: ColumnUse[]): ImportRow[] {
  return rows.map((cells) => {
    const first = (use: ColumnUse) => cells.find((cell, i) => uses[i] === use && cell?.trim())?.trim() ?? ''
    const row: ImportRow = {}
    const name = first('name') || `${first('first')} ${first('last')}`.trim()
    if (name) row.name = name.slice(0, 500)
    const phone = first('phone')
    if (phone) row.phone = phone.slice(0, 500)
    const email = first('email')
    if (email) row.email = email.slice(0, 500)
    const tags = splitTags(cells.filter((_, i) => uses[i] === 'tags').join(','))
    if (tags.length) row.tags = tags

    const fields: Record<string, string> = {}
    uses.forEach((use, i) => {
      const cell = cells[i]?.trim()
      if (use.startsWith('field:') && cell) fields[use.slice(6)] ??= cell.slice(0, 5_000)
    })
    if (Object.keys(fields).length) row.fields = fields

    // Someone who may have asked not to be contacted stays uncontacted unless
    // every such column clearly says no.
    if (cells.some((cell, i) => uses[i] === 'dnc' && !CLEAR_NO.has(plain(cell)))) row.doNotContact = true
    return row
  })
}

export function chunks<T>(list: T[], size: number): T[][] {
  const parts: T[][] = []
  for (let i = 0; i < list.length; i += size) parts.push(list.slice(i, i + size))
  return parts
}
