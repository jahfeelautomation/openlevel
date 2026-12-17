import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { publicOrigin } from '../lib/public-origin'
import { createSession } from '../lib/session'
import { OAuthRepo } from '../repos/oauth-repo'
import { resourceMetadataUrl } from './oauth'

/**
 * Hosted MCP server (Streamable HTTP, JSON responses, stateless) for Claude and
 * ChatGPT connectors. Signed in through /api/oauth/*, so no password is involved.
 *
 * Each tool runs the same REST route the web app uses, in-process, as the signed-in
 * operator (a one-minute session token). So location access is checked by the same
 * code as everywhere else: a location the operator was not given answers 403.
 *
 * Same tool set as the stdio server in mcp/server.mjs. Deliberately absent: tools
 * that delete or archive records, or send a message.
 */
export interface McpDeps {
  db: Database
  sessionSecret: string
  /** Runs a request through the full app (createApp's own fetch). */
  fetch: (req: Request) => Response | Promise<Response>
  now?: () => number
}

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const LATEST = '2025-06-18'

type Call = (method: string, path: string, body?: unknown) => Promise<any>

interface ToolDef {
  name: string
  description: string
  input: z.ZodObject<z.ZodRawShape>
  readOnly?: boolean
  run: (args: any, call: Call) => Promise<unknown>
}

const location = z.string().min(1).describe('Location id, from list_locations')
const enc = encodeURIComponent
const L = (loc: string, rest: string) => `/api/loc/${enc(loc)}${rest}`

const lower = (v: unknown) => (v == null ? '' : String(v).toLowerCase())
const digits = (v: unknown) => (v == null ? '' : String(v).replace(/\D/g, ''))
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v])

/** Case-insensitive match on name, any email, any phone's digits, or a tag. */
export function matchContacts(contacts: any[], query: string, limit = 25) {
  const q = lower(query).trim()
  const qd = digits(query)
  const hits = !q
    ? contacts
    : contacts.filter((c) => {
        if ([c.name, c.first_name, c.last_name].some((n) => lower(n).includes(q))) return true
        if ([...list(c.emails), ...list(c.email)].some((e) => lower(e).includes(q))) return true
        if (qd.length >= 4 && [...list(c.phones), ...list(c.phone)].some((p) => digits(p).includes(qd))) return true
        return list(c.tags).some((t) => lower(t).includes(q))
      })
  return hits.slice(0, limit)
}

