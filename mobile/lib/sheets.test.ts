import { waitToOpen } from './sheets'

describe('opening one sheet right after another', () => {
  it('waits on iPhone until the last sheet has slid away', () => {
    expect(waitToOpen('ios', 1000, 1000)).toBe(500)
    expect(waitToOpen('ios', 1000, 1400)).toBe(100)
  })

  it('opens at once when nothing just closed', () => {
    expect(waitToOpen('ios', 1000, 9000)).toBe(0)
    expect(waitToOpen('ios', 0, 1000)).toBe(0)
  })

  it('never waits on Android, where sheets do not clash', () => {
    expect(waitToOpen('android', 1000, 1000)).toBe(0)
  })
})
