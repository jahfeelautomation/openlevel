#!/usr/bin/env node
// OpenLevel MCP server (stdio). Lets an AI agent work an OpenLevel CRM through
// the same REST API the web app uses, as one operator, inside only the
// locations that operator has been given.
//
// Settings (environment):
//   OPENLEVEL_URL            e.g. https://crm.example.com (no trailing /api)
//   OPENLEVEL_EMAIL          the operator's login email
//   OPENLEVEL_PASSWORD_FILE  path to a file holding only the password
//
// Deliberately absent: tools that delete or archive records, or send a message.
// Every tool here reads, adds or edits. Taking off a tag and clearing a custom
// field count as edits.
//
// These tools start automations the same way the web app does, so any live
// workflow on that trigger will run: create_contact (new contact), add_tag (tag
// added), create_opportunity (deal created), update_opportunity (deal moved to a
// stage, or deal status changed) and update_task with completed (task
// completed). A new contact that matches an existing phone or email starts
// nothing. Workflow SMS and email steps are recorded on the timeline, not
// delivered. Check this note before connecting a carrier to the workflow runner.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { OpenLevelClient, configFromEnv, matchContacts } from './client.mjs'

export function buildServer(client) {
  const server = new McpServer({ name: 'openlevel', version: '0.1.0' })
  const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] })
  const fail = (err) => ({ content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true })
  const tool = (name, description, shape, run) =>
    server.tool(name, description, shape, async (args) => {
      try {
        return ok(await run(args))
      } catch (err) {
        return fail(err)
      }
    })
  const location = z.string().min(1).describe('Location id, from list_locations')
  const L = (loc, rest) => client.loc(loc, rest)

  tool('list_locations', 'List the OpenLevel locations (businesses) this agent can work in.', {}, async () =>
    client.request('GET', '/api/locations'),
  )

  tool(
    'search_contacts',
    'Find contacts in a location by name, email, phone or tag. Leave query empty to list the newest.',
    { location, query: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
    async ({ location: loc, query, limit }) => {
      const { contacts } = await client.request('GET', L(loc, '/contacts'))
      return { contacts: matchContacts(contacts ?? [], query ?? '', limit ?? 25) }
    },
  )

  tool(
    'get_contact',
    'Get one contact with its timeline, notes and tasks.',
    { location, contactId: z.string().min(1) },
    async ({ location: loc, contactId }) => {
      const id = encodeURIComponent(contactId)
      const [record, notes, tasks] = await Promise.all([
        client.request('GET', L(loc, `/contacts/${id}`)),
        client.request('GET', L(loc, `/contacts/${id}/notes`)),
        client.request('GET', L(loc, `/contacts/${id}/tasks`)),
      ])
      return { ...record, notes: notes.notes ?? notes, tasks: tasks.tasks ?? tasks }
    },
  )

  tool(
    'create_contact',
    'Add a contact. A matching email or phone returns the existing contact instead of a duplicate.',
    { location, name: z.string().optional(), email: z.string().optional(), phone: z.string().optional() },
    async ({ location: loc, ...fields }) => {
      if (!fields.name && !fields.email && !fields.phone) throw new Error('give a name, email or phone')
      return client.request('POST', L(loc, '/contacts'), fields)
    },
  )

  tool(
    'add_note',
    'Add a note to a contact. Say who wrote it in author, e.g. "Claude".',
    { location, contactId: z.string().min(1), body: z.string().min(1), author: z.string().optional() },
    async ({ location: loc, contactId, body, author }) =>
      client.request('POST', L(loc, `/contacts/${encodeURIComponent(contactId)}/notes`), { body, author }),
  )

  tool(
    'add_tag',
    'Add a tag to a contact.',
    { location, contactId: z.string().min(1), tag: z.string().min(1) },
    async ({ location: loc, contactId, tag }) =>
      client.request('POST', L(loc, `/contacts/${encodeURIComponent(contactId)}/tags`), { tag }),
  )

  tool(
    'remove_tag',
    'Take a tag off a contact (the contact itself is untouched).',
    { location, contactId: z.string().min(1), tag: z.string().min(1) },
    async ({ location: loc, contactId, tag }) =>
      client.request(
        'DELETE',
        L(loc, `/contacts/${encodeURIComponent(contactId)}/tags/${encodeURIComponent(tag)}`),
      ),
  )

  tool(
    'set_custom_field',
    'Set a custom field on a contact (the field must already exist in the location). null clears it.',
    {
      location,
      contactId: z.string().min(1),
      key: z.string().min(1),
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    },
    async ({ location: loc, contactId, key, value }) =>
      client.request(
        'PUT',
        L(loc, `/contacts/${encodeURIComponent(contactId)}/custom-fields/${encodeURIComponent(key)}`),
        { value },
      ),
  )

  tool(
    'add_task',
    'Add a follow-up task to a contact. dueAt is an ISO date or date-time.',
    {
      location,
      contactId: z.string().min(1),
      title: z.string().min(1),
      body: z.string().optional(),
      dueAt: z.string().optional(),
    },
    async ({ location: loc, contactId, ...task }) =>
      client.request('POST', L(loc, `/contacts/${encodeURIComponent(contactId)}/tasks`), task),
  )

  tool(
    'update_task',
    'Update a contact task: mark it done (completed: true), reopen it, or change its title, body or due date.',
    {
      location,
      contactId: z.string().min(1),
      taskId: z.string().min(1),
      title: z.string().min(1).optional(),
      body: z.string().nullable().optional(),
      dueAt: z.string().nullable().optional(),
      completed: z.boolean().optional(),
    },
    async ({ location: loc, contactId, taskId, ...patch }) => {
      if (!Object.values(patch).some((v) => v !== undefined)) throw new Error('give at least one field to change')
      return client.request(
        'PATCH',
        L(loc, `/contacts/${encodeURIComponent(contactId)}/tasks/${encodeURIComponent(taskId)}`),
        patch,
      )
    },
  )

  tool(
    'list_open_tasks',
    'List the location task worklist (open follow-ups across contacts).',
    { location },
    async ({ location: loc }) => client.request('GET', L(loc, '/tasks')),
  )

  tool('list_pipelines', 'List the pipelines in a location, each with its stages.', { location }, async ({ location: loc }) =>
    client.request('GET', L(loc, '/opportunities/pipelines')),
  )

  tool(
    'list_opportunities',
    'List the opportunities (deals) in one pipeline.',
    { location, pipelineId: z.string().min(1) },
    async ({ location: loc, pipelineId }) =>
      client.request('GET', L(loc, `/opportunities?pipelineId=${encodeURIComponent(pipelineId)}`)),
  )

  tool(
    'create_opportunity',
    'Open an opportunity (deal) in a pipeline stage, optionally linked to a contact. valueCents is whole cents.',
    {
      location,
      pipelineId: z.string().min(1),
      stageId: z.string().min(1),
      name: z.string().min(1),
      contactId: z.string().optional(),
      valueCents: z.number().int().nonnegative().optional(),
      source: z.string().optional(),
    },
    async ({ location: loc, ...opp }) => client.request('POST', L(loc, '/opportunities'), opp),
  )

  tool(
    'update_opportunity',
    'Change one thing about an opportunity (deal): its stage, OR its status (won, lost, abandoned, open), OR its details (name, value, contact). Use a separate call for each; a mixed call is refused and changes nothing.',
    {
      location,
      opportunityId: z.string().min(1),
      stageId: z.string().min(1).optional(),
      status: z.enum(['open', 'won', 'lost', 'abandoned']).optional(),
      name: z.string().min(1).optional(),
      valueCents: z.number().int().nonnegative().optional(),
      contactId: z.string().nullable().optional(),
    },
    async ({ location: loc, opportunityId, ...patch }) => {
      const given = (...keys) => keys.some((k) => patch[k] !== undefined)
      const kinds = [given('stageId'), given('status'), given('name', 'valueCents', 'contactId')].filter(Boolean).length
      if (kinds === 0) throw new Error('give at least one field to change')
      // The API refuses a mixed change too. Checking here as well keeps this safe
      // with an older API, which saved only one kind of change and still said ok.
      if (kinds > 1) {
        throw new Error(
          'one kind of change per call: stageId, or status, or details (name, valueCents, contactId). Nothing was changed. Send each as its own call.',
        )
      }
      return client.request('PATCH', L(loc, `/opportunities/${encodeURIComponent(opportunityId)}`), patch)
    },
  )

  tool(
    'create_pipeline',
    'Create a pipeline with the stages named, in order.',
    { location, name: z.string().min(1), stages: z.array(z.string().min(1)).min(1) },
    async ({ location: loc, name, stages }) => {
      const { pipeline } = await client.request('POST', L(loc, '/pipelines'), { name })
      // A new pipeline starts with one placeholder stage; rename it to the first
      // stage asked for, then add the rest in order.
      const [first, ...rest] = stages
      await client.request('PATCH', L(loc, `/pipelines/stages/${encodeURIComponent(pipeline.stages[0].id)}`), { name: first })
      for (const stage of rest) {
        await client.request('POST', L(loc, `/pipelines/${encodeURIComponent(pipeline.id)}/stages`), { name: stage })
      }
      const { pipelines } = await client.request('GET', L(loc, '/opportunities/pipelines'))
      return { pipeline: (pipelines ?? []).find((p) => p.id === pipeline.id) ?? pipeline }
    },
  )

  return server
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  const client = new OpenLevelClient(configFromEnv())
  await buildServer(client).connect(new StdioServerTransport())
}
