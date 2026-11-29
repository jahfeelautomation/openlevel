// A small OpenLevel API client for the MCP server.
// It logs in as one operator, keeps the session token in memory only, and logs
// in again once when a call comes back 401 (sessions expire after 8 hours).
// The password is read from a file on every login, so it never sits in the
// process environment, a tool argument, or a log line.
import { readFile } from 'node:fs/promises'

export class OpenLevelError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function configFromEnv(env = process.env) {
  const url = (env.OPENLEVEL_URL || '').replace(/\/+$/, '')
  const email = env.OPENLEVEL_EMAIL || ''
  const passwordFile = env.OPENLEVEL_PASSWORD_FILE || ''
  const missing = []
  if (!url) missing.push('OPENLEVEL_URL')
  if (!email) missing.push('OPENLEVEL_EMAIL')
  if (!passwordFile) missing.push('OPENLEVEL_PASSWORD_FILE')
  if (missing.length) throw new Error(`missing settings: ${missing.join(', ')}`)
  return { url, email, passwordFile }
}

export class OpenLevelClient {
  constructor({ url, email, passwordFile, fetchImpl = fetch }) {
    this.url = url
    this.email = email
    this.passwordFile = passwordFile
    this.fetch = fetchImpl
    this.token = null
  }

  async login() {
    const password = (await readFile(this.passwordFile, 'utf8')).trim()
    if (!password) throw new Error('the password file is empty')
    const res = await this.fetch(`${this.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: this.email, password }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body.token) {
      throw new OpenLevelError(res.status, `login failed (${res.status} ${body.error ?? ''})`.trim())
    }
    this.token = body.token
  }

  async request(method, path, json) {
    if (!this.token) await this.login()
    let res = await this.send(method, path, json)
    if (res.status === 401) {
      await this.login()
      res = await this.send(method, path, json)
    }
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      const detail = typeof body.error === 'string' ? body.error : JSON.stringify(body.error ?? body)
      throw new OpenLevelError(res.status, `${method} ${path} failed (${res.status}): ${detail}`)
    }
    return body
  }

  send(method, path, json) {
    const headers = { authorization: `Bearer ${this.token}` }
    const init = { method, headers }
    if (json !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(json)
    }
    return this.fetch(`${this.url}${path}`, init)
  }

  loc(location, rest) {
    return `/api/loc/${encodeURIComponent(location)}${rest}`
  }
}

const lower = (v) => (v == null ? '' : String(v).toLowerCase())
const digits = (v) => (v == null ? '' : String(v).replace(/\D/g, ''))

const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v])

/** Case-insensitive match on name, any email, any phone's digits, or a tag. */
export function matchContacts(contacts, query, limit = 25) {
  const q = lower(query).trim()
  const qd = digits(query)
  const hits = !q
    ? contacts
    : contacts.filter((c) => {
        const names = [c.name, c.first_name, c.last_name]
        if (names.some((n) => lower(n).includes(q))) return true
        if ([...list(c.emails), ...list(c.email)].some((e) => lower(e).includes(q))) return true
        if (qd.length >= 4 && [...list(c.phones), ...list(c.phone)].some((p) => digits(p).includes(qd))) return true
        return list(c.tags).some((t) => lower(t).includes(q))
      })
  return hits.slice(0, limit)
}
