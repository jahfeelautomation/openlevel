import { describe, expect, it } from 'vitest'
import { STATE_ZONES } from '../../server/lib/sending/automation-send'
import * as web from '../../src/lib/states'
import { stateLine, STATES } from './states'

describe('the state that sets a contact\'s legal texting hours', () => {
  it('can be any state the texting hours rule knows, and no other', () => {
    expect(STATES.map((s) => s.id).sort()).toEqual(Object.keys(STATE_ZONES).sort())
  })
  it('is the same list on the website', () => {
    expect(STATES).toEqual(web.STATES)
  })
  it('reads by name, and says what a missing one means', () => {
    expect(stateLine('GA')).toBe('Lives in Georgia')
    expect(stateLine(' nc ')).toBe('Lives in North Carolina')
    expect(stateLine(null)).toBe('No state yet. Automatic and Assistant texts wait for one.')
    expect(stateLine('Ontario')).toBe('No state yet. Automatic and Assistant texts wait for one.')
  })
})
