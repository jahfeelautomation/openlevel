import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { PGlite } from '@electric-sql/pglite'
import { seedDatabase } from '../db/seed'
import type { SiteStatsSource } from './lib/site-stats'
import { PgliteDatabase } from './db/pglite-database'
import { type AppDeps, createApp } from './index'
import { type ClaudeClient, handleAgentReply } from './jobs/agent-reply'
import type { AnthropicResponse } from './lib/anthropic'
import { suggestFollowUp } from './jobs/call-follow-up'
import { handleNotify } from './jobs/notify'
import { dispatchWorkflowEvent } from './jobs/workflow-dispatcher'
import { inboundMessageEvent } from './lib/event-key'
import { type PushSender, sendExpoPush } from './notifications/expo-push'
import type { Notify } from './notifications/people-alerts'
import { runWorkflow } from './jobs/workflow-runner'
import { startNotifySweeper } from './jobs/notify-sweeper'
import { publishDuePosts } from './lib/social/post-due'
import { prepareMeetings } from './jobs/meeting-prep'
import { sendReminders } from './notifications/reminders'
import { sendSnoozed } from './notifications/snooze'
import { startWorkflowSweeper } from './jobs/workflow-sweeper'
import type { sendChatwootMessage } from './lib/chatwoot-client'
import { ProviderError } from './lib/provider-call'

/**
 * Local dev server. Runs the whole app against in-process PGlite (real Postgres,
 * no Docker) and stubs the two outbound integrations so everything works offline
 * with no API key and no network:
 *   - Claude drafts are canned (clearly marked), for new customer messages and
 *     the "Draft from agent" button
 *   - the Chatwoot sender logs each call and returns a fake external id. Text
 *     containing "[no answer]" never gets one, and "[refused]" gets a 422, so
 *     both failures can be tried without a live Chatwoot
 *
 * Production (server/index.ts) wires the real Anthropic + Chatwoot clients and a
 * real Postgres. This file is dev-only and never imported by tests.
 *
 *   npm run dev:local   # this server on :8790
 *   npm run dev         # vite frontend on :5273, proxying /api here
 */

const SCHEMA = readFileSync(fileURLToPath(new URL('../db/schema.sql', import.meta.url)), 'utf8')

/** The Assistant's stand-in: picks one look-up by the words in the question, then repeats what it found with its source tags. */
const demoAssistant = (messages: { role: string; content: unknown }[]): AnthropicResponse => {
  const use = (name: string, input: Record<string, unknown>): AnthropicResponse => ({ stopReason: 'tool_use', content: [{ type: 'tool_use', id: `dev-${name}`, name, input }] })
  const say = (text: string): AnthropicResponse => ({ stopReason: 'end_turn', content: [{ type: 'text', text: `Demo: ${text}` }] })
  const at = messages.findLastIndex((m) => typeof m.content === 'string')
  const ask = String(messages[at]?.content ?? '')
  const found = messages.slice(at + 1).flatMap((m) => (m.role === 'user' && Array.isArray(m.content) ? m.content : [])).map((b) => String((b as { content?: unknown }).content ?? ''))
  const text = /^text (\w+)[:,]? (.+)$/i.exec(ask)
  if (!found.length) {
    if (text) return use('search_contacts', { query: text[1] })
    if (/waiting|reply/i.test(ask)) return use('list_waiting_replies', {})
    if (/quiet/i.test(ask)) return use('list_quiet_deals', {})
    if (/owe|invoice|paid/i.test(ask)) return use('list_invoices', {})
    if (/call/i.test(ask)) return use('list_calls', {})
    return use('search_contacts', { query: 'Sam' })
  }
  const id = /\[id=([^\]]+)\]/.exec(found[0]!)?.[1]
  if (text) return found.length === 1 && id ? use('send_text', { contactId: id, body: text[2] }) : say('I prepared that text. Confirm it to send.')
  if (/ match(es)? for /.test(found[0]!) && found.length === 1 && id) return use('get_contact_history', { contactId: id })
  const lines = found.at(-1)!.split('\n').filter((l) => /\[r\d+\]/.test(l)).slice(0, 3)
  return say(lines.length ? `here is what I found.\n${lines.map((l) => l.replace(/ ?\[id=[^\]]*\]/g, '')).join('\n')}` : 'I found nothing for that.')
}

