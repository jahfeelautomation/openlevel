import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openTestShop } from '../notifications/test-shop'
import { confirmOperatorWrite, type SendTextFn } from './operator-tools'
import { setPhoneFeature } from './phone-settings'

// A text the Assistant prepared and a person confirmed goes out like any text that person sends
// (workflows/assistant/CONTEXT.md): the business's own number, in the conversation, with every texting rule.

beforeEach(() => {
  vi.stubEnv('SHOP_TWILIO_ACCOUNT_SID', 'AC_test')
  vi.stubEnv('SHOP_TWILIO_AUTH_TOKEN', 'test')
})
afterEach(() => vi.unstubAllEnvs())

const NOON = new Date('2027-01-08T17:00:00Z') // noon in Georgia
const NIGHT = new Date('2027-01-09T03:00:00Z') // 10pm in Georgia

async function shop({ texting = true, state = 'GA' as string | null, twilio = 201 } = {}) {
  const { db } = await openTestShop()
  await db.query("UPDATE locations SET settings = $1 WHERE id = 'shop'", [JSON.stringify({ sending: { smsProvider: 'twilio', smsFrom: '+16025550199' } })])
  if (texting) await setPhoneFeature(db, 'shop', 'texting', true, 'zoe')
  await db.query("INSERT INTO contacts (id, location_id, name, phones, state) VALUES ('dana','shop','Dana','{+16025550100}',$1)", [state])
  const toTwilio: string[] = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    toTwilio.push(String(init?.body))
    return new Response(JSON.stringify(twilio < 300 ? { sid: `SM${toTwilio.length}`, status: 'queued' } : { code: 21211, message: 'no' }), { status: twilio })
  }) as typeof fetch
  const old: string[] = []
  const sendText: SendTextFn = async (e164) => (old.push(e164), { ok: true, messageId: 'old1' })
  const confirm = (at = NOON, operatorId: string | null = 'zoe', body = 'Hi Dana') =>
    confirmOperatorWrite(
      { db, locationId: 'shop', now: () => at, sendText, operatorId, outbound: { fetchImpl } },
      { verb: 'send_text', params: { contactId: 'dana', body, nonce: 'n1' } },
    )
  const saved = () => db.query('SELECT body, direction, author_type, author_id, status FROM messages')
  return { db, confirm, toTwilio, old, saved }
}

test('it goes out from the business number and shows in the conversation as that person', async () => {
  const { confirm, toTwilio, old, saved } = await shop()
  expect((await confirm()).message).toBe('Sent your text to Dana.')
  expect(toTwilio).toHaveLength(1)
  const sent = new URLSearchParams(toTwilio[0])
  expect([sent.get('From'), sent.get('To'), sent.get('Body')]).toEqual(['+16025550199', '+16025550100', 'Hi Dana'])
  expect(old).toEqual([])
  expect(await saved()).toEqual([{ body: 'Hi Dana', direction: 'outbound', author_type: 'operator', author_id: 'zoe', status: 'sent' }])
})

test('tapping confirm twice sends it once', async () => {
  const { confirm, toTwilio } = await shop()
  await confirm()
  await confirm()
  expect(toTwilio).toHaveLength(1)
})

test.each([
  ['it is outside 8am to 9pm where the customer is', {}, NIGHT, /legal texting hours/],
  ['nobody knows what state the customer is in', { state: null }, NOON, /state/],
] as const)('nothing goes out when %s', async (_why, setup, at, says) => {
  const { confirm, toTwilio, old, saved } = await shop(setup)
  expect((await confirm(at)).message).toMatch(says)
  expect([toTwilio, old, await saved()]).toEqual([[], [], []])
})

test('nothing goes out to someone who texted STOP', async () => {
  const { db, confirm, toTwilio, old } = await shop()
  await db.query("INSERT INTO opt_outs (location_id, channel, address, source) VALUES ('shop','sms','+16025550100','keyword')")
  await confirm()
  expect([toTwilio, old]).toEqual([[], []])
})

test('without a person behind it, it counts as the assistant texting, which each business has to allow', async () => {
  const { db, confirm, toTwilio, old } = await shop()
  expect((await confirm(NOON, null)).message).toMatch(/A person must send it\. Nothing was sent/)
  expect([toTwilio, old]).toEqual([[], []])
  await setPhoneFeature(db, 'shop', 'agent_may_text', true, 'zoe')
  expect((await confirm(NOON, null)).message).toBe('Sent your text to Dana.')
})

test('when the phone company refuses it, it says so', async () => {
  const { confirm } = await shop({ twilio: 400 })
  expect((await confirm()).message).toMatch(/not sent/)
})

test('a business that has not turned texting on keeps the way it had', async () => {
  const { confirm, toTwilio, old } = await shop({ texting: false })
  expect((await confirm()).message).toBe('Sent your text to Dana.')
  expect([toTwilio, old]).toEqual([[], ['+16025550100']])
})
