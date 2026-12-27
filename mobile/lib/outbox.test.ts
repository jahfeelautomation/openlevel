import { describe, expect, it } from 'vitest'
import { createOutbox, type Waiting } from './outbox'

const reply = { method: 'POST' as const, path: '/reply', body: { body: 'On my way' } }

function setup(start: Waiting[] = [], now = 1_000_000) {
  const disk = { saved: JSON.stringify(start) }
  const sent: unknown[] = []
  const told: string[] = []
  let answer: () => Promise<unknown> = async () => ({})
  const outbox = createOutbox({
    load: async () => disk.saved,
    save: async (text) => void (disk.saved = text),
    send: async (request) => {
      sent.push(request)
      return answer()
    },
    failed: async (item, reason) => void told.push(`${item.id}: ${reason}`),
    now: () => now,
  })
  return { outbox, disk, sent, told, answerWith: (next: typeof answer) => void (answer = next) }
}

describe('outbox', () => {
  it('is on the phone before it is sent, and off it after', async () => {
    const t = setup()
    t.answerWith(async () => expect(JSON.parse(t.disk.saved)).toHaveLength(1))
    await t.outbox.add('a', reply)
    expect(t.sent).toEqual([reply])
    expect(JSON.parse(t.disk.saved)).toEqual([])
    expect(t.told).toEqual([])
  })

  it('says so when it could not be sent, and does not try again behind your back', async () => {
    const t = setup()
    t.answerWith(async () => { throw new Error('This contact opted out.') })
    await t.outbox.add('a', reply)
    expect(t.told).toEqual(['a: This contact opted out.'])
    await t.outbox.flush()
    expect(t.sent).toHaveLength(1)
  })

  it('finishes one that was cut off a moment ago', async () => {
    const t = setup([{ id: 'a', at: 1_000_000 - 60_000, request: reply }])
    await t.outbox.flush()
    expect(t.sent).toEqual([reply])
    expect(JSON.parse(t.disk.saved)).toEqual([])
  })

  it('never sends an old one late: it tells you instead', async () => {
    const t = setup([{ id: 'a', at: 1_000_000 - 11 * 60_000, request: reply }])
    await t.outbox.flush()
    expect(t.sent).toEqual([])
    expect(t.told).toEqual(['a: It was not sent in time.'])
    expect(JSON.parse(t.disk.saved)).toEqual([])
  })

  it('takes one press once, even when the phone reports it twice', async () => {
    const t = setup()
    await Promise.all([t.outbox.add('a', reply), t.outbox.add('a', reply)])
    await t.outbox.add('a', reply)
    expect(t.sent).toHaveLength(1)
  })

  it('keeps two different presses made together', async () => {
    const t = setup()
    await Promise.all([t.outbox.add('a', reply), t.outbox.add('b', reply)])
    expect(t.sent).toHaveLength(2)
  })

  it('starts empty when the saved copy is damaged', async () => {
    const t = setup()
    t.disk.saved = '{oops'
    await t.outbox.add('a', reply)
    expect(t.sent).toHaveLength(1)
  })
})