/** One made-up value per field, each quoting the same real words, so the demo shows every kind of field. */
function demoFields(tools: Parameters<ClaudeClient['createMessage']>[0]['tools'], quote: string) {
  const asked = tools?.[0]?.input_schema.properties.fields as { description?: string } | undefined
  return [...(asked?.description ?? '').matchAll(/^(\S+) = .* \((one of: ([^/)]*)[^)]*|[^)]*)\)$/gm)].map(([, key, kind, first]) => ({
    key,
    value: first?.trim() || { 'yes or no': 'yes', 'a number': '2', 'YYYY-MM-DD': new Date().toISOString().slice(0, 10) }[kind!] || `Demo: ${quote.slice(0, 40)}`,
    quote,
  }))
}

const devClaude: ClaudeClient = {
  // Stands in for the call suggestion, the recap and the Assistant, which really look things up here. Anything else gets
  // a canned reply that echoes the customer's latest message. Real Anthropic + tools run in prod.
  createMessage: async ({ messages, toolChoice, tools }) => {
    if (tools?.some((t) => t.name === 'get_contact_history')) return demoAssistant(messages)
    if (toolChoice === 'suggest_follow_up') {
      const shown = String(messages[0]?.content)
      const words = [...shown.matchAll(/^(?:Customer|User): (.*)$/gm)].at(-1)?.[1] ?? /<call>\s*([\s\S]*?)\s*<\/call>/.exec(shown)?.[1] ?? ''
      const first = words.split(/(?<=[.?!])\s/)[0] ?? ''
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
      const input = { note: `Demo note: ${first}`, next_step: 'Call them back', due_on: tomorrow, quote: first, fields: demoFields(tools, first) }
      return { stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'dev', name: toolChoice, input }] }
    }
    if (toolChoice === 'fill_fields') {
      const said = [...String(messages[0]?.content).matchAll(/^(?:Note|\w+ from the customer), [^:]*: (.*)$/gm)].at(-1)?.[1] ?? ''
      return { stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'dev', name: toolChoice, input: { fields: demoFields(tools, said) } }] }
    }
    if (toolChoice === 'read_card') {
      const input = { name: 'Dana Cole', phone: '(404) 555-0190', email: 'dana@coleroofing.example', company: 'Cole Roofing', other: ['Cole Roofing (demo, not read from your photo)', 'Owner'] }
      return { stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'dev', name: toolChoice, input }] }
    }
    if (toolChoice === 'write_recap') {
      // Repeats records word for word, so every line on the demo page really is in its source.
      const records = [...String(messages[0]?.content).matchAll(/^\[(\d+)\] (.*)$/gm)].map((m) => ({ n: Number(m[1]), words: m[2]! }))
      const pick = (part: string, like: RegExp, most: number) =>
        records.filter((r) => like.test(r.words)).slice(0, most).map((r) => ({ part, text: `Demo: ${r.words.slice(0, 140)}`, sources: [r.n] }))
      const lines = [...pick('who', /^Customer:/, 1), ...pick('happened', /^(Text|Email|Message|Note|The customer called)/, 3), ...pick('next', /^(Open task|Upcoming)/, 2)]
      return { stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'dev', name: toolChoice, input: { lines } }] }
    }
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    const ask = typeof lastUser?.content === 'string' ? lastUser.content.trim() : ''
    const text =
      `Thanks for reaching out${ask ? ` about "${ask.slice(0, 50)}${ask.length > 50 ? '…' : ''}"` : ''}! ` +
      `I'd love to help. What's the best number and time to reach you? Alex`
    return { stopReason: 'end_turn', content: [{ type: 'text', text }] }
  },
}

