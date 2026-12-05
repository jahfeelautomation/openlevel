import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Database } from '../db/database'
import { PgliteDatabase } from '../db/pglite-database'
import { createApp } from '../index'
import { handleAgentReply } from '../jobs/agent-reply'
import type { ChatwootSendParams } from '../lib/chatwoot-client'

// A STOP or START is never lost when saving it fails (workflows/opt-outs/CONTEXT.md rule 26).
// The database really fails part-way (a trigger on opt_outs raises), then Chatwoot retries the same message.
// Before this rule, the message was saved first and the opt-out second, so the retry was dropped as a
// duplicate and the STOP was lost. Real SQL and routes; only the AI and Chatwoot are stand-ins.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const PHONE = '+15550100111'

beforeEach(() => {
  vi.stubEnv('TEST_ANTHROPIC_API_KEY', 'stub')
  vi.stubEnv('TEST_CHATWOOT_API_TOKEN', 'stub')
})
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db: Database = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug, settings) VALUES ($1,$1,'test',$2)", [LOC, JSON.stringify({ replyMode: 'approve-first' })])
  await db.query("INSERT INTO channel_links (id, location_id, provider, inbox_id, config) VALUES ('ch1',$1,'chatwoot','1',$2)", [
    LOC,
    JSON.stringify({ baseUrl: 'https://chat.example.test', accountId: '1', tokenSecretName: 'test:chatwoot:api_token' }),
  ])
  const chatwoot = vi.fn(async (_p: ChatwootSendParams) => ({ externalId: `out-${chatwoot.mock.calls.length}` }))
  const claude = {
    createMessage: vi.fn(async () => ({ stopReason: 'end_turn' as const, content: [{ type: 'text' as const, text: 'AI reply' }] })),
  }
  const deps = { db, claude, sendMessage: chatwoot, sendTimeoutMs: 50 }
  const app = createApp({ ...deps, sessionSecret: 'test-session', webhookSecret: 'hook', secure: false, onInbound: async (e) => { await handleAgentReply(deps, e) } })

  /** Chatwoot delivering one message. The same id is the same message, as on a retry. */
  const deliver = async (id: string, content: string) => {
    try {
      const res = await app.request('/api/webhooks/chatwoot', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-secret': 'hook' },
        body: JSON.stringify({
          event: 'message_created', message_type: 'incoming', id, content,
          conversation: { id: `conv-${PHONE}` }, inbox: { id: '1' }, sender: { name: 'Texting Person', phone_number: PHONE },
        }),
      })
      return { status: res.status, json: (await res.json().catch(() => null)) as any }
    } catch {
      return { status: 500, json: null }
    }
  }
  /** Makes every change to opt_outs fail inside the database until healed. */
  const breakOptOuts = () =>
    pg.exec(`CREATE OR REPLACE FUNCTION boom() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$ LANGUAGE plpgsql;
             CREATE TRIGGER boom BEFORE INSERT OR UPDATE OR DELETE ON opt_outs FOR EACH ROW EXECUTE FUNCTION boom();`)
  const heal = () => pg.exec('DROP TRIGGER boom ON opt_outs')
  const optOut = async () => (await db.query<{ source: string }>("SELECT source FROM opt_outs WHERE location_id=$1 AND channel='sms' AND address=$2", [LOC, PHONE]))[0]
  const saved = async (id: string) => (await db.query("SELECT id FROM messages WHERE location_id=$1 AND external_id=$2", [LOC, id])).length
  const activity = async (type: string) => (await db.query('SELECT id FROM timeline_events WHERE location_id=$1 AND type=$2', [LOC, type])).length
  const drafts = async () => (await db.query('SELECT id FROM reply_drafts WHERE location_id=$1', [LOC])).length
  return { db, deliver, breakOptOuts, heal, optOut, saved, activity, drafts, chatwoot, claude }
}

test('a STOP whose opt-out fails to save is not lost: nothing is saved, and the retry saves both', async () => {
  const t = await setup()
  await t.breakOptOuts()
  const first = await t.deliver('m-stop', 'STOP')
  expect(first.status).toBeGreaterThanOrEqual(500)
  // Nothing half-saved: the message did not go in without its opt-out.
  expect(await t.saved('m-stop')).toBe(0)
  expect(await t.optOut()).toBeUndefined()

  await t.heal()
  const retry = await t.deliver('m-stop', 'STOP')
  expect(retry.status).toBe(200)
  expect(retry.json.deduped).toBeUndefined()
  expect(retry.json.optOut).toBe('out')
  expect(await t.optOut()).toEqual({ source: 'keyword' })
  expect(await t.saved('m-stop')).toBe(1)
  expect(await t.activity('opted_out')).toBe(1)
  // Nothing answers a STOP.
  expect(await t.drafts()).toBe(0)
  expect(t.claude.createMessage).not.toHaveBeenCalled()
  expect(t.chatwoot).not.toHaveBeenCalled()

  // A third copy changes nothing more.
  expect((await t.deliver('m-stop', 'STOP')).json.deduped).toBe(true)
  expect(await t.activity('opted_out')).toBe(1)
})

test('a START whose opt-in fails to save is not lost either', async () => {
  const t = await setup()
  await t.deliver('m-stop', 'STOP')
  expect(await t.optOut()).toEqual({ source: 'keyword' })

  await t.breakOptOuts()
  expect((await t.deliver('m-start', 'START')).status).toBeGreaterThanOrEqual(500)
  expect(await t.saved('m-start')).toBe(0)
  expect(await t.optOut()).toEqual({ source: 'keyword' })

  await t.heal()
  const retry = await t.deliver('m-start', 'START')
  expect(retry.json.optOut).toBe('in')
  expect(await t.optOut()).toBeUndefined()
  expect(await t.activity('opted_in')).toBe(1)
})

test("a customer's STOP takes over an opt-out a person made, with one activity row", async () => {
  const t = await setup()
  await t.db.query("INSERT INTO opt_outs (location_id, channel, address, source) VALUES ($1,'sms',$2,'person')", [LOC, PHONE])
  await t.deliver('m-stop', 'STOP')
  expect(await t.optOut()).toEqual({ source: 'keyword' })
  expect(await t.activity('opted_out')).toBe(1)
  // Already the customer's: a second STOP adds no row.
  await t.deliver('m-stop-2', 'stop')
  expect(await t.activity('opted_out')).toBe(1)
})

test('an ordinary message is saved as before and changes no opt-out', async () => {
  const t = await setup()
  const r = await t.deliver('m-1', 'Can you stop by tomorrow?')
  expect(r.status).toBe(200)
  expect(r.json.optOut).toBeUndefined()
  expect(await t.saved('m-1')).toBe(1)
  expect(await t.optOut()).toBeUndefined()
})
