import { placeNow } from './where'

const here = { coords: { latitude: 33.75, longitude: -84.39 } }

describe('placeNow', () => {
  it('gives the place when the person allows it', async () => {
    expect(await placeNow(async () => ({ granted: true }), async () => here)).toEqual({ lat: 33.75, lng: -84.39 })
  })
  it('never reads the place when the person says no', async () => {
    let read = false
    const place = await placeNow(async () => ({ granted: false }), async () => { read = true; return here })
    expect(place).toEqual({})
    expect(read).toBe(false)
  })
  it('still lets them check in when location is turned off', async () => {
    expect(await placeNow(async () => ({ granted: true }), async () => { throw new Error('off') })).toEqual({})
  })
  it('stops waiting when the phone cannot find itself', async () => {
    expect(await placeNow(async () => ({ granted: true }), () => new Promise(() => {}), 20)).toEqual({})
  })
})
