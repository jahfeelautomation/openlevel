import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createPhone, type PhoneDeps } from './phone'

class FakeCall extends EventEmitter {
  told: Record<string, string> = {}
  state = 'connecting'
  sid: string | undefined
  disconnect = vi.fn(async () => void this.emit('disconnected'))
  mute = vi.fn(async (on: boolean) => on)
  hold = vi.fn(async (on: boolean) => on)
  sendDigits = vi.fn(async () => {})
  getFrom = () => '+14045550173'
  getState = () => this.state
  getSid = () => this.sid
  getCustomParameters = () => this.told
  getInitialConnectedTimestamp = () => undefined as Date | undefined
}
class FakeInvite extends EventEmitter {
  call = new FakeCall()
  constructor(readonly told: Record<string, string> = { name: 'Taylor Reed', contactId: 'c1', locationId: 'loc' }) {
    super()
    this.call.told = told
  }
  accept = vi.fn(async () => (this.emit('accepted', this.call), this.call))
  reject = vi.fn(async () => void this.emit('rejected'))
  sid = `CA${Math.random()}`
  getCallSid = () => this.sid
  getFrom = () => '+14045550173'
  getCustomParameters = () => this.told
}

const taylor = { locationId: 'loc', to: '+14045550173', name: 'Taylor Reed', contactId: 'c1' }

function setup(over: Partial<PhoneDeps> = {}) {
  const call = new FakeCall()
  let looks: (() => void)[] = []
  const deps = {
    connect: vi.fn(async () => call),
    token: vi.fn(async () => 'a-token'),
    answered: vi.fn(async () => false),
    hold: vi.fn(async () => {}),
    transfer: vi.fn(async () => {}),
    microphone: vi.fn(async () => true),
    now: () => 1000,
    later: (look: () => void) => { looks.push(look); return () => { looks = looks.filter((one) => one !== look) } },
    ...over,
  }
  const phone = createPhone(deps as unknown as PhoneDeps)
  /** Runs what is waiting for its moment, and lets it finish. */
  const tick = async () => { const due = looks; looks = []; due.forEach((look) => look()); await new Promise((r) => setTimeout(r)) }
  return { call, deps, phone, tick, waiting: () => looks.length }
}

describe('calling a customer', () => {
  it('counts from when the customer answers, not from when this phone joins', async () => {
    const { call, deps, phone, tick } = setup()
    await phone.place(taylor)
    const { ref } = phone.get().call!
    expect(deps.connect).toHaveBeenCalledWith('a-token', { To: '+14045550173', ref }, 'Taylor Reed')
    call.emit('connected')
    await tick()
    expect(phone.get().call).toMatchObject({ state: 'calling', since: null })
    deps.answered.mockResolvedValue(true)
    await tick()
    expect(deps.answered).toHaveBeenLastCalledWith('loc', ref)
    expect(phone.get().call).toMatchObject({ state: 'connected', since: 1000 })
  })

  it('keeps asking when a check fails, and stops asking once the call is over', async () => {
    const { call, deps, phone, tick, waiting } = setup()
    await phone.place(taylor)
    call.emit('connected')
    deps.answered.mockRejectedValueOnce(new Error('no signal'))
    await tick()
    expect(waiting()).toBe(1)
    call.emit('disconnected')
    expect(waiting()).toBe(0)
    expect(phone.get().call!.state).toBe('ended')
  })

  it('does not call without the microphone, and says why', async () => {
    const { deps, phone } = setup({ microphone: async () => false })
    await expect(phone.place(taylor)).rejects.toThrow('OpenLevel cannot use the microphone')
    expect(deps.connect).not.toHaveBeenCalled()
    expect(phone.get().call).toBeNull()
  })

  it('passes on why the server refused, and leaves no call on the screen', async () => {
    const { phone } = setup({ token: async () => { throw new Error('Calling is turned off for this business.') } })
    await expect(phone.place(taylor)).rejects.toThrow('Calling is turned off')
    expect(phone.get().call).toBeNull()
  })

  it('says whether the call went out, so a number that failed is kept', async () => {
    expect(await setup().phone.place(taylor)).toBe(true)
    expect(await setup({ connect: vi.fn(async () => { throw new Error('no signal') }) as never }).phone.place(taylor)).toBe(false)
  })

  it('makes one call at a time, even on a double tap', async () => {
    const { deps, phone } = setup()
    const first = phone.place(taylor)
    await expect(phone.place(taylor)).rejects.toThrow('You are already on a call.')
    await first
    expect(deps.connect).toHaveBeenCalledTimes(1)
  })

  it('hanging up before it goes through still ends it', async () => {
    let through!: (call: FakeCall) => void
    const { call, phone } = setup({ connect: (() => new Promise((r) => { through = r })) as never })
    const placing = phone.place(taylor)
    await vi.waitFor(() => expect(through).toBeTruthy())
    await phone.hangUp()
    expect(phone.get().call!.state).toBe('ended')
    through(call)
    await placing
    expect(call.disconnect).toHaveBeenCalled()
  })

  it('puts the customer on hold through the server, and shows it only when it worked', async () => {
    const { call, deps, phone, tick } = setup({ answered: async () => true })
    await phone.place(taylor)
    call.emit('connected')
    await tick()
    await phone.hold(true)
    expect(deps.hold).toHaveBeenCalledWith('loc', phone.get().call!.ref, true)
    expect(phone.get().call!.held).toBe(true)
    deps.hold.mockRejectedValueOnce(new Error('The call may have ended.'))
    await expect(phone.hold(false)).rejects.toThrow('may have ended')
    expect(phone.get().call!.held).toBe(true)
  })

  it('brings in a third person, and remembers who', async () => {
    const { deps, phone } = setup()
    await phone.place(taylor)
    await phone.transfer('+16785550142')
    expect(deps.transfer).toHaveBeenCalledWith('loc', phone.get().call!.ref, '+16785550142')
    expect(phone.get().third).toBe('+16785550142')
  })

  it('says why a call dropped', async () => {
    const { call, phone } = setup()
    await phone.place(taylor)
    call.emit('connectFailure', { code: 53405 })
    expect(phone.get().call!.problem).toBe('No connection. Check your signal and call again.')
  })
})

