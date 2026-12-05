import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { Hono } from 'hono'
import type { AppEnv } from '../app-env'
import { PgliteDatabase } from '../db/pglite-database'
import { type WorkflowEvent, dispatchWorkflowEvent } from '../jobs/workflow-dispatcher'
import { buildAgentTools } from '../lib/agent-tools'
import { ContactsRepo } from '../repos/contacts-repo'
import { FormsRepo } from '../repos/forms-repo'
import { FunnelStepsRepo } from '../repos/funnel-steps-repo'
import { FunnelsRepo } from '../repos/funnels-repo'
import { SurveysRepo } from '../repos/surveys-repo'
import { TagsRepo } from '../repos/tags-repo'
import { WorkflowActionsRepo } from '../repos/workflow-actions-repo'
import { WorkflowsRepo } from '../repos/workflows-repo'
import { createApp } from '../index'
import { createSession } from '../lib/session'
import { SESSION_COOKIE } from '../middleware/auth'
import { assistantRoute } from './assistant'
import { contactsRoute } from './contacts'
import { federationRoute } from './federation'
import { publicFormsRoute } from './public-forms'
import { publicFunnelsRoute } from './public-funnels'
import { publicSurveysRoute } from './public-surveys'
import { workflowsRoute } from './workflows'

// Rules 13 to 16 in workflows/automation-start/CONTEXT.md: a "Tag added" automation names its
// tag, and adding that tag to a contact who doesn't have it starts the automation once,
// keyed by the saved tag add, however the tag was added.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const LOC = 'loc_test'
const TOKEN = 'test-federation-token'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test')", [LOC])

  // A live "Tag added: seller" automation that marks whoever it runs for.
  const live = async (tag: string, mark: string) => {
    const wf = await new WorkflowsRepo(db, LOC).create({ name: mark, triggerType: 'tag_added', triggerConfig: { tag } })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: mark } }])
    return wf
  }
  const seller = await live('seller', 'seller-welcomed')
  await live('buyer', 'buyer-welcomed')

  const events: WorkflowEvent[] = []
  const dispatch = async (e: WorkflowEvent) => {
    events.push(e)
    await dispatchWorkflowEvent({ db }, e)
  }

  const app = new Hono<AppEnv>()
  app.use('/loc/*', async (c, next) => {
    c.set('operatorId', 'op1')
    c.set('locationId', LOC)
    await next()
  })
  app.route('/loc/contacts', contactsRoute({ db, dispatch }))
  app.route('/loc/workflows', workflowsRoute({ db }))
  app.route('/loc/assistant', assistantRoute({ db, dispatch }))
  app.route('/', federationRoute({ db, federationServiceToken: TOKEN, dispatch }))
  const olivia = await new ContactsRepo(db, LOC).upsertByMatch({ name: 'Olivia Reed', phone: '+15125550148' }, 'manual')
  return { db, app, events, seller, olivia }
}