let sentCount = 0
/** Stands in for every provider. It only logs the message, so nothing is sent. */
async function devSend(content: string, signal?: AbortSignal): Promise<{ externalId: string }> {
  console.log(`[dev send] ${content}`)
  if (content.includes('[no answer]')) {
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('no answer'))))
  }
  if (content.includes('[refused]')) throw new ProviderError('dev', 422)
  sentCount += 1
  return { externalId: `dev-out-${sentCount}` }
}

const devSendMessage: typeof sendChatwootMessage = ({ content, signal }) => devSend(content, signal)

const devCampaignSenders: AppDeps['campaignSenders'] = {
  resolveEmail: async () => ({
    ok: true,
    sender: {
      name: 'dev',
      sendEmail: async ({ to, text, signal }) => ({ ...(await devSend(`${to}: ${text}`, signal)), provider: 'dev' }),
    },
  }),
  resolveSms: async () => ({
    ok: true,
    sender: {
      name: 'dev',
      sendSms: async ({ to, body, signal }) => ({ ...(await devSend(`${to}: ${body}`, signal)), provider: 'dev' }),
    },
  }),
}

/** Made-up website numbers for the Site stats page, so the demo needs no stats database. */
const DEMO_SITE = { id: '00000000-0000-4000-8000-000000000001', name: 'Demo website', domain: 'demo.example' }
const demoSiteStats: SiteStatsSource = {
  sites: async () => [DEMO_SITE],
  stats: async (websiteId) => {
    if (websiteId !== DEMO_SITE.id) return null
    const daily = Array.from({ length: 14 }, (_, i) => {
      const day = new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10)
      const visitors = 20 + ((i * 37) % 45)
      return { day, visitors, views: visitors + 12 + (i % 5) * 3 }
    })
    const sum = (rows: typeof daily) => ({
      visitors: rows.reduce((n, d) => n + d.visitors, 0),
      views: rows.reduce((n, d) => n + d.views, 0),
    })
    return {
      name: DEMO_SITE.name,
      domain: DEMO_SITE.domain,
      last24h: sum(daily.slice(-1)),
      last7d: sum(daily.slice(-7)),
      last30d: sum(daily),
      daily,
      sources: [
        { label: 'instagram.com', count: 310 },
        { label: 'Direct or in-app', count: 142 },
        { label: 'google.com', count: 96 },
        { label: 'facebook.com', count: 41 },
      ],
      topPages: [
        { label: '/', count: 480 },
        { label: '/pricing', count: 151 },
        { label: '/contact', count: 88 },
      ],
      actions: [
        { label: 'quote-start', count: 64 },
        { label: 'quote-sent', count: 22 },
      ],
    }
  },
}

/**
 * Drive the seeded live "New lead welcome" workflow through the real engine for
 * the first few seed contacts, so the Automations runs panel opens onto genuine
 * execution history (each run really tags the contact + logs the first-touch
 * SMS). Dev-only; prod fires workflows on real trigger events instead.
 */
async function prerunWelcomeWorkflow(db: PgliteDatabase): Promise<void> {
  const locationId = 'loc_alex'
  const [workflow] = await db.query<{ id: string }>(
    "SELECT id FROM workflows WHERE location_id = $1 AND name = 'New lead welcome' LIMIT 1",
    [locationId],
  )
  if (!workflow) return
  const contacts = await db.query<{ id: string }>(
    'SELECT id FROM contacts WHERE location_id = $1 ORDER BY created_at LIMIT 3',
    [locationId],
  )
  for (const contact of contacts) {
    await runWorkflow(
      { db },
      { locationId, workflowId: workflow.id, contactId: contact.id, triggerType: 'contact_created' },
    )
  }
}

