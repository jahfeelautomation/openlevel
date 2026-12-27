import type { ButtonRequest } from './alert-buttons'

export type Waiting = { id: string; at: number; request: ButtonRequest }

/** Older than this, a reply could land in the wrong part of a conversation. */
const TOO_LATE = 10 * 60_000

type Phone = {
  load: () => Promise<string | null>
  save: (text: string) => Promise<void>
  send: (request: ButtonRequest) => Promise<unknown>
  failed: (item: Waiting, reason: string) => Promise<void>
  now?: () => number
}

/**
 * Alert buttons run while the app is closed, and the phone can stop them at any moment.
 * Each press is written down first, so it is either sent or the person is told it was not.
 */
export function createOutbox(phone: Phone) {
  const now = phone.now ?? Date.now
  const pressed = new Set<string>()
  // One step at a time, so two presses cannot overwrite each other's saved copy.
  let last: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(step: () => Promise<T>): Promise<T> => {
    const next = last.then(step)
    last = next.catch(() => {})
    return next
  }

  async function read(): Promise<Waiting[]> {
    try {
      const items = JSON.parse((await phone.load()) ?? '[]')
      return Array.isArray(items) ? items : []
    } catch {
      return []
    }
  }

  async function sendAll() {
    for (const item of await read()) {
      let problem = now() - item.at > TOO_LATE ? 'It was not sent in time.' : null
      if (!problem) {
        try {
          await phone.send(item.request)
        } catch (error) {
          problem = error instanceof Error ? error.message : 'It could not be sent.'
        }
      }
      if (problem) await phone.failed(item, problem)
      await phone.save(JSON.stringify((await read()).filter((other) => other.id !== item.id)))
    }
  }

  return {
    add: (id: string, request: ButtonRequest) =>
      inTurn(async () => {
        if (pressed.has(id)) return
        pressed.add(id)
        const items = await read()
        if (!items.some((item) => item.id === id)) {
          await phone.save(JSON.stringify([...items, { id, at: now(), request }]))
        }
        await sendAll()
      }),
    flush: () => inTurn(sendAll),
  }
}
