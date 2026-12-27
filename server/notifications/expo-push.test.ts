import { expect, test, vi } from 'vitest'
import { sendExpoPush } from './expo-push'

const message = (n: number) => ({ to: `Tok[${n}]`, title: 't', body: 'b', data: {} })
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

test('sends in groups of 100 and keeps the answers in order', async () => {
  const sizes: number[] = []
  const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const list = JSON.parse(String(init?.body)) as { to: string }[]
    sizes.push(list.length)
    return reply({ data: list.map((m) => ({ status: 'ok', id: m.to })) })
  }) as unknown as typeof fetch
  const tickets = await sendExpoPush(Array.from({ length: 150 }, (_, i) => message(i)), fetchFn)
  expect(sizes).toEqual([100, 50])
  expect(tickets).toHaveLength(150)
  expect(tickets[120]).toEqual({ status: 'ok', id: 'Tok[120]' })
})

test('a refused request is an error, so the job tries again', async () => {
  const down = (async () => reply({ errors: [{ message: 'busy' }] }, 503)) as unknown as typeof fetch
  await expect(sendExpoPush([message(1)], down)).rejects.toThrow('Expo push 503')
})

test('nothing to send means no request', async () => {
  const fetchFn = vi.fn() as unknown as typeof fetch
  expect(await sendExpoPush([], fetchFn)).toEqual([])
  expect(fetchFn).not.toHaveBeenCalled()
})
