import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { OpenLevelClient, configFromEnv, matchContacts } from './client.mjs'
import { buildServer } from './server.mjs'

const dir = mkdtempSync(join(tmpdir(), 'olmcp-'))
const pwFile = join(dir, 'pw')
writeFileSync(pwFile, 'secret-pass\n')

// A fake OpenLevel API that records every call.
function fakeApi(routes = {}) {
  const calls = []
  let logins = 0
  let expireNext = false
  const fetchImpl = async (url, init = {}) => {
    const path = url.replace('http://ol.test', '')
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method, path, body, auth: init.headers?.authorization })
    const reply = (status, json) => ({ ok: status < 400, status, json: async () => json })
    if (path === '/api/auth/login') {
      logins++
      return body.password === 'secret-pass' ? reply(200, { ok: true, token: `t${logins}` }) : reply(401, { error: 'bad' })
    }
    if (expireNext) {
      expireNext = false
      return reply(401, { error: 'expired' })
    }
    const handler = routes[`${init.method} ${path}`]
    return handler ? reply(200, handler(body)) : reply(404, { error: 'not found' })
  }
  return { fetchImpl, calls, logins: () => logins, expire: () => (expireNext = true) }
}

async function connect(api) {
  const client = new OpenLevelClient({ url: 'http://ol.test', email: 'a@b.c', passwordFile: pwFile, fetchImpl: api.fetchImpl })
  const server = buildServer(client)
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  const mcp = new Client({ name: 't', version: '0' })
  await mcp.connect(b)
  return mcp
}
const parse = (r) => JSON.parse(r.content[0].text)

test('configFromEnv names every missing setting', () => {
  assert.throws(() => configFromEnv({}), /OPENLEVEL_URL, OPENLEVEL_EMAIL, OPENLEVEL_PASSWORD_FILE/)
  assert.deepEqual(configFromEnv({ OPENLEVEL_URL: 'http://x/', OPENLEVEL_EMAIL: 'e', OPENLEVEL_PASSWORD_FILE: 'p' }), {
    url: 'http://x',
    email: 'e',
    passwordFile: 'p',
  })
})

test('no tool can delete or send', async () => {
  const mcp = await connect(fakeApi())
  const { tools } = await mcp.listTools()
  const names = tools.map((t) => t.name)
  assert.ok(names.includes('search_contacts') && names.includes('create_pipeline'))
  for (const n of names) assert.doesNotMatch(n, /delete|archive|send|message|sms|email_out/)
})

test('calling every tool never reaches a delete, archive or send route', async () => {
  const samples = {
    location: 'l', contactId: 'c1', taskId: 't1', opportunityId: 'o1', pipelineId: 'p1', stageId: 's1',
    name: 'N', body: 'B', tag: 'vip', key: 'k', value: 'v', title: 'T', stages: ['A', 'B'],
  }
  const api = fakeApi({
    'POST /api/loc/l/pipelines': () => ({ pipeline: { id: 'p1', stages: [{ id: 's0' }] } }),
    'PATCH /api/loc/l/pipelines/stages/s0': () => ({ ok: true }),
    'POST /api/loc/l/pipelines/p1/stages': () => ({ ok: true }),
  })
  const mcp = await connect(api)
  const { tools } = await mcp.listTools()
  for (const t of tools) {
    const args = Object.fromEntries((t.inputSchema.required ?? []).map((k) => [k, samples[k]]))
    if (t.name === 'create_contact') args.name = 'N'
    if (t.name === 'update_task') args.completed = true
    if (t.name === 'update_opportunity') args.stageId = 's1'
    const before = api.calls.length
    await mcp.callTool({ name: t.name, arguments: args })
    assert.ok(api.calls.length > before, `${t.name} made no request, so this test did not cover it`)
  }
  const sent = api.calls.map((c) => `${c.method} ${c.path}`)
  for (const s of sent) assert.doesNotMatch(s, /archive|conversations|messages|send|bulk|workflows/)
  // The one DELETE takes a tag off a contact; the contact itself stays.
  assert.deepEqual(sent.filter((s) => s.startsWith('DELETE')), ['DELETE /api/loc/l/contacts/c1/tags/vip'])
})

test('logs in once, reuses the token, and logs in again after a 401', async () => {
  const api = fakeApi({ 'GET /api/locations': () => ({ locations: [{ id: 'loc_a' }] }) })
  const mcp = await connect(api)
  assert.deepEqual(parse(await mcp.callTool({ name: 'list_locations', arguments: {} })), { locations: [{ id: 'loc_a' }] })
  await mcp.callTool({ name: 'list_locations', arguments: {} })
  assert.equal(api.logins(), 1)
  api.expire()
  const r = await mcp.callTool({ name: 'list_locations', arguments: {} })
  assert.ok(!r.isError)
  assert.equal(api.logins(), 2)
  assert.equal(api.calls.at(-1).auth, 'Bearer t2')
})

