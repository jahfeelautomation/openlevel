import { describe, expect, it } from 'vitest'
import { blogTotals as webTotals } from '../../src/features/blog/blog-meta'
import { FIELD_TYPE_OPTIONS, fieldFromLabel as webField } from '../../src/features/surveys/surveys-meta'
import { addQuestion, answers, asLabel, blogLine, FIELD_TYPES, move, questions, relabel, retype, slugify } from './capture'

describe('questions on forms and surveys', () => {
  it('names a question the way the website does, so email and phone reach the contact', () => {
    for (const label of ['Email', 'Best phone number', 'Full name', '  ', 'Año?'])
      expect(relabel({ name: 'x', label: '' }, label)).toMatchObject({ label, ...webField(label) })
  })
  it('keeps a dropdown or long answer when its label changes', () => {
    expect(relabel({ name: 'x', label: 'A', type: 'select', options: ['1'] }, 'Email')).toEqual({ name: 'email', label: 'Email', type: 'select', options: ['1'] })
    expect(relabel({ name: 'x', label: 'A', type: 'textarea' }, 'Phone').type).toBe('textarea')
  })
  it('offers the website question types and starts a dropdown with two choices', () => {
    expect(FIELD_TYPES.map(({ id, label }) => ({ value: id, label }))).toEqual(FIELD_TYPE_OPTIONS)
    expect(retype({ name: 'a', label: 'A' }, 'select').options).toEqual(['Option 1', 'Option 2'])
    expect(retype({ name: 'a', label: 'A', options: ['Yes'] }, 'select').options).toEqual(['Yes'])
  })
  it('never gives two questions the same name, or one answer would hide the other', () => {
    const one = addQuestion([])
    const names = addQuestion(addQuestion(one)).map((q) => q.name)
    expect(new Set(names).size).toBe(3)
  })
  it('moves a step without losing any, and ignores a move off the end', () => {
    expect(move(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(move(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
    expect(move(['a', 'b'], 1, 1)).toEqual(['a', 'b'])
  })
  it('finds every question on a form or across survey steps', () => {
    const q = (name: string) => ({ name, label: name })
    expect(questions({ fields: [q('a')] }).map((f) => f.name)).toEqual(['a'])
    expect(questions({ steps: [{ fields: [q('a')] }, { fields: [q('b')] }] }).map((f) => f.name)).toEqual(['a', 'b'])
    expect(questions({})).toEqual([])
  })
  it('shows every answer in question order, then anything asked before', () => {
    expect(answers([{ name: 'email', label: 'Your email' }, { name: 'phone', label: 'Phone' }], { old_note: 'Hi', email: 'a@b.co', phone: '', n: 3, x: null })).toEqual([
      { label: 'Your email', value: 'a@b.co' }, { label: 'Old note', value: 'Hi' }, { label: 'N', value: '3' },
    ])
  })
  it('makes a web address part', () => expect(slugify(' Get your CASH offer! ')).toBe('get-your-cash-offer'))
})

it('counts posts the way the website does', () => {
  const posts = [{ status: 'published', readingMinutes: 3 }, { status: 'draft', readingMinutes: 9 }, { status: 'published', readingMinutes: 1 }]
  const t = webTotals(posts as never)
  expect(blogLine(posts)).toBe(`${t.published} published, ${t.drafts} draft, ${t.readMinutes} minutes of reading`)
  expect(blogLine([])).toBe('0 published, 0 drafts, 0 minutes of reading')
})

describe('a reply, read on the phone', () => {
  it('writes phone numbers the way people do, and leaves other numbers alone', () => {
    const asked = [{ name: 'phone', label: 'Phone' }, { name: 'price', label: 'Price' }]
    expect(answers(asked, { phone: '+16785550188', price: 4045550173 }).map((a) => a.value)).toEqual(['(678) 555-0188', '4045550173'])
  })
  it('does not put a colon after a question mark', () => {
    expect(asLabel('How soon?')).toBe('How soon? ')
    expect(asLabel('Phone')).toBe('Phone: ')
  })
})
