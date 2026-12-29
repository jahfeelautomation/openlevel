import { expect, test } from 'vitest'
import { theirWords } from './said-fields'

test.each([
  ['a voicemail', 'The gate code is 1177.', 'The gate code is 1177.'],
  ['a call written down on both sides', 'Customer: It is metal.\nBusiness: Is it 9000 feet?\nCustomer: No, 2400.', 'It is metal.\nNo, 2400.'],
  ['a call our AI placed', 'AI: Is the roof shingle?\nUser: No, metal.\nIt is old: twenty years.\nAI: Thanks.', 'No, metal.\nIt is old: twenty years.'],
  ['a call where only our side spoke', 'Business: Anyone there?\nBusiness: Bye.', ''],
  ['a call where only our AI spoke', 'AI: Is the roof metal?\nPlease call back.', ''],
])('the customer’s own words, from %s', (_, words, theirs) => {
  expect(theirWords(words)).toBe(theirs)
})
