import { describe, expect, it } from 'vitest'
import { referralName, sentLine } from './referrals'

describe('who sent whom', () => {
  it('says how many people a contact has sent, and nothing when there are none', () => {
    expect(sentLine(0)).toBe('')
    expect(sentLine(1)).toBe('Has sent 1 person')
    expect(sentLine(3)).toBe('Has sent 3 people')
  })
  it('still gives someone without a name something to click', () => {
    expect(referralName({ id: 'a', name: 'Sam Smith' })).toBe('Sam Smith')
    expect(referralName({ id: 'a', name: null })).toBe('Someone without a name')
    expect(referralName({ id: 'a', name: '  ' })).toBe('Someone without a name')
  })
})
