import { describe, expect, it } from 'vitest'
import { commissionCents } from '../../server/lib/affiliate-math'
import { programRateLabel } from '../../src/features/affiliates/affiliates-meta'
import { proposalTotalCents, readLineItems, STATUS_META } from '../../src/features/proposals/proposals-meta'
import { commission, lineDrafts, linesToSave, proposalStatus, rate, rateLabel, sendBlock, total } from './selling'

describe('proposals', () => {
  const content = { line_items: [{ description: 'Setup', quantity: 1, unit_amount: 150000 }, { description: 'Month', quantity: 3, unit_amount: 12550 }, { quantity: 'x' }] }

  it('adds up to the same total as the website', () => {
    expect(total(content)).toBe(proposalTotalCents(readLineItems(content as never)))
    expect(total(content)).toBe(187650)
    expect(total({})).toBe(0)
  })
  it('opens and saves the lines without changing a cent', () => {
    expect(linesToSave(lineDrafts(content))).toEqual(readLineItems(content as never))
  })
  it('reads a price typed with a dollar sign and commas', () => {
    expect(linesToSave([{ description: ' Roof ', quantity: '2', price: '$1,250.50' }])).toEqual([{ description: 'Roof', quantity: 2, unit_amount: 125050 }])
  })
  it('will not save a price or a quantity it cannot read, rather than guess', () => {
    expect(linesToSave([{ description: 'Roof', quantity: '1', price: '12.345' }])).toBeNull()
    expect(linesToSave([{ description: 'Roof', quantity: '', price: '5' }])).toBeNull()
    expect(linesToSave([{ description: 'Roof', quantity: '-1', price: '5' }])).toBeNull()
  })
  it('names each status the way the website does', () => {
    for (const [id, meta] of Object.entries(STATUS_META)) expect(proposalStatus(id)).toBe(meta.label)
    expect(proposalStatus('odd')).toBe('odd')
  })
  it('says what is in the way of sending, and nothing when it is ready', () => {
    expect(sendBlock(true, 2)).toBe('Save your changes first.')
    expect(sendBlock(false, 0)).toBe('Add a line first.')
    expect(sendBlock(false, 1)).toBeNull()
  })
})

describe('affiliates', () => {
  it('shows the commission the server will lock in', () => {
    for (const program of [{ commission_type: 'percent', commission_value: '12.5' }, { commission_type: 'flat', commission_value: 5000 }, { commission_type: 'percent', commission_value: 0 }, { commission_type: 'odd', commission_value: 9 }])
      for (const sale of [0, 199, 125050]) expect(commission(program, sale)).toBe(commissionCents(program as never, sale))
  })
  it('words the rate like the website', () => {
    for (const program of [{ commission_type: 'percent', commission_value: '10' }, { commission_type: 'flat', commission_value: 5000 }])
      expect(rateLabel(program)).toBe(programRateLabel(program as never))
  })
  it('sends a percentage as typed and a flat amount in cents', () => {
    expect(rate('percent', '12.5')).toBe(12.5)
    expect(rate('percent', '10%')).toBe(10)
    expect(rate('flat', '$1,050')).toBe(105000)
    expect(rate('percent', 'ten')).toBeNull()
    expect(rate('flat', '')).toBeNull()
  })
})