export const TOOLS: ToolDef[] = [
  {
    name: 'list_locations',
    description: 'List the OpenLevel locations (businesses) you can work in.',
    input: z.object({}),
    readOnly: true,
    run: (_a, call) => call('GET', '/api/locations'),
  },
  {
    name: 'search_contacts',
    description: 'Find contacts in a location by name, email, phone or tag. Leave query empty to list the newest.',
    input: z.object({ location, query: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }),
    readOnly: true,
    run: async ({ location: loc, query, limit }, call) => {
      const { contacts } = await call('GET', L(loc, '/contacts'))
      return { contacts: matchContacts(contacts ?? [], query ?? '', limit ?? 25) }
    },
  },
  {
    name: 'get_contact',
    description: 'Get one contact with its timeline, notes and tasks.',
    input: z.object({ location, contactId: z.string().min(1) }),
    readOnly: true,
    run: async ({ location: loc, contactId }, call) => {
      const id = enc(contactId)
      const [record, notes, tasks] = await Promise.all([
        call('GET', L(loc, `/contacts/${id}`)),
        call('GET', L(loc, `/contacts/${id}/notes`)),
        call('GET', L(loc, `/contacts/${id}/tasks`)),
      ])
      return { ...record, notes: notes.notes ?? notes, tasks: tasks.tasks ?? tasks }
    },
  },
  {
    name: 'create_contact',
    description: 'Add a contact. A matching email or phone returns the existing contact instead of a duplicate.',
    input: z.object({ location, name: z.string().optional(), email: z.string().optional(), phone: z.string().optional() }),
    run: async ({ location: loc, ...fields }, call) => {
      if (!fields.name && !fields.email && !fields.phone) throw new Error('give a name, email or phone')
      return call('POST', L(loc, '/contacts'), fields)
    },
  },
  {
    name: 'add_note',
    description: 'Add a note to a contact. Say who wrote it in author, e.g. "Claude".',
    input: z.object({ location, contactId: z.string().min(1), body: z.string().min(1), author: z.string().optional() }),
    run: ({ location: loc, contactId, body, author }, call) =>
      call('POST', L(loc, `/contacts/${enc(contactId)}/notes`), { body, author }),
  },
  {
    name: 'add_tag',
    description: 'Add a tag to a contact.',
    input: z.object({ location, contactId: z.string().min(1), tag: z.string().min(1) }),
    run: ({ location: loc, contactId, tag }, call) => call('POST', L(loc, `/contacts/${enc(contactId)}/tags`), { tag }),
  },
  {
    name: 'remove_tag',
    description: 'Take a tag off a contact (the contact itself is untouched).',
    input: z.object({ location, contactId: z.string().min(1), tag: z.string().min(1) }),
    run: ({ location: loc, contactId, tag }, call) =>
      call('DELETE', L(loc, `/contacts/${enc(contactId)}/tags/${enc(tag)}`)),
  },
  {
    name: 'set_custom_field',
    description: 'Set a custom field on a contact (the field must already exist in the location). null clears it.',
    input: z.object({
      location,
      contactId: z.string().min(1),
      key: z.string().min(1),
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    }),
    run: ({ location: loc, contactId, key, value }, call) =>
      call('PUT', L(loc, `/contacts/${enc(contactId)}/custom-fields/${enc(key)}`), { value }),
  },
  {
    name: 'add_task',
    description: 'Add a follow-up task to a contact. dueAt is an ISO date or date-time.',
    input: z.object({
      location,
      contactId: z.string().min(1),
      title: z.string().min(1),
      body: z.string().optional(),
      dueAt: z.string().optional(),
    }),
    run: ({ location: loc, contactId, ...task }, call) => call('POST', L(loc, `/contacts/${enc(contactId)}/tasks`), task),
  },
  {
    name: 'update_task',
    description: 'Update a contact task: mark it done (completed: true), reopen it, or change its title, body or due date.',
    input: z.object({
      location,
      contactId: z.string().min(1),
      taskId: z.string().min(1),
      title: z.string().min(1).optional(),
      body: z.string().nullable().optional(),
      dueAt: z.string().nullable().optional(),
      completed: z.boolean().optional(),
    }),
    run: ({ location: loc, contactId, taskId, ...patch }, call) => {
      if (!Object.values(patch).some((v) => v !== undefined)) throw new Error('give at least one field to change')
      return call('PATCH', L(loc, `/contacts/${enc(contactId)}/tasks/${enc(taskId)}`), patch)
    },
  },
  {
    name: 'list_open_tasks',
    description: 'List the location task worklist (open follow-ups across contacts).',
    input: z.object({ location }),
    readOnly: true,
    run: ({ location: loc }, call) => call('GET', L(loc, '/tasks')),
  },
  {
    name: 'list_pipelines',
    description: 'List the pipelines in a location, each with its stages.',
    input: z.object({ location }),
    readOnly: true,
    run: ({ location: loc }, call) => call('GET', L(loc, '/opportunities/pipelines')),
  },
  {
    name: 'list_opportunities',
    description: 'List the opportunities (deals) in one pipeline.',
    input: z.object({ location, pipelineId: z.string().min(1) }),
    readOnly: true,
    run: ({ location: loc, pipelineId }, call) => call('GET', L(loc, `/opportunities?pipelineId=${enc(pipelineId)}`)),
  },
  {
    name: 'create_opportunity',
    description: 'Open an opportunity (deal) in a pipeline stage, optionally linked to a contact. valueCents is whole cents.',
    input: z.object({
      location,
      pipelineId: z.string().min(1),
      stageId: z.string().min(1),
      name: z.string().min(1),
      contactId: z.string().optional(),
      valueCents: z.number().int().nonnegative().optional(),
      source: z.string().optional(),
    }),
    run: ({ location: loc, ...opp }, call) => call('POST', L(loc, '/opportunities'), opp),
  },
  {
    name: 'update_opportunity',
    description:
      'Change one thing about an opportunity (deal): its stage, OR its status (won, lost, abandoned, open), OR its details (name, value, contact). Use a separate call for each; a mixed call is refused and changes nothing.',
    input: z.object({
      location,
      opportunityId: z.string().min(1),
      stageId: z.string().min(1).optional(),
      status: z.enum(['open', 'won', 'lost', 'abandoned']).optional(),
      name: z.string().min(1).optional(),
      valueCents: z.number().int().nonnegative().optional(),
      contactId: z.string().nullable().optional(),
    }),
    run: ({ location: loc, opportunityId, ...patch }, call) => {
      const given = (...keys: string[]) => keys.some((k) => patch[k] !== undefined)
      const kinds = [given('stageId'), given('status'), given('name', 'valueCents', 'contactId')].filter(Boolean).length
      if (kinds === 0) throw new Error('give at least one field to change')
      if (kinds > 1) {
        throw new Error(
          'one kind of change per call: stageId, or status, or details (name, valueCents, contactId). Nothing was changed. Send each as its own call.',
        )
      }
      return call('PATCH', L(loc, `/opportunities/${enc(opportunityId)}`), patch)
    },
  },
  {
    name: 'create_pipeline',
    description: 'Create a pipeline with the stages named, in order.',
    input: z.object({ location, name: z.string().min(1), stages: z.array(z.string().min(1)).min(1) }),
    run: async ({ location: loc, name, stages }, call) => {
      const { pipeline } = await call('POST', L(loc, '/pipelines'), { name })
      // A new pipeline starts with one placeholder stage; rename it to the first
      // stage asked for, then add the rest in order.
      const [first, ...rest] = stages as string[]
      await call('PATCH', L(loc, `/pipelines/stages/${enc(pipeline.stages[0].id)}`), { name: first })
      for (const stage of rest) await call('POST', L(loc, `/pipelines/${enc(pipeline.id)}/stages`), { name: stage })
      const { pipelines } = await call('GET', L(loc, '/opportunities/pipelines'))
      return { pipeline: (pipelines ?? []).find((p: any) => p.id === pipeline.id) ?? pipeline }
    },
  },
]

