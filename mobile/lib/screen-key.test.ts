import { describe, expect, it } from 'vitest'
import { screenKey } from './screen-key'

describe('screenKey', () => {
  it('starts a screen fresh for another customer, so nothing typed or shown for the first one stays', () => {
    expect(screenKey('shop', { id: 'sam' })).not.toBe(screenKey('shop', { id: 'taylor' }))
  })
  it('starts a screen fresh for another business', () => {
    expect(screenKey('shop', { id: 'sam' })).not.toBe(screenKey('other', { id: 'sam' }))
    expect(screenKey('shop', undefined)).not.toBe(screenKey(undefined, undefined))
  })
  it('keeps the screen when only what to do on it changes', () => {
    expect(screenKey('shop', { id: 'sam', then: 'call' })).toBe(screenKey('shop', { id: 'sam' }))
  })
})
