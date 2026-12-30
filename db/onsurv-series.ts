/**
 * Onsurv welcome series and coach emails, moved into OpenLevel (location loc_onsurv).
 * Run inside the api container: tsx db/onsurv-series.ts <command> [flags]
 *   seed      [--apply]                      the two automations (left as drafts), the proof automation, two custom values
 *   backfill  --manifest FILE [--apply]      put people already mid-series into the right step, so nobody gets a repeat
 * Every command is a dry run unless --apply is given. The words come word for word from onsurv-series.json
 * (made from the site's own templates). Nothing here sends mail or turns anything on.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { nanoid } from 'nanoid'
import { PgDatabase, type Database } from '../server/db/database'
import { createPool } from '../server/db/pool'
import { ContactsRepo } from '../server/repos/contacts-repo'
import { CustomValuesRepo } from '../server/repos/custom-values-repo'
import { WorkflowActionsRepo } from '../server/repos/workflow-actions-repo'
import { WorkflowsRepo } from '../server/repos/workflows-repo'
import { WorkflowRunsRepo } from '../server/repos/workflow-runs-repo'

const LOC = 'loc_onsurv'
const GAPS: Record<string, number[]> = { welcome: [0, 2, 2, 2], coach: [0, ...Array(29).fill(1)] }
const TRIGGER: Record<string, string> = { welcome: 'drip-welcome', coach: 'drip-coach' }
const NAMES: Record<string, string> = { welcome: 'Onsurv welcome series', coach: 'Onsurv daily coach' }
const EXIT: Record<string, string | undefined> = { welcome: 'ebook-buyer', coach: undefined }
const PROOF_TAG = 'drip-proof'
const AZ_OFFSET_HOURS = 7 // Arizona has no daylight saving: 8am there is 15:00 UTC

type Step = { subject: string; body: string; html: string }
const series = JSON.parse(readFileSync(new URL('./onsurv-series.json', import.meta.url), 'utf8')) as {
  welcome: Step[]
  coach: Step[]
  _price: { open_subject: string; open_line_template: string; open_example: string }
}

const email = (s: Step) => ({ type: 'send_email' as const, config: { subject: s.subject, body: s.body, html: s.html } })
const wait = (days: number) => ({ type: 'wait' as const, config: { days } })

/** wait 1 day, email 1, wait <gap>, email 2, ...: email j sits at position 2j-1. */
function actionsFor(name: 'welcome' | 'coach') {
  const out: ReturnType<typeof email | typeof wait>[] = []
  series[name].forEach((s, i) => {
    out.push(wait(i === 0 ? 1 : GAPS[name]![i]!), email(s))
  })
  return out
}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL required')
  const pool = createPool(url)
  const db = new PgDatabase(pool)
  try {
    if (args[0] === 'seed') await seed(db, apply)
    else if (args[0] === 'backfill') {
      const file = args[args.indexOf('--manifest') + 1]
      if (!args.includes('--manifest') || !file) throw new Error('--manifest FILE required')
      const { people } = JSON.parse(readFileSync(file, 'utf8')) as { people: Person[] }
      await backfill(db, people, apply)
    } else throw new Error('usage: seed | backfill --manifest FILE [--apply]')
  } finally {
    await pool.end()
  }
}

async function ensureWorkflow(db: Database, LOC: string, apply: boolean, name: string, tag: string, actions: unknown[], stopOnTag?: string) {
  const repo = new WorkflowsRepo(db, LOC)
  const found = (await repo.list()).find((w) => w.name === name)
  const triggerConfig = { tag, ...(stopOnTag ? { stopOnTag } : {}) }
  if (found) {
    console.log(`  exists: ${name} (${found.status}); words ${apply ? 'refreshed' : 'would be refreshed'}`)
    if (apply) await new WorkflowActionsRepo(db, LOC).replaceAll(found.id, actions as never)
    return found.id
  }
  console.log(`  ${apply ? 'creating' : 'would create'}: ${name} as a draft, ${actions.length} steps`)
  if (!apply) return null
  const w = await repo.create({ name, triggerType: 'tag_added', triggerConfig })
  await new WorkflowActionsRepo(db, LOC).replaceAll(w.id, actions as never)
  return w.id
}

