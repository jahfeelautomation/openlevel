import { describe, expect, test } from 'vitest'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { openTestShop } from '../notifications/test-shop'

// Who has each thing on Today and Needs review (workflows/design/CONTEXT.md). Real SQL and routes.

const SECRET = 'test-session'
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

async function setup() {
  const { db } = await openTestShop()
  const sql = (text: string, params: unknown[] = []) => db.query(text, params)
  await sql("INSERT INTO contacts (id, location_id, name) VALUES ('sam','shop','Sam Smith')")
  await sql("INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id, status) VALUES ('v1','shop','sam','sms','twilio','x1','open')")
  await sql("INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, external_id, body, status, created_at) VALUES ('m1','shop','v1','sam','inbound','sms','twilio','m1','Hello','received',$1)", [ago(20)])
  await sql("UPDATE conversations SET latest_inbound_id = 'm1' WHERE id = 'v1'")
  await sql("INSERT INTO reply_drafts (id, location_id, conversation_id, inbound_message_id, draft_text) VALUES ('d1','shop','v1','m1','Hi')")
  await sql("INSERT INTO calls (id, location_id, contact_id, status, provider, transcript, created_at) VALUES ('k1','shop','sam','completed','twilio','Words',$1)", [ago(20)])
  await sql("INSERT INTO call_follow_ups (id, location_id, contact_id, call_id, note, status) VALUES ('f1','shop','sam','k1','A note','waiting')")
  await sql("INSERT INTO pipelines (id, location_id, name) VALUES ('p1','shop','Jobs')")
  await sql("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES ('s1','shop','p1','New',0)")
  await sql("INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, status, created_at) VALUES ('o1','shop','p1','s1','sam','Roof','open',$1)", [ago(20)])
  await sql("INSERT INTO calendars (id, location_id, name) VALUES ('c1','shop','Visits')")
  await sql("INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at, status) VALUES ('a1','shop','c1','sam','Visit',$1,$1,'completed')", [ago(15)])
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false })
  const get = async (path: string) => {
    const res = await app.request(`/api/loc/shop/${path}`, { headers: { cookie: `${SESSION_COOKIE}=${createSession({ operatorId: 'zoe' }, SECRET)}` } })
    return (await res.json()) as any
  }
  /** Who has each thing. */
  const who = async () => ({
    unanswered: (await get('conversations/unanswered')).conversations[0].in_charge,
    draft: (await get('conversations/reply-drafts/waiting')).drafts[0].in_charge,
    note: (await get('follow-ups/waiting')).followUps[0].in_charge,
    deal: (await get('opportunities/quiet')).deals[0].in_charge,
    visit: (await get(`calendars/appointments?from=${ago(30)}&to=${ago(0)}`)).appointments[0].in_charge,
  })
  const all = (id: string | null) => ({ unanswered: id, draft: id, note: id, deal: id, visit: id })
  return { sql, who, all }
}

describe('who is in charge', () => {
  test('nobody, until the contact has an owner', async () => {
    const t = await setup()
    expect(await t.who()).toEqual(t.all(null))
    await t.sql("UPDATE contacts SET owner_id = 'al' WHERE id = 'sam'")
    expect(await t.who()).toEqual(t.all('al'))
  })

  test('the person it was given to comes before the contact owner', async () => {
    const t = await setup()
    await t.sql("UPDATE contacts SET owner_id = 'al' WHERE id = 'sam'")
    await t.sql("UPDATE conversations SET assignee = 'zoe'")
    await t.sql("UPDATE opportunities SET assignee = 'zoe'")
    await t.sql("UPDATE appointments SET assignee = 'zoe'")
    expect(await t.who()).toEqual({ ...t.all('zoe'), note: 'al' })
  })

  test('someone who is not on this team is never in charge, so their work does not disappear', async () => {
    const t = await setup()
    await t.sql("UPDATE contacts SET owner_id = 'out' WHERE id = 'sam'")
    await t.sql("UPDATE conversations SET assignee = 'out'")
    await t.sql("UPDATE opportunities SET assignee = 'Old Name'")
    await t.sql("UPDATE appointments SET assignee = 'out'")
    expect(await t.who()).toEqual(t.all(null))
    await t.sql("UPDATE contacts SET owner_id = 'al' WHERE id = 'sam'")
    expect(await t.who()).toEqual(t.all('al'))
  })
})