const send = (app: Hono<AppEnv>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const runs = (db: PgliteDatabase) =>
  db.query<{ workflow_id: string; trigger_type: string; contact_id: string | null; event_key: string | null }>(
    "SELECT workflow_id, trigger_type, contact_id, event_key FROM workflow_runs WHERE trigger_type = 'tag_added' ORDER BY started_at",
  )

const adds = (db: PgliteDatabase) =>
  db.query<{ id: string; contact_id: string; tag: string; source: string }>(
    'SELECT id, contact_id, tag, source FROM contact_tag_adds ORDER BY created_at',
  )

const tagsOf = async (db: PgliteDatabase, id: string) =>
  (await db.query<{ tags: string[] }>('SELECT tags FROM contacts WHERE id=$1', [id]))[0]?.tags ?? []

describe('rule 13: a "Tag added" automation names its tag', () => {
  test('making one without a tag is refused', async () => {
    const { app } = await setup()
    for (const triggerConfig of [undefined, {}, { tag: '' }, { tag: '   ' }, { tag: 7 }]) {
      const res = await send(app, 'POST', '/loc/workflows', { name: 'No tag', triggerType: 'tag_added', triggerConfig })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBe('Pick the tag that starts this automation.')
    }
  })

  test('the tag is saved trimmed', async () => {
    const { app } = await setup()
    const res = await send(app, 'POST', '/loc/workflows', {
      name: 'Sellers',
      triggerType: 'tag_added',
      triggerConfig: { tag: '  seller  ' },
    })
    expect(res.status).toBe(201)
    const { workflow } = (await res.json()) as { workflow: { trigger_config: { tag: string } } }
    expect(workflow.trigger_config).toEqual({ tag: 'seller' })
  })

  test('switching an automation to "Tag added", or clearing its tag, needs a tag', async () => {
    const { app, seller } = await setup()
    const made = await send(app, 'POST', '/loc/workflows', { name: 'New ones', triggerType: 'contact_created' })
    const { workflow } = (await made.json()) as { workflow: { id: string } }
    const sw = await send(app, 'PATCH', `/loc/workflows/${workflow.id}`, { triggerType: 'tag_added' })
    expect(sw.status).toBe(400)
    const clear = await send(app, 'PATCH', `/loc/workflows/${seller.id}`, { triggerConfig: { tag: ' ' } })
    expect(clear.status).toBe(400)
    const ok = await send(app, 'PATCH', `/loc/workflows/${workflow.id}`, {
      triggerType: 'tag_added',
      triggerConfig: { tag: 'buyer' },
    })
    expect(ok.status).toBe(200)
  })
})

describe('rule 14: adding the tag starts its automations once', () => {
  test('a tag added on the contact page starts only that tag\'s automation, keyed by the tag add', async () => {
    const { db, app, olivia, seller } = await setup()
    const res = await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' })
    expect(res.status).toBe(200)

    const [add] = await adds(db)
    expect(add).toMatchObject({ contact_id: olivia.id, tag: 'seller', source: 'manual' })
    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      workflow_id: seller.id,
      contact_id: olivia.id,
      event_key: `tag_added:tag_add:${add?.id}`,
    })
    expect(await tagsOf(db, olivia.id)).toEqual(['seller', 'seller-welcomed'])
  })

  test('adding a tag the contact already has starts nothing', async () => {
    const { db, app, olivia } = await setup()
    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' })
    const again = await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' })
    expect(again.status).toBe(200)
    expect(await adds(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
  })

  test('the same tag added twice at once starts the automation once', async () => {
    const { db, app, olivia } = await setup()
    const both = await Promise.all([
      send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' }),
      send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' }),
    ])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(await adds(db)).toHaveLength(1)
    expect(await runs(db)).toHaveLength(1)
    expect((await tagsOf(db, olivia.id)).filter((t) => t === 'seller')).toHaveLength(1)
  })

  test('removing the tag and adding it again starts the automation again', async () => {
    const { db, app, olivia } = await setup()
    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' })
    await send(app, 'DELETE', `/loc/contacts/${olivia.id}/tags/seller`)
    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' })
    const two = await adds(db)
    expect(two).toHaveLength(2)
    const all = await runs(db)
    expect(all.map((r) => r.event_key)).toEqual(two.map((a) => `tag_added:tag_add:${a.id}`))
  })

  test('a tag no automation names, a draft automation, and another location start nothing', async () => {
    const { db, app, olivia } = await setup()
    const draft = await new WorkflowsRepo(db, LOC).create({ name: 'Draft', triggerType: 'tag_added', triggerConfig: { tag: 'renter' } })
    await new WorkflowActionsRepo(db, LOC).replaceAll(draft.id, [{ type: 'add_tag', config: { tag: 'x' } }])
    await db.query("INSERT INTO locations (id, name, slug) VALUES ('loc_other','Other','other')")
    const other = await new WorkflowsRepo(db, 'loc_other').create({ name: 'Theirs', triggerType: 'tag_added', triggerConfig: { tag: 'vip' } })
    await new WorkflowsRepo(db, 'loc_other').update(other.id, { status: 'live' })

    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'renter' })
    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'vip' })
    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'Seller' })
    expect(await adds(db)).toHaveLength(3)
    expect(await runs(db)).toHaveLength(0)
  })

  test('a tag for a contact in another location is refused and starts nothing', async () => {
    const { db, app } = await setup()
    await db.query("INSERT INTO locations (id, name, slug) VALUES ('loc_other','Other','other')")
    const theirs = await new ContactsRepo(db, 'loc_other').upsertByMatch({ name: 'Not Here', phone: '+15125550111' }, 'manual')
    const res = await send(app, 'POST', `/loc/contacts/${theirs.id}/tags`, { tag: 'seller' })
    expect(res.status).toBe(404)
    expect(await adds(db)).toHaveLength(0)
    expect(await runs(db)).toHaveLength(0)
  })

  test('a redelivered tag event starts nothing new', async () => {
    const { db, app, events, olivia } = await setup()
    await send(app, 'POST', `/loc/contacts/${olivia.id}/tags`, { tag: 'seller' })
    const first = events.find((e) => e.triggerType === 'tag_added')
    if (!first) throw new Error('no tag event')
    await dispatchWorkflowEvent({ db }, first)
    expect(await runs(db)).toHaveLength(1)
  })
})

