import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { backfill, type Person, seed } from '../../db/onsurv-series'
import type { EmailMessage } from '../lib/sending/provider'
import { openTestShop } from '../notifications/test-shop'
import { resumeDueRuns } from './workflow-runner'

// The Onsurv series moved into OpenLevel: seeded as drafts, people mid-series put at the right step, nobody repeated.
// Real SQL and a stand-in email provider; made-up addresses. Nothing here reaches a network.

beforeEach(() => void vi.stubGlobal('fetch', () => Promise.reject(new Error('network is blocked in tests'))))
afterEach(() => vi.unstubAllGlobals())
vi.spyOn(console, 'log').mockImplementation(() => {})

const NOW = Date.parse('2026-12-30T16:00:00Z') // 9am in Arizona
const person = (over: Partial<Person>): Person => ({
  series: 'welcome', email: 'a@example.test', name: 'Ann', state: 'active', last_step: 0, last_sent_day: '', start_day: '2026-12-30', ...over,
})
const PEOPLE: Person[] = [
  person({ email: 'new@example.test', last_step: 0, start_day: '2026-12-31' }),
  person({ email: 'two@example.test', last_step: 2, last_sent_day: '2026-12-28' }), // email 3 due 12-30
  person({ email: 'one@example.test', last_step: 1, last_sent_day: '2026-12-29' }), // email 2 due 12-31
  person({ email: 'coach@example.test', series: 'coach', last_step: 3, last_sent_day: '2026-12-29' }), // email 4 due 12-30
  person({ email: 'out@example.test', state: 'excluded' }),
]

async function ready() {
  const { db } = await openTestShop()
  await db.query('UPDATE locations SET settings = $1 WHERE id = $2', [
    JSON.stringify({ sending: { postalAddress: '1 Example Way, Phoenix, AZ 85001' }, automationSending: { on: true } }), 'shop',
  ])
  await seed(db, true, 'shop')
  return db
}

test('a dry run changes nothing and says what it would do', async () => {
  const { db } = await openTestShop()
  await seed(db, false, 'shop')
  expect(await db.query('SELECT 1 FROM workflows')).toHaveLength(0)
  await seed(db, true, 'shop')
  const tally = await backfill(db, PEOPLE, false, NOW, 'shop')
  expect(await db.query('SELECT 1 FROM workflow_runs')).toHaveLength(0)
  expect(await db.query('SELECT 1 FROM contacts')).toHaveLength(0)
  expect(tally['welcome: next email 3, contact new']).toBe(1)
  expect(tally['welcome: left out (excluded)']).toBe(1)
})

test('seeded automations are drafts carrying the site words and html word for word', async () => {
  const db = await ready()
  const flows = await db.query<{ name: string; status: string; trigger_config: Record<string, unknown> }>('SELECT name, status, trigger_config FROM workflows ORDER BY name')
  expect(flows.map((f) => [f.name, f.status])).toEqual([
    ['Onsurv daily coach', 'draft'], ['Onsurv email proof (test contact only)', 'draft'], ['Onsurv welcome series', 'draft'],
  ])
  expect(flows.find((f) => f.name === 'Onsurv welcome series')!.trigger_config).toEqual({ tag: 'drip-welcome', stopOnTag: 'ebook-buyer' })
  const counts = await db.query<{ name: string; n: string }>('SELECT w.name, count(*) n FROM workflow_actions a JOIN workflows w ON w.id=a.workflow_id GROUP BY w.name')
  expect(Object.fromEntries(counts.map((c) => [c.name, Number(c.n)]))).toMatchObject({ 'Onsurv welcome series': 8, 'Onsurv daily coach': 60 })
  const html = await db.query<{ h: string }>(`SELECT config->>'html' h FROM workflow_actions WHERE type='send_email' LIMIT 1`)
  expect(html[0]!.h).toContain('{{unsubscribe_url}}')
})

test('people land on the right step, a draft sends nothing, and going live sends each person only what they are owed', async () => {
  const db = await ready()
  await backfill(db, PEOPLE, true, NOW, 'shop')
  const rows = await db.query<{ email: string; next_position: number; resume_at: string }>(
    `SELECT c.emails[1] email, r.next_position, r.resume_at FROM workflow_runs r JOIN contacts c ON c.id=r.contact_id ORDER BY 1`,
  )
  expect(rows.map((r) => [r.email, r.next_position])).toEqual([
    ['coach@example.test', 7], ['new@example.test', 1], ['one@example.test', 3], ['two@example.test', 5],
  ])
  // draft: nothing goes
  const emails: EmailMessage[] = []
  const deps = (now: Date) => ({
    db, now: () => now, publicOrigin: 'https://app.example.test',
    resolveEmail: async () => ({ ok: true as const, sender: { name: 'fake', sendEmail: async (m: EmailMessage) => (emails.push(m), { externalId: `e${emails.length}`, provider: 'fake' }) } }),
  })
  await resumeDueRuns(deps(new Date(NOW + 3600e3)))
  expect(emails).toHaveLength(0)
  await db.query(`UPDATE workflows SET status='live' WHERE name IN ('Onsurv welcome series','Onsurv daily coach')`)
  await resumeDueRuns(deps(new Date(NOW + 3600e3)))
  const sent = emails.map((m) => [m.to, m.subject])
  expect(sent.map((s) => s[0]).sort()).toEqual(['coach@example.test', 'two@example.test'])
  expect(emails.every((m) => typeof m.html === 'string' && m.html.includes('Bryan Alva'))).toBe(true)
  // a second sweep and a second backfill send and create nothing more
  await resumeDueRuns(deps(new Date(NOW + 7200e3)))
  await backfill(db, PEOPLE, true, NOW, 'shop')
  expect(await db.query('SELECT 1 FROM workflow_runs')).toHaveLength(4)
  expect(emails).toHaveLength(2)
})

test('a bad row stops the backfill before anything is written', async () => {
  const db = await ready()
  await expect(backfill(db, [person({ email: 'ok@example.test' }), person({ email: 'bad@example.test', last_step: 4 })], true, NOW, 'shop')).rejects.toThrow(/bad last_step/)
  expect(await db.query('SELECT 1 FROM workflow_runs')).toHaveLength(0)
  expect(await db.query('SELECT 1 FROM contacts')).toHaveLength(0)
})

test('html merge values cannot break out of an attribute', async () => {
  const { renderHtmlTemplate } = await import('../lib/merge-fields')
  expect(renderHtmlTemplate('<a title="{{first_name}}">x</a>', { name: 'a" onmouseover="x' } as never, {}, '')).not.toContain('" onmouseover')
})
