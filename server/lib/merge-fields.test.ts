import { renderTemplate as renderInEditor } from '../../src/features/templates/templates-meta'
import { firstNameOrThere, MERGE_FIELDS, renderHtmlTemplate, renderTemplate } from './merge-fields'

const derek = { first_name: 'Derek', last_name: 'Sull', name: 'Jordan Doe' }

test('substitutes first_name', () => {
  expect(renderTemplate('Hi {{first_name}}, welcome!', derek)).toBe('Hi Derek, welcome!')
})

test('substitutes several tokens including full name and last_name', () => {
  expect(renderTemplate('{{name}} ({{last_name}})', derek)).toBe('Jordan Doe (Sull)')
})

test('tolerates whitespace and case inside the braces', () => {
  expect(renderTemplate('Hi {{ First_Name }}', derek)).toBe('Hi Derek')
})

test('blanks a missing field and tidies the surrounding spacing', () => {
  // no first_name on the contact -> token resolves to '' and the stray double
  // space it leaves is collapsed, so we never send "Hi  ,".
  expect(renderTemplate('Hi {{first_name}}, there', { first_name: null, last_name: null, name: null })).toBe(
    'Hi, there',
  )
})

test('null contact blanks every token', () => {
  expect(renderTemplate('Hi {{first_name}}!', null)).toBe('Hi!')
})

test('leaves unknown tokens untouched', () => {
  expect(renderTemplate('Code {{promo_code}}', derek)).toBe('Code {{promo_code}}')
})

test('every advertised MERGE_FIELDS token actually resolves (no dead menu items)', () => {
  // Guards against the insert menu offering a token the renderer would leave
  // verbatim: each advertised token must render to a real value for a fully
  // populated contact and must not survive unchanged in the output.
  for (const field of MERGE_FIELDS) {
    const out = renderTemplate(`x ${field.token} y`, derek)
    expect(out).not.toContain(field.token)
  }
})

test('MERGE_FIELDS advertises the three primary contact tokens', () => {
  expect(MERGE_FIELDS.map((f) => f.token)).toEqual(['{{first_name}}', '{{last_name}}', '{{name}}'])
})

test('resolves a custom_values token from the supplied location map', () => {
  expect(
    renderTemplate('Call {{custom_values.business_name}} today', null, {
      business_name: 'Acme Roofing',
    }),
  ).toBe('Call Acme Roofing today')
})

test('leaves an unknown custom_values token verbatim (never invented)', () => {
  expect(renderTemplate('Visit {{custom_values.booking_link}}', null, {})).toBe(
    'Visit {{custom_values.booking_link}}',
  )
})

test('blanks a known-but-empty custom value and tidies the surrounding spacing', () => {
  expect(renderTemplate('From {{custom_values.tagline}} , welcome', null, { tagline: '' })).toBe(
    'From, welcome',
  )
})

test('resolves contact tokens and custom values together in one pass', () => {
  expect(
    renderTemplate('Hi {{first_name}}, this is {{custom_values.business_name}}', derek, {
      business_name: 'Acme',
    }),
  ).toBe('Hi Derek, this is Acme')
})

test('leaves a token in an unknown dotted namespace verbatim', () => {
  expect(renderTemplate('Total {{order.total}}', derek, {})).toBe('Total {{order.total}}')
})

test('a 2-arg call leaves every custom_values token verbatim (back-compat)', () => {
  expect(renderTemplate('Hi {{first_name}} {{custom_values.x}}', derek)).toBe(
    'Hi Derek {{custom_values.x}}',
  )
})

// Nothing in the app saves a first or last name yet, so most contacts have only a full name.
const nameOnly = (name: string | null) => ({ first_name: null, last_name: null, name })

test('with only a full name saved, first_name is its first word and last_name the rest', () => {
  expect(renderTemplate('Hi {{first_name}}!', nameOnly('Nina Proofstep'))).toBe('Hi Nina!')
  expect(renderTemplate('{{last_name}} family', nameOnly('Nina Proofstep'))).toBe('Proofstep family')
  expect(renderTemplate('{{first_name}} / {{last_name}}', nameOnly('Mary Ann Smith'))).toBe('Mary / Ann Smith')
})