test('a wrong password comes back as a tool error, never the password', async () => {
  writeFileSync(join(dir, 'bad'), 'nope')
  const api = fakeApi()
  const client = new OpenLevelClient({ url: 'http://ol.test', email: 'a@b.c', passwordFile: join(dir, 'bad'), fetchImpl: api.fetchImpl })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await buildServer(client).connect(a)
  const mcp = new Client({ name: 't', version: '0' })
  await mcp.connect(b)
  const r = await mcp.callTool({ name: 'list_locations', arguments: {} })
  assert.equal(r.isError, true)
  assert.match(r.content[0].text, /login failed \(401/)
  assert.doesNotMatch(r.content[0].text, /nope/)
})

test('search_contacts matches name, email, phone digits and tag', async () => {
  const contacts = [
    { id: 'c1', name: 'Dana Smith', emails: ['dana@x.com'], phones: ['+1 (602) 555-1234'], tags: ['beta-tester'] },
    { id: 'c2', name: 'Sam Lee', emails: [], phones: [], tags: [] },
  ]
  assert.deepEqual(matchContacts(contacts, 'DANA@').map((c) => c.id), ['c1'])
  assert.deepEqual(matchContacts(contacts, '5551234').map((c) => c.id), ['c1'])
  assert.deepEqual(matchContacts(contacts, 'beta').map((c) => c.id), ['c1'])
  assert.deepEqual(matchContacts(contacts, 'lee').map((c) => c.id), ['c2'])
  assert.equal(matchContacts(contacts, '').length, 2)
  const mcp = await connect(fakeApi({ 'GET /api/loc/loc%2Fx/contacts': () => ({ contacts }) }))
  const r = parse(await mcp.callTool({ name: 'search_contacts', arguments: { location: 'loc/x', query: 'sam' } }))
  assert.deepEqual(r.contacts.map((c) => c.id), ['c2'])
})

test('create_contact needs at least one field', async () => {
  const mcp = await connect(fakeApi())
  const r = await mcp.callTool({ name: 'create_contact', arguments: { location: 'l' } })
  assert.equal(r.isError, true)
})

test('writes go to the right routes with the right bodies', async () => {
  const api = fakeApi({
    'POST /api/loc/l/contacts/c1/notes': () => ({ ok: true }),
    'POST /api/loc/l/contacts/c1/tags': () => ({ ok: true }),
    'PATCH /api/loc/l/contacts/c1/tasks/t1': () => ({ ok: true }),
    'PATCH /api/loc/l/opportunities/o1': () => ({ ok: true }),
  })
  const mcp = await connect(api)
  await mcp.callTool({ name: 'add_note', arguments: { location: 'l', contactId: 'c1', body: 'hi', author: 'Claude' } })
  await mcp.callTool({ name: 'add_tag', arguments: { location: 'l', contactId: 'c1', tag: 'vip' } })
  await mcp.callTool({ name: 'update_task', arguments: { location: 'l', contactId: 'c1', taskId: 't1', completed: true } })
  await mcp.callTool({ name: 'update_opportunity', arguments: { location: 'l', opportunityId: 'o1', status: 'won' } })
  const writes = api.calls.filter((c) => c.method !== 'GET' && c.path !== '/api/auth/login')
  assert.deepEqual(
    writes.map((c) => [c.method, c.path, c.body]),
    [
      ['POST', '/api/loc/l/contacts/c1/notes', { body: 'hi', author: 'Claude' }],
      ['POST', '/api/loc/l/contacts/c1/tags', { tag: 'vip' }],
      ['PATCH', '/api/loc/l/contacts/c1/tasks/t1', { completed: true }],
      ['PATCH', '/api/loc/l/opportunities/o1', { status: 'won' }],
    ],
  )
})

test('an empty update is refused before any call', async () => {
  const api = fakeApi()
  const mcp = await connect(api)
  const r = await mcp.callTool({ name: 'update_opportunity', arguments: { location: 'l', opportunityId: 'o1' } })
  assert.equal(r.isError, true)
  assert.equal(api.calls.length, 0)
})

test('a mixed deal update is refused before any call, so no half-change is reported as done', async () => {
  const api = fakeApi({ 'PATCH /api/loc/l/opportunities/o1': () => ({ ok: true }) })
  const mcp = await connect(api)
  const update = (patch) => mcp.callTool({ name: 'update_opportunity', arguments: { location: 'l', opportunityId: 'o1', ...patch } })
  for (const patch of [
    { stageId: 's2', status: 'won' },
    { stageId: 's2', valueCents: 100 },
    { status: 'won', name: 'New name' },
    { stageId: 's2', contactId: null },
  ]) {
    const r = await update(patch)
    assert.equal(r.isError, true)
    assert.match(r.content[0].text, /one kind of change per call/)
  }
  assert.equal(api.calls.length, 0)
  // Details belong together, so they still go in one call.
  assert.ok(!(await update({ name: 'New name', valueCents: 100, contactId: null })).isError)
  assert.deepEqual(api.calls.at(-1).body, { name: 'New name', valueCents: 100, contactId: null })
})

test('create_pipeline renames the starter stage and adds the rest in order', async () => {
  const added = []
  const api = fakeApi({
    'POST /api/loc/l/pipelines': () => ({ ok: true, pipeline: { id: 'p1', name: 'Beta', stages: [{ id: 's0', name: 'New Stage' }] } }),
    'PATCH /api/loc/l/pipelines/stages/s0': (b) => ({ ok: true, stage: { id: 's0', name: b.name } }),
    'POST /api/loc/l/pipelines/p1/stages': (b) => (added.push(b.name), { ok: true, stage: { id: `s${added.length}`, name: b.name } }),
    'GET /api/loc/l/opportunities/pipelines': () => ({
      pipelines: [{ id: 'p1', name: 'Beta', stages: [{ name: 'Signed up' }, { name: 'Demo done' }, { name: 'Paying' }] }],
    }),
  })
  const mcp = await connect(api)
  const r = parse(
    await mcp.callTool({ name: 'create_pipeline', arguments: { location: 'l', name: 'Beta', stages: ['Signed up', 'Demo done', 'Paying'] } }),
  )
  assert.deepEqual(added, ['Demo done', 'Paying'])
  assert.deepEqual(r.pipeline.stages.map((s) => s.name), ['Signed up', 'Demo done', 'Paying'])
})
