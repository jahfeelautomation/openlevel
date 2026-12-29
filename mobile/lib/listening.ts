import { heard, startTalk, talkProblem, wordsSoFar, type Talk } from './talk'

type Device = {
  /** Asks for the microphone if the phone has not been asked yet. */
  allowed: () => Promise<boolean>
  onACall: () => boolean
  start: () => void
  /** Finishes the last words, then ends. */
  stop: () => void
  /** Ends now. */
  abort: () => void
}

export type Listening = { who: string | null; problem: { who: string; text: string } | null }

/** One microphone for every box that can be talked into. `who` is the box that has it. */
export function createListening(device: Device) {
  let state: Listening = { who: null, problem: null }
  let talk: Talk = startTalk('')
  let write: (text: string) => void = () => {}
  let step: 'off' | 'asking' | 'on' | 'stopping' = 'off'
  let gotWords = false
  // Ended by us, and the phone has not said so yet. Its goodbye must not end the next one.
  let goodbyes = 0
  const watchers = new Set<() => void>()
  const show = (next: Partial<Listening>) => {
    state = { ...state, ...next }
    watchers.forEach((tell) => tell())
  }
  const letGo = () => {
    step = 'off'
    write = () => {}
    show({ who: null })
  }
  const endNow = () => {
    if (step === 'on' || step === 'stopping') {
      goodbyes += 1
      device.abort()
    }
    letGo()
  }
  const refuse = (who: string, code: string, text = talkProblem(code)) => {
    letGo()
    if (text) show({ problem: { who, text } })
  }

  return {
    get: () => state,
    subscribe: (tell: () => void) => {
      watchers.add(tell)
      return () => void watchers.delete(tell)
    },
    async start(who: string, before: string, onWords: (text: string) => void) {
      if (state.who) return
      if (device.onACall()) return refuse(who, '', 'Finish the call first. You can type meanwhile.')
      step = 'asking'
      write = onWords
      talk = startTalk(before)
      gotWords = false
      show({ who, problem: null })
      const allowed = await device.allowed().catch(() => false)
      if (state.who !== who || step !== 'asking') return
      if (!allowed) return refuse(who, 'not-allowed')
      step = 'on'
      try {
        device.start()
      } catch {
        refuse(who, 'client')
      }
    },
    /** The phone is listening for the newest one, so nothing older is still to end. */
    began() {
      goodbyes = 0
    },
    heard(words: string, finished: boolean) {
      if (goodbyes || (step !== 'on' && step !== 'stopping')) return
      talk = heard(talk, words, finished)
      gotWords ||= !!words.trim()
      write(wordsSoFar(talk))
    },
    failed(code: string) {
      if (goodbyes || !state.who) return
      const text = gotWords && (code === 'no-speech' || code === 'speech-timeout') ? null : talkProblem(code)
      if (text) show({ problem: { who: state.who, text } })
    },
    ended() {
      if (goodbyes) goodbyes -= 1
      else if (step === 'on' || step === 'stopping') letGo()
    },
    stop(who: string) {
      if (state.who !== who) return
      if (step !== 'on') return endNow()
      step = 'stopping'
      device.stop()
    },
    /** The box closed, or was typed in: nothing more is written to it. */
    leave(who: string) {
      if (state.who === who) endNow()
    },
  }
}