/** An open deal nobody has been in touch about, so Today and the board have one to show. */
async function addQuietDeal(db: PgliteDatabase): Promise<void> {
  await db.query(
    `INSERT INTO contacts (id, location_id, name, phones, created_at)
     VALUES ('dev_quiet','loc_alex','Morgan Bell','{+14045550161}', now() - interval '12 days')`,
  )
  await db.query(
    `INSERT INTO opportunities (id, location_id, pipeline_id, stage_id, contact_id, name, value_cents, created_at)
     SELECT 'dev_quiet','loc_alex', s.pipeline_id, s.id, 'dev_quiet', '17 Linden St', 1850000, now() - interval '12 days'
       FROM pipeline_stages s WHERE s.location_id = 'loc_alex' ORDER BY s.position LIMIT 1`,
  )
}

/** A teammate who looks after the quiet deal's contact, so Just me and My team show different work. No one can sign in as them. */
async function addTeammate(db: PgliteDatabase): Promise<void> {
  await db.query(
    "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('dev_al','al@example.test','Al Rivera','member','no sign-in')",
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('dev_al','loc_alex')")
  await db.query("UPDATE contacts SET owner_id = 'dev_al' WHERE id = 'dev_quiet'")
}

/** Alerts fill the bell here but never leave this machine, unless DEV_REAL_ALERTS=1 sends them to phones signed in here. */
const phones: PushSender =
  process.env.DEV_REAL_ALERTS === '1'
    ? (messages) => sendExpoPush(messages)
    : async (messages) => messages.map(() => ({ status: 'ok', id: 'dev' }))

async function main() {
  const pg = new PGlite() // in-memory; fresh on every boot
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)

  // Dev secrets so the env-backed resolveSecret() finds them by name.
  process.env.ALEX_ANTHROPIC_API_KEY ||= 'dev-stub-anthropic-key'
  process.env.ALEX_CHATWOOT_API_TOKEN ||= 'dev-stub-chatwoot-token'

  await seedDatabase(db)
  await prerunWelcomeWorkflow(db)
  await addQuietDeal(db)
  await addTeammate(db)
  for (const call of await db.query<{ id: string }>("SELECT id FROM calls WHERE location_id = 'loc_alex' AND transcript <> ''")) {
    await suggestFollowUp({ db, claude: devClaude }, { locationId: 'loc_alex', callId: call.id })
  }
  const notify: Notify = (alert) => handleNotify({ db, push: phones }, { alert })
  startWorkflowSweeper({ db, notify })
  startNotifySweeper([() => sendReminders({ db, push: phones }), () => sendSnoozed({ db, push: phones })])
  startNotifySweeper([() => publishDuePosts({ db, notify })])
  startNotifySweeper([() => prepareMeetings({ db, claude: devClaude })])

  const app = createApp({
    db,
    sessionSecret: 'dev-only-change-me',
    webhookSecret: 'dev-secret',
    secure: false,
    claude: devClaude,
    sendMessage: devSendMessage,
    campaignSenders: devCampaignSenders,
    siteStats: demoSiteStats,
    push: phones,
    // No pg-boss against pglite — run the dispatch in-process so triggers fire
    // right here. The sweeper above continues runs after their `wait` steps.
    dispatch: async (e) => {
      await dispatchWorkflowEvent({ db }, e)
      await handleNotify({ db, push: phones }, { event: e })
    },
    notify,
    // Production queues these jobs. Here they run right away.
    onCallWords: (call) => suggestFollowUp({ db, claude: devClaude }, call),
    onInbound: async (e) => {
      await handleAgentReply({ db, claude: devClaude, sendMessage: devSendMessage, notify }, e)
      await handleNotify({ db, push: phones }, { event: inboundMessageEvent(e) })
      await suggestFollowUp({ db, claude: devClaude }, { locationId: e.locationId, conversationId: e.conversationId, messageId: e.messageId })
    },
  })

  const port = 8790
  serve({ fetch: app.fetch, port })
  console.log(`openlevel DEV api (pglite, in-memory) listening on :${port}`)
  console.log('login: admin@acmecorp.com / openlevel')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})


