import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { PgliteDatabase } from '../../db/pglite-database'
import type { SmsMessage } from './provider'
import { isTestSubmission, leadAlertBody, sendLeadAlert } from './lead-alert'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../../db/schema.sql', import.meta.url)), 'utf8')

async function setup(sending: Record<string, unknown>) {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug, settings) VALUES ('loc_a','A','a',$1::jsonb)", [
    JSON.stringify({ sending }),
  ])
  const sent: SmsMessage[] = []
  const resolveSms = async () => ({
    ok: true as const,
    sender: {
      name: 'fake',
      sendSms: async (m: SmsMessage) => {
        sent.push(m)
        return { externalId: 'SM1', provider: 'fake' }
      },
    },
  })
  return { db, sent, resolveSms }
}

const lead = {
  locationId: 'loc_a',
  formName: 'Website quote',
  contactId: 'ct_1',
  values: { full_name: 'Dana Lee', phone: '+14805550100', city: 'Mesa', items: 'Old couch', red_flags: 'stairs' },
}

test('a saved owner number gets one text with the lead details and a link', async () => {
  const { db, sent, resolveSms } = await setup({ smsProvider: 'twilio', leadAlertTo: '+14805550199' })
  const res = await sendLeadAlert(db, lead, { resolveSms, appUrl: 'https://app.example.com/' })
  expect(res).toEqual({ sent: true, externalId: 'SM1' })
  expect(sent).toHaveLength(1)
  expect(sent[0]!.to).toBe('+14805550199')
  expect(sent[0]!.body).toContain('Dana Lee +14805550100')
  expect(sent[0]!.body).toContain('Mesa')
  expect(sent[0]!.body).toContain('Check: stairs')
  expect(sent[0]!.body).toContain('https://app.example.com/contacts/ct_1')
})

test('no saved owner number sends nothing', async () => {
  const { db, sent, resolveSms } = await setup({ smsProvider: 'twilio' })
  expect(await sendLeadAlert(db, lead, { resolveSms })).toEqual({ sent: false, reason: 'no lead alert number saved' })
  expect(sent).toHaveLength(0)
})

test('a submission marked as a test never texts', async () => {
  const { db, sent, resolveSms } = await setup({ leadAlertTo: '+14805550199' })
  const res = await sendLeadAlert(db, { ...lead, values: { ...lead.values, test: 'yes: preview site' } }, { resolveSms })
  expect(res).toEqual({ sent: false, reason: 'test submission' })
  expect(sent).toHaveLength(0)
  expect(isTestSubmission({ test: 'no' })).toBe(false)
})

test('missing Twilio keys report the reason instead of throwing', async () => {
  const { db } = await setup({ smsProvider: 'twilio', leadAlertTo: '+14805550199' })
  const res = await sendLeadAlert(db, lead, { resolveSms: async () => ({ ok: false, reason: 'twilio keys are not configured' }) })
  expect(res).toEqual({ sent: false, reason: 'twilio keys are not configured' })
})

test('a provider error is reported, not thrown', async () => {
  const { db } = await setup({ leadAlertTo: '+14805550199' })
  const res = await sendLeadAlert(db, lead, {
    resolveSms: async () => ({
      ok: true,
      sender: { name: 'x', sendSms: async () => { throw new Error('twilio 401') } },
    }),
  })
  expect(res).toEqual({ sent: false, reason: 'twilio 401' })
})

test('the body stays short', () => {
  const body = leadAlertBody({ ...lead, values: { ...lead.values, items: 'x'.repeat(2000) } }, '')
  expect(body.length).toBeLessThanOrEqual(600)
})
