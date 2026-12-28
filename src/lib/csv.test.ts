import { describe, expect, it } from 'vitest'
import { buildRows, chunks, decodeText, guessColumns, parseCsv, readTable } from './csv'

describe('parseCsv', () => {
  it('reads quoted cells holding commas, quotes and line breaks', () => {
    expect(parseCsv('Name,Note\r\n"Rivers, Pat","Said ""hi""\nthen left"\r\n')).toEqual([
      ['Name', 'Note'],
      ['Rivers, Pat', 'Said "hi"\nthen left'],
    ])
  })

  it('skips blank lines and the hidden mark Excel puts first', () => {
    expect(parseCsv('\uFEFFName,Phone\n\n,\nPat,1\n')).toEqual([['Name', 'Phone'], ['Pat', '1']])
  })

  it('reads files split by semicolons or tabs', () => {
    expect(parseCsv('Name;Phone\nPat;1')).toEqual([['Name', 'Phone'], ['Pat', '1']])
    expect(parseCsv('Name\tPhone\nRivers, Pat\t1')).toEqual([['Name', 'Phone'], ['Rivers, Pat', '1']])
  })

  it('keeps an inch mark in the middle of a cell', () => {
    expect(parseCsv('Name,Size\nPat,6" pipe\nLee,2')).toEqual([['Name', 'Size'], ['Pat', '6" pipe'], ['Lee', '2']])
  })

  it('keeps a first column that has no name', () => {
    expect(parseCsv('\n\tPhone\nPat\t1')).toEqual([['', 'Phone'], ['Pat', '1']])
  })

  it('is empty for an empty file', () => {
    expect(parseCsv(' \n')).toEqual([])
  })
})

describe('decodeText', () => {
  it('reads accents from a plain Excel save as well as a modern one', () => {
    expect(decodeText(new TextEncoder().encode('José').buffer as ArrayBuffer)).toBe('José')
    expect(decodeText(new Uint8Array([0x4a, 0x6f, 0x73, 0xe9]).buffer)).toBe('José')
  })

  it('reads the two-byte text Excel calls Unicode', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x50, 0, 0x61, 0]).buffer)).toBe('Pa')
  })
})

describe('readTable', () => {
  it('uses the first line as the column names', () => {
    expect(readTable([['Name', ''], ['Pat', '1']])).toEqual({ headers: ['Name', 'Column 2'], rows: [['Pat', '1']] })
  })

  it('does not lose the first person when there are no column names', () => {
    const rows = [['Pat', '971-555-0100'], ['Lee', '971-555-0101']]
    expect(readTable(rows)).toEqual({ headers: ['Column 1', 'Column 2'], rows })
  })

  it('names columns that only appear further down', () => {
    expect(readTable([['Name'], ['Pat', 'extra']]).headers).toEqual(['Name', 'Column 2'])
  })
})

describe('guessColumns', () => {
  const guess = (headers: string[], fields: { key: string; label: string }[] = [], rows: string[][] = []) =>
    guessColumns({ headers, rows }, fields)

  it('knows the usual names other CRMs and phones use', () => {
    expect(guess(['Contact Id', 'First Name', 'Last Name', 'Phone', 'Email', 'Tags', 'DND'])).toEqual([
      '', 'first', 'last', 'phone', 'email', 'tags', 'dnc',
    ])
    expect(guess(['Full name', 'Mobile Number', 'E-mail 1 - Value'])).toEqual(['name', 'phone', 'email'])
  })

  it('uses each one once, so a second phone column is left alone', () => {
    expect(guess(['Phone', 'Work phone'])).toEqual(['phone', ''])
  })

  it('does not take a company name for the person', () => {
    expect(guess(['Company Name', 'Name'])).toEqual(['', 'name'])
  })

  it('matches your own custom fields by name', () => {
    expect(guess(['Lot Size', 'name'], [{ key: 'lot_size', label: 'Lot size' }])).toEqual(['field:lot_size', 'name'])
  })

  it('looks at the cells when the names say nothing', () => {
    expect(guess(['Column 1', 'Column 2', 'Column 3'], [], [['Pat', '(971) 555-0100', 'pat@example.com']])).toEqual([
      '', 'phone', 'email',
    ])
  })
})

describe('buildRows', () => {
  it('joins first and last name and splits tags', () => {
    expect(buildRows([['Pat', 'Rivers', '971-555-0100', 'VIP; Roof, vip']], ['first', 'last', 'phone', 'tags'])).toEqual([
      { name: 'Pat Rivers', phone: '971-555-0100', tags: ['VIP', 'Roof'] },
    ])
  })

  it('leaves out empty cells and ignored columns', () => {
    expect(buildRows([['Pat', ' ', 'x']], ['name', 'email', ''])).toEqual([{ name: 'Pat' }])
  })

  it('keeps a row for every line, so line numbers still match the file', () => {
    expect(buildRows([['x'], ['y']], [''])).toEqual([{}, {}])
  })

  it('takes the first filled one when two columns are both the phone', () => {
    expect(buildRows([['', '2'], ['1', '2']], ['phone', 'phone'])).toEqual([{ phone: '2' }, { phone: '1' }])
  })

  it('puts custom fields under their key', () => {
    expect(buildRows([['40']], ['field:lot_size'])).toEqual([{ fields: { lot_size: '40' } }])
  })

  it('treats anything but a clear no as do not contact', () => {
    const dnc = (value: string) => buildRows([[value]], ['dnc'])[0]?.doNotContact ?? false
    expect(['Yes', 'TRUE', '1', 'x', '2026-01-04', 'unsubscribed'].map(dnc)).toEqual(Array(6).fill(true))
    expect(['', 'No', 'false', '0', 'n/a', 'none'].map(dnc)).toEqual(Array(6).fill(false))
  })

  it('cuts cells down to what can be saved', () => {
    const [row] = buildRows([['n'.repeat(900), 't'.repeat(200), 'f'.repeat(9000)]], ['name', 'tags', 'field:a'])
    expect([row!.name!.length, row!.tags![0]!.length, row!.fields!.a!.length]).toEqual([500, 100, 5000])
  })
})

describe('chunks', () => {
  it('splits a list without losing the end', () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunks([], 2)).toEqual([])
  })
})