test('a one-word full name gives a first name and an empty last name', () => {
  expect(renderTemplate('Hi {{first_name}} {{last_name}}!', nameOnly('Cher'))).toBe('Hi Cher!')
})

test('extra spaces in the full name are ignored', () => {
  expect(renderTemplate('{{first_name}}|{{last_name}}', nameOnly('  Nina   Proofstep  '))).toBe('Nina|Proofstep')
})

test('a saved first or last name wins over the full name', () => {
  expect(renderTemplate('{{first_name}} {{last_name}}', derek)).toBe('Derek Sull')
  expect(
    renderTemplate('{{first_name}} {{last_name}}', { first_name: 'Derek', last_name: null, name: 'Derek Lane' }),
  ).toBe('Derek Lane')
  expect(renderTemplate('{{first_name}}', { first_name: '  ', last_name: null, name: 'Nina Proofstep' })).toBe('Nina')
})

test('with no name at all, first_name and last_name still come out empty', () => {
  expect(renderTemplate('Hi {{first_name}} {{last_name}}, there', nameOnly(null))).toBe('Hi, there')
  expect(renderTemplate('Hi {{first_name}}, there', nameOnly('   '))).toBe('Hi, there')
})

test('the editor preview renders names the same way as the server', () => {
  const contacts = [
    derek,
    nameOnly('Nina Proofstep'),
    nameOnly('Mary Ann Smith'),
    nameOnly('Cher'),
    nameOnly(null),
    { first_name: 'Derek', last_name: null, name: 'Derek Lane' },
    { first_name: '  ', last_name: null, name: 'Nina Proofstep' },
  ]
  const body = 'Hi {{first_name}} {{last_name}} ({{name}}), {{custom_values.x}}'
  for (const c of contacts) expect(renderInEditor(body, c, { x: 'y' })).toBe(renderTemplate(body, c, { x: 'y' }))
})


describe('first_name_or_there: the Onsurv greeting rule', () => {
  // Expected values come from the site's own marketing_first_name, run on the same inputs.
  const cases: Array<[string, string]> = [
    ['john smith', 'John'], ['JOHN', 'John'], ['BOB', 'BOB'], ['bob', 'Bob'], ['McDonald Smith', 'McDonald'],
    ['jean-luc', 'Jean-luc'], ["o'brien", "O'brien"], ['MARY-ANN', 'Mary-ann'], ['', 'there'], ['   ', 'there'],
    ['j0hn', 'there'], ['123', 'there'], ['A.', 'A.'], ['dr. who', 'Dr.'], ['Jos\u00e9', 'Jos\u00e9'],
    ['\u00c9MILE', '\u00c9mile'], ['x'.repeat(41), 'there'], ['MARIA LOPEZ', 'Maria'], ['d', 'D'], ['Ab', 'Ab'],
    ['o\u2019neil', 'O\u2019neil'], ['mcdonald', 'Mcdonald'],
  ]
  for (const [name, want] of cases) {
    it(`"${name.slice(0, 12)}" greets as ${want}`, () => {
      expect(firstNameOrThere({ first_name: null, last_name: null, name })).toBe(want)
      expect(renderTemplate('Hi {{first_name_or_there}},', { first_name: null, last_name: null, name })).toBe(`Hi ${want},`)
      expect(renderHtmlTemplate('<p>Hi {{first_name_or_there}},</p>', { first_name: null, last_name: null, name })).toBe(`<p>Hi ${want.replace(/'/g, '&#39;')},</p>`)
    })
  }
  it('says "there" with no contact at all', () => {
    expect(renderTemplate('Hi {{first_name_or_there}},', null)).toBe('Hi there,')
  })
  it('leaves {{first_name}} exactly as before', () => {
    expect(renderTemplate('Hi {{first_name}},', { first_name: null, last_name: null, name: 'bob ross' })).toBe('Hi bob,')
  })
})
