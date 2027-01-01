import { beforeEach, expect, test, vi } from 'vitest'
import { openTestShop } from '../notifications/test-shop'
import { NOTIFY_DLQ, NOTIFY_QUEUE, WORKFLOW_DISPATCH_QUEUE, ensureQueues } from './boss'
import { raiseAlert, raiseEvent, registerNotifyWorker } from './notify'
import type { WorkflowEvent } from './workflow-dispatcher'

// Alerts go out from their own queue, so a slow phone service never holds up automations
// (workflows/app-notifications/CONTEXT.md).

let shop: Awaited<ReturnType<typeof openTestShop>>
beforeEach(async () => {
  shop = await openTestShop()
  await shop.db.query("INSERT INTO contacts (id, location_id, name) VALUES ('dana','shop','Dana Reed')")
})

/** The worker as pg-boss would run it, with one job. */
async function work(data: unknown) {
  let handler: ((jobs: { data: unknown }[]) => Promise<unknown>) | undefined
  let options: { batchSize?: number } = {}
  const boss = {
    work: async (name: string, opts: object, h: (jobs: { data: unknown }[]) => Promise<unknown>) => {
      expect(name).toBe(NOTIFY_QUEUE)
      options = opts
      handler = h
      return 'notify-worker'
    },
    notifyWorker: () => {},
  }
  await registerNotifyWorker(boss as never, { db: shop.db, push: shop.push })
  expect(options.batchSize).toBe(1)
  await handler!([{ data }])
}
const newLead = {
  triggerType: 'contact_created', locationId: 'shop', contactId: 'dana', eventKey: 'contact_created:contact:dana',
} satisfies WorkflowEvent

test('the alert queue waits between retries and keeps what it could not send', async () => {
  const made: { name: string; options?: Record<string, unknown> }[] = []
  await ensureQueues({ createQueue: async (name: string, options?: object) => void made.push({ name, options: { ...options } }) } as never)
  const names = made.map((q) => q.name)
  expect(names.indexOf(NOTIFY_DLQ)).toBeGreaterThanOrEqual(0)
  expect(names.indexOf(NOTIFY_DLQ)).toBeLessThan(names.indexOf(NOTIFY_QUEUE))
  expect(made.find((q) => q.name === NOTIFY_QUEUE)?.options).toMatchObject({ retryBackoff: true, deadLetter: NOTIFY_DLQ })
})

test('an event on the queue reaches the phones in plain words', async () => {
  await work({ event: newLead })
  expect(shop.sent.map((m) => m.to).sort()).toEqual(['Tok[al]', 'Tok[zoe]'])
  expect(`${shop.sent[0]?.title} ${shop.sent[0]?.body}`).toContain('Dana Reed')
})

test('the person who did it is not alerted about it', async () => {
  await work({ event: { ...newLead, actorId: 'zoe' } })
  expect(shop.sent.map((m) => m.to)).toEqual(['Tok[al]'])
})

test('an event nobody needs to hear about sends nothing', async () => {
  await work({ event: { ...newLead, triggerType: 'tag_added' } })
  expect(shop.sent).toEqual([])
})

test('a ready-made alert is delivered as it is', async () => {
  await work({ alert: { locationId: 'shop', kind: 'assigned', eventKey: 'assigned:c1', title: 'Yours now', body: 'Dana Reed', target: { screen: 'contact', id: 'dana' }, onlyTo: ['al'] } })
  expect(shop.sent.map((m) => [m.to, m.title])).toEqual([['Tok[al]', 'Yours now']])
})

test('raising an event starts the automations and the alert', async () => {
  const send = vi.fn(async () => 'id')
  await raiseEvent({ send } as never, newLead)
  expect(send.mock.calls).toEqual([[WORKFLOW_DISPATCH_QUEUE, newLead], [NOTIFY_QUEUE, { event: newLead }]])
})

test('trouble with the alert queue never undoes what the person did', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  const send = vi.fn(async (queue: string) => { if (queue === NOTIFY_QUEUE) throw new Error('down'); return 'id' })
  await expect(raiseEvent({ send } as never, newLead)).resolves.toBeUndefined()
  await expect(raiseAlert({ send } as never, {} as never)).resolves.toBeUndefined()
  expect(quiet).toHaveBeenCalledTimes(2)
  quiet.mockRestore()
})