export async function seed(db: Database, apply: boolean, loc = LOC) {
  console.log(apply ? 'SEED (applying)' : 'SEED (dry run)')
  const values = new CustomValuesRepo(db, loc)
  const p = series._price
  for (const [name, value] of [
    ['kit price subject', p.open_subject],
    ['kit price line', p.open_example],
  ] as const) {
    const have = (await values.list()).find((v) => v.name === name)
    console.log(`  custom value "${name}": ${have ? 'exists, left as is' : apply ? 'creating' : 'would create'}`)
    if (!have && apply) await values.create({ name, value })
  }
  for (const s of ['welcome', 'coach'] as const) {
    await ensureWorkflow(db, loc, apply, NAMES[s]!, TRIGGER[s]!, actionsFor(s), EXIT[s])
  }
  // The proof: welcome email 1 only, started by a tag only the test contact is given. Turned live only for the proof.
  await ensureWorkflow(db, loc, apply, 'Onsurv email proof (test contact only)', PROOF_TAG, [email(series.welcome[0]!)])
}

export interface Person {
  series: 'welcome' | 'coach'
  email: string
  name: string
  state: string
  last_step: number
  last_sent_day: string
  start_day: string
}

const DRIP_LEN: Record<string, number> = { welcome: 4, coach: 30 }

export async function backfill(db: Database, people: Person[], apply: boolean, now = Date.now(), loc = LOC) {
  const workflows = await new WorkflowsRepo(db, loc).list()
  const contacts = new ContactsRepo(db, loc)
  const runs = new WorkflowRunsRepo(db, loc)
  const tally: Record<string, number> = {}
  const bump = (k: string) => (tally[k] = (tally[k] ?? 0) + 1)
  console.log(apply ? 'BACKFILL (applying)' : 'BACKFILL (dry run)')
  // Check every row before writing anything, so one bad row cannot stop the run halfway.
  for (const p of people) {
    if (p.state !== 'active') continue
    const max = DRIP_LEN[p.series]
    if (!max) throw new Error(`unknown series for ${p.email}`)
    if (!Number.isInteger(p.last_step) || p.last_step < 0 || p.last_step + 1 > max) throw new Error(`bad last_step ${p.last_step} for ${p.email}`)
    const day = p.last_step === 0 ? p.start_day : p.last_sent_day
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new Error(`bad date for ${p.email}`)
  }
  for (const p of people) {
    if (p.state !== 'active') {
      bump(`${p.series}: left out (${p.state})`)
      continue
    }
    const wf = workflows.find((w) => w.name === NAMES[p.series])
    if (!wf) throw new Error(`${NAMES[p.series]} not seeded yet`)
    const next = p.last_step + 1 // the email this person is due
    const gap = GAPS[p.series]![next - 1]!
    const dueDay = p.last_step === 0 ? p.start_day : addDays(p.last_sent_day, gap)
    const dueAt = Math.max(now, Date.parse(`${dueDay}T00:00:00Z`) + AZ_OFFSET_HOURS * 3600e3 + 8 * 3600e3)
    const position = 2 * next - 1
    const existing = (await contacts.search(p.email, 5)).find((c) => c.emails.includes(p.email.toLowerCase()))
    bump(`${p.series}: next email ${next}, ${existing ? 'contact exists' : 'contact new'}`)
    if (!apply) continue
    const contact = existing ?? (await contacts.upsertByMatch({ name: p.name || undefined, email: p.email }, 'onsurv-drip-backfill'))
    await contacts.addTag(contact.id, TRIGGER[p.series]!, 'onsurv-drip-backfill') // repo call: starts nothing by itself
    const run = await runs.create({
      workflowId: wf.id,
      contactId: contact.id,
      triggerType: 'tag_added',
      actions: actionsFor(p.series).map(({ type, config }) => ({ type, config })),
      requiresLive: true,
      eventKey: `backfill:${p.series}:${contact.id}`,
      token: nanoid(),
      claimExpiresAt: new Date(now + 3600e3), // held, so no sweep can take it before it is moved to its step
    })
    if (!run) bump(`${p.series}: already backfilled (skipped)`)
    {
      // Also repairs a run an earlier crashed attempt left at step 0.
      await db.query(
        `UPDATE workflow_runs SET status='waiting', next_position=$3, resume_at=$4::timestamptz, claim_token=NULL, claim_expires_at=NULL, attempts=0
         WHERE location_id=$1 AND event_key=$2 AND next_position=0`,
        [loc, `backfill:${p.series}:${contact.id}`, position, new Date(dueAt).toISOString()],
      )
    }
  }
  for (const k of Object.keys(tally).sort()) console.log(`  ${k}: ${tally[k]}`)
  return tally
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