const toolList = TOOLS.map((t) => {
  const { $schema: _drop, ...inputSchema } = z.toJSONSchema(t.input) as Record<string, unknown>
  return {
    name: t.name,
    description: t.description,
    inputSchema,
    annotations: { readOnlyHint: !!t.readOnly, destructiveHint: false },
  }
})

const INSTRUCTIONS =
  'OpenLevel is a CRM. Start with list_locations to get the location id, then pass it to every other tool. ' +
  'These tools read, add and edit contacts, notes, tags, tasks and deals; none delete records or send messages.'

interface RpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: any
}

export function mcpRoute(deps: McpDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const clock = () => deps.now?.() ?? Date.now()
  const repo = new OAuthRepo(deps.db, clock)

  app.use(
    '*',
    cors({
      origin: '*',
      allowHeaders: ['Authorization', 'Content-Type', 'MCP-Protocol-Version', 'Mcp-Session-Id'],
      exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'],
      allowMethods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
    }),
  )

  const callerFor =
    (operatorId: string): Call =>
    async (method, path, body) => {
      const token = createSession({ operatorId }, deps.sessionSecret, { ttlMs: 60_000, now: clock() })
      const headers: Record<string, string> = { authorization: `Bearer ${token}` }
      const init: RequestInit = { method, headers }
      if (body !== undefined) {
        headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const res = await deps.fetch(new Request(`http://openlevel.internal${path}`, init))
      const data = (await res.json().catch(() => ({}))) as any
      if (!res.ok) {
        const detail = typeof data?.error === 'string' ? data.error : JSON.stringify(data?.error ?? data)
        throw new Error(`${method} ${path} failed (${res.status}): ${detail}`)
      }
      return data
    }

  async function handle(msg: RpcRequest, operatorId: string): Promise<object | null> {
    const isNotification = msg.id === undefined || msg.id === null
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result })
    const error = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } })
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'invalid request')
    if (isNotification) return null

    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'openlevel', title: 'OpenLevel', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list':
        return reply({ tools: toolList })
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === msg.params?.name)
        if (!tool) return error(-32602, `unknown tool: ${String(msg.params?.name)}`)
        const parsed = tool.input.safeParse(msg.params?.arguments ?? {})
        if (!parsed.success) {
          return reply({ content: [{ type: 'text', text: `invalid arguments: ${z.prettifyError(parsed.error)}` }], isError: true })
        }
        try {
          const data = await tool.run(parsed.data, callerFor(operatorId))
          return reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] })
        } catch (err) {
          return reply({ content: [{ type: 'text', text: String((err as Error)?.message ?? err) }], isError: true })
        }
      }
      default:
        return error(-32601, `method not found: ${msg.method}`)
    }
  }

  app.post('/', async (c) => {
    const auth = c.req.header('Authorization')
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    const operatorId = token ? await repo.operatorForAccessToken(token) : undefined
    if (!operatorId) {
      const params = [`resource_metadata="${resourceMetadataUrl(publicOrigin(c))}"`]
      if (token) params.unshift('error="invalid_token"')
      c.header('WWW-Authenticate', `Bearer ${params.join(', ')}`)
      return c.json({ error: 'unauthorized' }, 401)
    }

    const body = await c.req.json().catch(() => undefined)
    if (body === undefined) {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, 400)
    }
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(m, operatorId)))).filter(Boolean)
      return out.length ? c.json(out) : c.body(null, 202)
    }
    const out = await handle(body, operatorId)
    return out ? c.json(out) : c.body(null, 202)
  })

  // Stateless JSON server: no server-to-client stream and no sessions to end.
  app.on(['GET', 'DELETE'], '/', (c) => {
    c.header('Allow', 'POST')
    return c.json({ error: 'method not allowed' }, 405)
  })

  return app
}