describe('rule 15: every way a person or AI adds a tag starts the same automations', () => {
  test('the AI conversation agent adding the tag starts the automation once', async () => {
    const { db, olivia, events } = await setup()
    const dispatch = async (e: WorkflowEvent) => {
      events.push(e)
      await dispatchWorkflowEvent({ db }, e)
    }
    const tools = buildAgentTools({ db, locationId: LOC, contactId: olivia.id, allowWrites: true, now: () => new Date(), dispatch })
    const first = await tools.dispatch({ id: 't1', name: 'add_tag', input: { tag: ' seller ' } })
    const second = await tools.dispatch({ id: 't2', name: 'add_tag', input: { tag: 'seller' } })
    expect(first.isError).toBeFalsy()
    expect(second.isError).toBeFalsy()
    expect((await adds(db)).map((a) => a.source)).toEqual(['agent'])
    expect(await runs(db)).toHaveLength(1)
  })

  test('a tag the assistant proposed starts the automation only once a person confirms it', async () => {
    const { db, app, olivia } = await setup()
    const proposal = { verb: 'tag_contact', params: { contactId: olivia.id, tag: 'seller' } }
    expect(await runs(db)).toHaveLength(0)
    const res = await send(app, 'POST', '/loc/assistant/confirm', proposal)
    expect(res.status).toBe(200)
    expect((await adds(db)).map((a) => a.source)).toEqual(['assistant'])
    expect(await runs(db)).toHaveLength(1)
    const again = await send(app, 'POST', '/loc/assistant/confirm', proposal)
    expect(again.status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a tag confirmed through the hub starts the automation once', async () => {
    const { db, app, olivia } = await setup()
    const res = await send(
      app,
      'POST',
      '/federation/confirm',
      { verb: 'tag_contact', params: { contactId: olivia.id, tag: 'seller' } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(res.status).toBe(200)
    expect(await runs(db)).toHaveLength(1)
  })

  test('a form that tags its leads starts the automation once per contact', async () => {
    const { db, events } = await setup()
    await new FormsRepo(db, LOC).create({
      name: 'Sell your home',
      slug: 'sell',
      status: 'published',
      content: {
        headline: 'Sell your home',
        tag: 'seller',
        fields: [
          { name: 'full_name', label: 'Full name', type: 'text', required: true },
          { name: 'phone', label: 'Phone', type: 'tel', required: true },
        ],
      },
    })
    const dispatch = async (e: WorkflowEvent) => {
      events.push(e)
      await dispatchWorkflowEvent({ db }, e)
    }
    const site = new Hono<AppEnv>()
    site.route('/', publicFormsRoute({ db, dispatch }))
    const submit = () =>
      send(site, 'POST', `/${LOC}/sell/submit`, { values: { full_name: 'Sam Price', phone: '+15125550190' } })
    expect((await submit()).status).toBe(200)
    expect((await submit()).status).toBe(200)
    const made = await adds(db)
    expect(made.map((a) => a.source)).toEqual(['form:sell'])
    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]?.contact_id).toBe(made[0]?.contact_id)
  })

  test('a funnel page that tags its leads starts the automation once per contact', async () => {
    const { db, events } = await setup()
    const funnel = await new FunnelsRepo(db, LOC).create({ name: 'Sell fast', slug: 'sell-fast', status: 'published' })
    await new FunnelStepsRepo(db, LOC).create({
      funnelId: funnel.id,
      name: 'Opt-in',
      type: 'opt_in',
      path: 'get-offer',
      position: 0,
      content: {
        headline: 'Get your cash offer',
        tag: 'seller',
        fields: [
          { name: 'full_name', label: 'Full name', type: 'text', required: true },
          { name: 'phone', label: 'Phone', type: 'tel', required: true },
        ],
      },
    })
    const dispatch = async (e: WorkflowEvent) => {
      events.push(e)
      await dispatchWorkflowEvent({ db }, e)
    }
    const site = new Hono<AppEnv>()
    site.route('/', publicFunnelsRoute({ db, dispatch }))
    const submit = () =>
      send(site, 'POST', `/${LOC}/sell-fast/get-offer/submit`, {
        values: { full_name: 'Sam Price', phone: '+15125550190' },
      })
    expect((await submit()).status).toBe(200)
    expect((await submit()).status).toBe(200)
    const made = await adds(db)
    expect(made.map((a) => a.source)).toEqual(['funnel:sell-fast'])
    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]?.contact_id).toBe(made[0]?.contact_id)
  })

  test('a survey that tags its leads starts the automation once per contact', async () => {
    const { db, events } = await setup()
    await new SurveysRepo(db, LOC).create({
      name: 'Seller intake',
      slug: 'seller-intake',
      status: 'published',
      content: {
        headline: 'Tell us about your property',
        tag: 'seller',
        steps: [
          {
            id: 's1',
            title: 'About you',
            fields: [
              { name: 'full_name', label: 'Full name', type: 'text', required: true },
              { name: 'phone', label: 'Phone', type: 'tel', required: true },
            ],
          },
        ],
      },
    })
    const dispatch = async (e: WorkflowEvent) => {
      events.push(e)
      await dispatchWorkflowEvent({ db }, e)
    }
    const site = new Hono<AppEnv>()
    site.route('/', publicSurveysRoute({ db, dispatch }))
    const submit = () =>
      send(site, 'POST', `/${LOC}/seller-intake/submit`, { values: { full_name: 'Sam Price', phone: '+15125550190' } })
    expect((await submit()).status).toBe(200)
    expect((await submit()).status).toBe(200)
    const made = await adds(db)
    expect(made.map((a) => a.source)).toEqual(['survey:seller-intake'])
    const all = await runs(db)
    expect(all).toHaveLength(1)
    expect(all[0]?.contact_id).toBe(made[0]?.contact_id)
  })

})

