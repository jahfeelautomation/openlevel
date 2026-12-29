/** Places, answers and ends calls on this phone, one at a time. No React or phone code in here, so it is tested without one. */
import { callEnded, callProblem, callStep, incomingCall, newRef, outgoingCall, type CallEvent, type LiveCall } from './live-call'

/** The parts of Twilio's call that are used. */
export interface PhoneLine {
  on(event: string, listener: (...args: any[]) => void): unknown
  disconnect(): Promise<void>
  mute(on: boolean): Promise<boolean>
  hold(on: boolean): Promise<boolean>
  sendDigits(digits: string): Promise<void>
  getFrom(): string | undefined
  getState(): string
  getSid(): string | undefined
  getCustomParameters(): Record<string, any>
  getInitialConnectedTimestamp(): Date | undefined
}
export interface Ring {
  on(event: string, listener: (...args: any[]) => void): unknown
  accept(): Promise<PhoneLine>
  reject(): Promise<void>
  getCallSid(): string
  getFrom(): string
  getCustomParameters(): Record<string, any>
}
export interface PhoneDeps {
  connect(token: string, params: Record<string, string>, name: string): Promise<PhoneLine>
  token(locationId: string): Promise<string>
  answered(locationId: string, ref: string): Promise<boolean>
  hold(locationId: string, ref: string, on: boolean): Promise<unknown>
  transfer(locationId: string, ref: string, to: string): Promise<unknown>
  microphone(): Promise<boolean>
  now(): number
  /** Runs something in a moment. Answers with a way to call it off. */
  later(run: () => void): () => void
}
export interface PhoneState {
  call: LiveCall | null
  /** Someone calling who has not been answered yet. */
  ringing: LiveCall | null
  /** The number brought into this call. The others stay connected when this phone leaves. */
  third: string | null
}

export type Phone = ReturnType<typeof createPhone>

export function createPhone(deps: PhoneDeps) {
  let state: PhoneState = { call: null, ringing: null, third: null }
  let line: PhoneLine | null = null
  /** Twilio's name for the call on `line` when it came in. The same call can be reported twice as the app opens. */
  let lineId: string | undefined
  let invite: Ring | null = null
  let placing = false
  let stopLooking = () => {}
  const watchers = new Set<() => void>()

  const show = (next: Partial<PhoneState>) => {
    state = { ...state, ...next }
    watchers.forEach((watcher) => watcher())
  }
  const step = (event: CallEvent) => {
    if (state.call) show({ call: callStep(state.call, event) })
  }
  const live = () => !!state.call && !callEnded(state.call)

  /** This phone joins the call before the customer picks up, so the server is asked until they do. */
  function waitForAnswer(call: LiveCall, on: PhoneLine) {
    stopLooking = deps.later(async () => {
      const answered = await deps.answered(call.locationId!, call.ref!).catch(() => false)
      if (line !== on || !live()) return
      if (answered) step({ type: 'connected', at: deps.now() })
      else waitForAnswer(call, on)
    })
  }

  function follow(call: LiveCall, on: PhoneLine) {
    line = on
    const mine = (run: (...args: any[]) => void) => (...args: any[]) => {
      if (line === on) run(...args)
    }
    const over = () => {
      stopLooking()
      line = null
    }
    on.on('connected', mine(() => (call.direction === 'out' ? waitForAnswer(call, on) : step({ type: 'connected', at: deps.now() }))))
    on.on('reconnecting', mine(() => state.call?.since != null && step({ type: 'reconnecting' })))
    on.on('reconnected', mine(() => state.call?.since != null && step({ type: 'connected', at: deps.now() })))
    on.on('connectFailure', mine((error) => (over(), step({ type: 'failed', why: callProblem(error) }))))
    on.on('disconnected', mine((error) => (over(), step(error ? { type: 'failed', why: callProblem(error) } : { type: 'ended', at: deps.now() }))))
  }

  async function hangUp() {
    const was = line
    stopLooking()
    line = null
    step({ type: 'ended', at: deps.now() })
    await was?.disconnect()
  }

  /** A call that is through on this phone, however it was answered. */
  function takeOver(on: PhoneLine, call: LiveCall, id: string | undefined) {
    if (line && (line === on || (id && id === lineId))) return false
    if (line) void hangUp().catch(() => {})
    lineId = id
    show({ call, third: null })
    follow(call, on)
    return true
  }

  return {
    get: () => state,
    subscribe(watcher: () => void) {
      watchers.add(watcher)
      return () => void watchers.delete(watcher)
    },

    /** True when the call went out, false when it could not: the call screen then says why. */
    async place(who: { locationId: string; to: string; name?: string | null; contactId?: string | null }): Promise<boolean> {
      if (placing || live()) throw new Error('You are already on a call.')
      placing = true
      try {
        if (!(await deps.microphone())) throw new Error(callProblem({ code: 31401 }))
        const token = await deps.token(who.locationId)
        const call = outgoingCall({ ...who, ref: newRef() })
        show({ call, third: null })
        try {
          const on = await deps.connect(token, { To: call.number, ref: call.ref! }, call.who)
          // Hung up while it was going through.
          if (state.call?.ref !== call.ref || !live()) await on.disconnect()
          else {
            lineId = undefined
            follow(call, on)
          }
          return true
        } catch (error) {
          step({ type: 'failed', why: callProblem(error) })
          return false
        }
      } finally {
        placing = false
      }
    },

    /** Someone is calling. Answering or declining may also happen on the lock screen. */
    ringing(next: Ring) {
      const call = incomingCall({ from: next.getFrom(), told: next.getCustomParameters() })
      const quiet = () => {
        if (invite !== next) return
        invite = null
        show({ ringing: null })
      }
      next.on('accepted', (on: PhoneLine) => {
        quiet()
        takeOver(on, call, next.getCallSid())
      })
      next.on('rejected', quiet)
      next.on('cancelled', quiet)
      invite = next
      show({ ringing: call })
    },
    async answer() {
      if (!invite) return
      if (!(await deps.microphone())) throw new Error(callProblem({ code: 31401 }))
      if (line) await hangUp().catch(() => {})
      await invite?.accept()
    },
    async decline() {
      await invite?.reject()
    },

    /** A call answered while the app was closed. */
    resume(on: PhoneLine) {
      const call = incomingCall({ from: on.getFrom() ?? '', told: on.getCustomParameters() })
      if (takeOver(on, call, on.getSid()) && on.getState() === 'connected') step({ type: 'connected', at: on.getInitialConnectedTimestamp()?.getTime() ?? deps.now() })
    },

    hangUp,
    async mute(on: boolean) {
      if (line) step({ type: 'muted', on: await line.mute(on) })
    },
    async hold(on: boolean) {
      const { call } = state
      if (!call || !line) return
      if (call.ref) await deps.hold(call.locationId!, call.ref, on)
      else await line.hold(on)
      step({ type: 'held', on })
    },
    async transfer(to: string) {
      const { call } = state
      if (!call?.ref || !line) return
      await deps.transfer(call.locationId!, call.ref, to)
      show({ third: to })
    },
    async keys(digits: string) {
      await line?.sendDigits(digits)
    },
    /** Takes a finished call off the screen. */
    clear() {
      if (state.call && !live()) show({ call: null, third: null })
    },
  }
}