describe('a call coming in', () => {
  it('rings with the name, and answering connects it at once', async () => {
    const { phone } = setup()
    const invite = new FakeInvite()
    phone.ringing(invite as never)
    expect(phone.get().ringing).toMatchObject({ who: 'Taylor Reed', contactId: 'c1' })
    await phone.answer()
    invite.call.emit('connected')
    expect(phone.get()).toMatchObject({ ringing: null, call: { direction: 'in', who: 'Taylor Reed', state: 'connected', since: 1000 } })
  })

  it('stops ringing when declined, when the caller gives up, or when it is answered from the lock screen', async () => {
    const { phone } = setup()
    const declined = new FakeInvite()
    phone.ringing(declined as never)
    await phone.decline()
    expect(declined.reject).toHaveBeenCalled()
    expect(phone.get().ringing).toBeNull()

    const gaveUp = new FakeInvite()
    phone.ringing(gaveUp as never)
    gaveUp.emit('cancelled')
    expect(phone.get()).toMatchObject({ ringing: null, call: null })

    const elsewhere = new FakeInvite()
    phone.ringing(elsewhere as never)
    elsewhere.emit('accepted', elsewhere.call)
    expect(phone.get().ringing).toBeNull()
    expect(phone.get().call!.who).toBe('Taylor Reed')
  })

  it('answering a second call ends the first', async () => {
    const { call, phone } = setup()
    await phone.place(taylor)
    phone.ringing(new FakeInvite({ name: 'Sam Smith' }) as never)
    expect(phone.get().call!.who).toBe('Taylor Reed')
    await phone.answer()
    expect(call.disconnect).toHaveBeenCalled()
    expect(phone.get().call!.who).toBe('Sam Smith')
  })

  it('holds a call that came in on the phone itself', async () => {
    const { deps, phone } = setup()
    const invite = new FakeInvite()
    phone.ringing(invite as never)
    await phone.answer()
    await phone.hold(true)
    expect(invite.call.hold).toHaveBeenCalledWith(true)
    expect(deps.hold).not.toHaveBeenCalled()
  })

  it('is one call even when the phone reports it twice', async () => {
    const { phone } = setup()
    const [first, again] = [new FakeInvite(), new FakeInvite()]
    again.sid = first.sid
    first.call.sid = again.call.sid = first.sid
    phone.ringing(first as never)
    phone.ringing(again as never)
    first.emit('accepted', first.call)
    again.emit('accepted', again.call)
    phone.resume(again.call as never)
    expect(first.call.disconnect).not.toHaveBeenCalled()
    expect(phone.get()).toMatchObject({ ringing: null, call: { who: 'Taylor Reed', state: 'calling' } })
  })

  it('picks up a call that was answered before the app was open', () => {
    const { phone } = setup()
    const call = new FakeCall()
    call.told = { name: 'Taylor Reed', locationId: 'loc' }
    call.state = 'connected'
    call.getInitialConnectedTimestamp = () => new Date(400)
    phone.resume(call as never)
    expect(phone.get().call).toMatchObject({ who: 'Taylor Reed', state: 'connected', since: 400 })
  })
})

it('clears a finished call from the screen, never a live one, and tells the screen of every change', async () => {
  const { call, phone } = setup()
  const seen = vi.fn()
  phone.subscribe(seen)
  await phone.place(taylor)
  phone.clear()
  expect(phone.get().call).not.toBeNull()
  call.emit('disconnected')
  phone.clear()
  expect(phone.get().call).toBeNull()
  expect(seen).toHaveBeenCalled()
})
