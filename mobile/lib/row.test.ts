import { describe, expect, it } from 'vitest'
import { slideTo } from './row'

describe('where a sideways row slides to show the chosen pill', () => {
  it('puts a pill that is off the right edge in the middle', () => {
    expect(slideTo({ x: 1000, width: 100 }, { from: 0, width: 400 })).toBe(850)
  })
  it('puts a pill that is off the left edge in the middle', () => {
    expect(slideTo({ x: 300, width: 100 }, { from: 900, width: 400 })).toBe(150)
  })
  it('slides when only part of the pill shows', () => {
    expect(slideTo({ x: 350, width: 100 }, { from: 0, width: 400 })).toBe(200)
  })
  it('stays put when the whole pill already shows', () => {
    expect(slideTo({ x: 100, width: 100 }, { from: 0, width: 400 })).toBeNull()
  })
  it('never slides past the start', () => {
    expect(slideTo({ x: 20, width: 100 }, { from: 200, width: 400 })).toBe(0)
  })
  it('waits until the row and the pill have been measured', () => {
    expect(slideTo(undefined, { from: 0, width: 400 })).toBeNull()
    expect(slideTo({ x: 1000, width: 100 }, { from: 0, width: 0 })).toBeNull()
  })
})