describe('rule 16: renaming a tag, or an automation step adding one, starts nothing', () => {
  test('renaming a tag in settings starts nothing', async () => {
    const { db, olivia } = await setup()
    await new ContactsRepo(db, LOC).addTag(olivia.id, 'lead')
    await new TagsRepo(db, LOC).rename('lead', 'seller')
    expect(await tagsOf(db, olivia.id)).toContain('seller')
    expect(await runs(db)).toHaveLength(0)
  })

  test('an automation step adding the tag starts nothing', async () => {
    const { db, olivia } = await setup()
    const wf = await new WorkflowsRepo(db, LOC).create({ name: 'Tagger', triggerType: 'contact_created' })
    await new WorkflowsRepo(db, LOC).update(wf.id, { status: 'live' })
    await new WorkflowActionsRepo(db, LOC).replaceAll(wf.id, [{ type: 'add_tag', config: { tag: 'seller' } }])
    await dispatchWorkflowEvent(
      { db },
      { locationId: LOC, triggerType: 'contact_created', contactId: olivia.id, eventKey: `contact_created:contact:${olivia.id}` },
    )
    expect(await tagsOf(db, olivia.id)).toContain('seller')
    expect(await runs(db)).toHaveLength(0)
  })
})

describe('the whole app hands the tag routes the automation starter', () => {
  test('tagging on the contact page and confirming in the web app or the hub each send the tag event', async () => {
    const { db, olivia } = await setup()
    await db.query(
      "INSERT INTO operators (id, email, name, role, password_hash) VALUES ('op1','op1@example.test','Op','owner','x')",
    )
    await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('op1',$1)", [LOC])
    const sent: WorkflowEvent[] = []
    const dispatch = async (e: WorkflowEvent) => {
      sent.push(e)
    }
    const app = createApp({
      db,
      sessionSecret: 'test-session',
      webhookSecret: 'test-webhook',
      secure: false,
      dispatch,
      federationServiceToken: TOKEN,
    })
    const cookie = `${SESSION_COOKIE}=${createSession({ operatorId: 'op1' }, 'test-session')}`

    const page = await send(app, 'POST', `/api/loc/${LOC}/contacts/${olivia.id}/tags`, { tag: 'seller' }, { cookie })
    expect(page.status).toBe(200)
    const web = await send(
      app,
      'POST',
      `/api/loc/${LOC}/assistant/confirm`,
      { verb: 'tag_contact', params: { contactId: olivia.id, tag: 'buyer' } },
      { cookie },
    )
    expect(web.status).toBe(200)
    const hub = await send(
      app,
      'POST',
      '/federation/confirm',
      { verb: 'tag_contact', params: { contactId: olivia.id, tag: 'renter' } },
      { authorization: `Bearer ${TOKEN}`, 'x-federation-tenant': LOC },
    )
    expect(hub.status).toBe(200)
    expect(sent.map((e) => [e.triggerType, e.tag])).toEqual([
      ['tag_added', 'seller'],
      ['tag_added', 'buyer'],
      ['tag_added', 'renter'],
    ])
  })
})
