import { placeNow } from './where'

const here = { coords: { latitude: 33.75, longitude: -84.39 } }
const justNow = { coords: { latitude: 33.76, longitude: -84.4 } }
const yes = async () => ({ granted: true })
const nothing = async () => null
const off = async () => { throw new Error('off') }
const never = () => new Promise<never>(() => {})

describe('placeNow', () => {
  it('gives the place when the person allows it', async () => {
    expect(await placeNow(yes, async () => here, async () => justNow)).toEqual({ lat: 33.75, lng: -84.39 })
  })
  it('never reads the place when the person says no', async () => {
    let read = false
    const look = async () => { read = true; return here }
    expect(await placeNow(async () => ({ granted: false }), look, look)).toEqual({})
    expect(read).toBe(false)
  })
  it('still lets them check in when location is turned off', async () => {
    expect(await placeNow(yes, off, off)).toEqual({})
  })
  it('stops waiting when the phone cannot find itself', async () => {
    expect(await placeNow(yes, never, nothing, 20)).toEqual({})
  })
  it('uses where the phone was a moment ago when a new reading is too slow', async () => {
    expect(await placeNow(yes, never, async () => justNow, 20)).toEqual({ lat: 33.76, lng: -84.4 })
  })
  it('uses where the phone was a moment ago when a new reading fails', async () => {
    expect(await placeNow(yes, off, async () => justNow)).toEqual({ lat: 33.76, lng: -84.4 })
  })
  it('does not hang when looking up the last place hangs', async () => {
    expect(await placeNow(yes, never, never, 20)).toEqual({})
  })
})
