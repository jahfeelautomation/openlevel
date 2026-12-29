import { describe, expect, it } from 'vitest'
import * as web from '../../src/features/sites/sites-meta'
import { slugify, typedSlug } from './capture'
import { freePath, pageBlock, PAGE_TYPES, pageShows } from './sites'

const page = { name: 'Offer', path: 'offer', type: 'opt_in', content: { fields: [{ name: 'email', label: 'Email' }] } }

describe('Sites & Funnels on the phone', () => {
  it('has the same kinds of page as the website', () => {
    expect(PAGE_TYPES).toEqual(web.STEP_TYPE_OPTIONS.map((t) => ({ id: t.value, label: t.label })))
  })
  it('asks only for what that kind of page shows', () => {
    expect(pageShows('opt_in')).toEqual({ subhead: true, body: false, cta: true, questions: true })
    expect(pageShows('sales')).toEqual({ subhead: true, body: true, cta: true, questions: false })
    expect(pageShows('thank_you')).toEqual({ subhead: false, body: true, cta: false, questions: false })
  })
  it('will not save a page nobody could open or a form that would lose an answer', () => {
    expect(pageBlock(page, ['thank-you'])).toBeNull()
    expect(pageBlock({ ...page, name: ' ' }, [])).toBe('Give the page a name.')
    expect(pageBlock({ ...page, path: '-' }, [])).toBe('Give the page a web address.')
    expect(pageBlock(page, ['offer'])).toBe('Another page here already uses that web address.')
    const fields = [{ name: 'email', label: 'Email' }, { name: 'email', label: 'E-mail' }]
    expect(pageBlock({ ...page, content: { fields: [{ name: 'email', label: 'Email' }, { name: 'email', label: 'Email' }] } }, [])).toBe('Two questions are both called "Email". Rename one, or an answer is lost.')
    expect(pageBlock({ ...page, content: { fields } }, [])).toContain('Rename one')
    expect(pageBlock({ ...page, content: { fields: [{ name: 'field', label: ' ' }] } }, [])).toBe('Every question needs some words.')
    expect(pageBlock({ ...page, type: 'sales', content: { fields } }, [])).toBeNull()
  })
  it('gives a new page an address no other page has', () => {
    expect(freePath(['opt-in', 'thank-you'])).toBe('page-3')
    expect(freePath(['opt-in', 'page-3'])).toBe('page-4')
  })
})

describe('typing a web address', () => {
  it('lets a dash be typed on the way to the next word', () => {
    expect(typedSlug('cash-')).toBe('cash-')
    expect(typedSlug('Cash offer!')).toBe('cash-offer-')
    expect(slugify(typedSlug('cash '))).toBe('cash')
  })
})
