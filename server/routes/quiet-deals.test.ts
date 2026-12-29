import { describe, expect, test } from 'vitest'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { openTestShop } from '../notifications/test-shop'

// Open deals nobody has been in touch about (workflows/quiet-deals/CONTEXT.md). Real SQL and routes.

const SECRET = 'test-session'

async function setup() {
  const { db } = await openTestShop()
  const sql = (text: string, params: unknown[] = []) => db.query(text, params)
  await sql("INSERT INTO pipelines (id, location_id, name) VALUES ('p1','shop','Jobs')")
  await sql("INSERT INTO pipeline_stages (id, location_id, pipeline_id, name, position) VALUES ('s1','shop','p1','New',0)")
  await sql("INSERT INTO calendars (id, location_id, name) VALUES ('c1','shop','Visits')")
  await sql("INSERT INTO contacts (id, location_id, name) VALUES ('sam','shop','Sam Smith')")
  await sql("INSERT INTO conversations (id, location_id, contact_id, channel, provider, external_id) VALUES ('v1','shop','sam','sms','twilio','x1')")
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
  const deal = (id: string, days: number, o: { contact?: string | null; status?: string; cents?: number } = {}) =>
    sql(
      "INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, status, value_cents, created_at) VALUES ($1,'shop','p1','s1',$2,$1,$3,$4,$5)",
      [id, o.contact === undefined ? 'sam' : o.contact, o.status ?? 'open', o.cents ?? 0, ago(days)],
    )
  const message = (days: number, o: { direction?: string; status?: string; author?: string } = {}) =>
    sql(
      `INSERT INTO messages (id, location_id, conversation_id, contact_id, direction, channel, provider, external_id, body, status, author_type, created_at)
       VALUES ($1,'shop','v1','sam',$2,'sms','twilio',$1,'Hello',$3,$4,$5)`,
      [`m${days}${o.author ?? ''}`, o.direction ?? 'inbound', o.status ?? (o.direction === 'outbound' ? 'sent' : 'received'), o.author ?? null, ago(days)],
    )
  const call = (days: number, status: string) =>
    sql("INSERT INTO calls (id, location_id, contact_id, status, provider, created_at) VALUES ($1,'shop','sam',$2,'twilio',$3)", [`c${days}`, status, ago(days)])
  const visit = (days: number, status: string) =>
    sql("INSERT INTO appointments (id, location_id, calendar_id, contact_id, title, starts_at, ends_at, status) VALUES ($1,'shop','c1','sam','Visit',$2,$2,$3)", [`a${days}`, ago(days), status])
  const task = (days: number, done = false) =>
    sql("INSERT INTO contact_tasks (id, location_id, contact_id, title, due_at, completed_at) VALUES ($1,'shop','sam','Call',$2,$3)", [`t${days}`, ago(days), done ? ago(1) : null])
  const app = createApp({ db, sessionSecret: SECRET, webhookSecret: 'hook', secure: false })
  const get = async (path: string, who = 'zoe') => {
    const res = await app.request(`/api/loc/shop/opportunities${path}`, { headers: { cookie: `${SESSION_COOKIE}=${createSession({ operatorId: who }, SECRET)}` } })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  /** Whole days each quiet deal has been quiet for. */
  const quiet = async () =>
    Object.fromEntries(((await get('/quiet')).json.deals as { id: string; quiet_since: string }[]).map((d) => [d.id, Math.floor((Date.now() - Date.parse(d.quiet_since)) / 86_400_000)]))
  return { sql, deal, message, call, visit, task, get, quiet }
}

describe('deals going quiet', () => {
  test('an open deal is quiet after 7 days, counted from the last contact, or from its start when there was none', async () => {
    const t = await setup()
    await t.deal('old', 20)
    await t.deal('new', 6)
    expect(await t.quiet()).toEqual({ old: 20 })
    await t.message(9)
    expect(await t.quiet()).toEqual({ old: 9 })
    await t.message(2)
    expect(await t.quiet()).toEqual({})
  })

  test('a call that connected, a voicemail and a visit that happened are contact', async () => {
    for (const status of ['completed', 'voicemail']) {
      const t = await setup()
      await t.deal('old', 20)
      await t.call(3, status)
      expect(await t.quiet()).toEqual({})
    }
    const t = await setup()
    await t.deal('old', 20)
    await t.visit(3, 'completed')
    expect(await t.quiet()).toEqual({})
  })

  test('an automatic message, one that failed, a call nobody answered and a missed visit are not', async () => {
    const t = await setup()
    await t.deal('old', 20)
    await t.message(1, { direction: 'outbound', author: 'automation' })
    await t.message(2, { direction: 'outbound', author: 'system' })
    await t.message(3, { direction: 'outbound', status: 'failed', author: 'operator' })
    await t.call(4, 'no-answer')
    await t.visit(5, 'no_show')
    expect(await t.quiet()).toEqual({ old: 20 })
    await t.message(6, { direction: 'outbound', author: 'operator' })
    expect(await t.quiet()).toEqual({})
  })

  test('a visit on the books or a task due later means somebody has a plan', async () => {
    const t = await setup()
    await t.deal('old', 20)
    await t.task(-2, true)
    await t.task(2)
    await t.visit(-3, 'cancelled')
    expect(await t.quiet()).toEqual({ old: 20 })
    await t.task(-4)
    expect(await t.quiet()).toEqual({})
    await t.sql('DELETE FROM contact_tasks')
    await t.visit(-5, 'scheduled')
    expect(await t.quiet()).toEqual({})
  })

  test('won, lost and customerless deals are never quiet, and the biggest comes first', async () => {
    const t = await setup()
    await t.deal('won', 30, { status: 'won' })
    await t.deal('lost', 30, { status: 'lost' })
    await t.deal('nobody', 30, { contact: null })
    await t.deal('small', 30, { cents: 100 })
    await t.deal('big', 20, { cents: 900 })
    const { json } = await t.get('/quiet')
    expect(json.deals.map((d: { id: string }) => d.id)).toEqual(['big', 'small'])
    expect(json.deals[0]).toMatchObject({ name: 'big', contact_id: 'sam', contact_name: 'Sam Smith', value_cents: 900 })
  })

  test('the board and the deal itself say the same', async () => {
    const t = await setup()
    await t.deal('old', 20)
    await t.deal('new', 1)
    const { json } = await t.get('?pipelineId=p1')
    const since = Object.fromEntries(json.opportunities.map((d: { id: string; quiet_since: string | null }) => [d.id, d.quiet_since]))
    expect(since).toEqual({ old: expect.any(String), new: null })
    expect((await t.get('/old')).json.opportunity.quiet_since).toBe(since.old)
  })

  test('only people with access to the business can see them', async () => {
    const t = await setup()
    await t.deal('old', 20)
    expect((await t.get('/quiet', 'out')).status).toBe(403)
  })
})
