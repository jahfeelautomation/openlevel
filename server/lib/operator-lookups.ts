import type { Database } from '../db/database'
import { safeTimezone } from '../notifications/settings'
import { CallsRepo } from '../repos/calls-repo'
import { ContactRecapsRepo, type RecapSource } from '../repos/contact-recaps-repo'
import { ConversationsRepo } from '../repos/conversations-repo'
import { InvoicesRepo, type NamedInvoice } from '../repos/invoices-repo'
import { OpportunitiesRepo } from '../repos/opportunities-repo'
import type { AnthropicTool } from './anthropic'
import { day, itemsOf } from './contact-recap'
import { invoiceTotalCents } from './invoice-math'
import { formatMoneyCents } from './proposal-math'

/**
 * The Assistant's lookups across everything saved, and the tags that say which record
 * an answer came from (workflows/assistant/CONTEXT.md). Nothing here changes anything.
 */

/** A tool's outcome before the dispatcher stamps on the tool_use id. */
export type Outcome = { content: string; isError?: boolean }

export const MAX_ROWS_SHOWN = 25
const MOST_SOURCES = 8

/** Someone else's words on one line, without anything that looks like our own tags or ids. */
export const plain = (words: string | null | undefined) => (words ?? '').replace(/\s+/g, ' ').replace(/\[\s*(?:r\d|id\s*=)[^\]]*\]?/gi, '').trim()

/** How a line names a contact, with the id the other tools take. */
export const who = (name: string | null | undefined, id: string | null | undefined) => (id ? `${plain(name) || '(no name)'} [id=${id}]` : '(no contact)')

const TAGS = /[ \t]*\[\s*r\d+(?:[\s,;&]*(?:and\s+)?r\d+)*\s*\]/gi

/** Gives every record that is read a tag, and turns the tags in an answer back into records. */
export function makeSources() {
  const read = new Map<string, { tag: string; source: RecapSource }>()
  return {
    /** The tag for one record. Asking again for the same record gives the same tag. */
    tag(kind: RecapSource['kind'], id: string, label: string, of: { contactId?: string | null; contact?: string | null; conversationId?: string; at?: string | null } = {}): string {
      const key = `${kind}:${id}:${kind === 'details' ? of.contactId : ''}`
      let known = read.get(key)
      if (!known) {
        const name = plain(of.contact)
        const source: RecapSource = { kind, id, label: name ? `${name}: ${label}` : label, at: of.at ? new Date(of.at).toISOString() : null }
        if (of.conversationId) source.conversation_id = of.conversationId
        if (of.contactId) source.contact_id = of.contactId
        known = { tag: `r${read.size + 1}`, source }
        read.set(key, known)
      }
      return `[${known.tag}]`
    },
    /** The answer without its tags, and the records behind them. A tag for something never read counts for nothing. */
    cite(answer: string): { reply: string; sources: RecapSource[] } {
      const used = new Set((answer.match(TAGS) ?? []).flatMap((t) => t.toLowerCase().match(/r\d+/g) ?? []))
      const byTag = new Map([...read.values()].map((r) => [r.tag, r.source]))
      return {
        reply: answer.replace(TAGS, '').trim(),
        sources: [...used].flatMap((t) => byTag.get(t) ?? []).slice(0, MOST_SOURCES),
      }
    },
  }
}

export type Sources = ReturnType<typeof makeSources>

const INVOICE_LISTS = ['unpaid', 'overdue', 'paid', 'draft', 'all'] as const
type InvoiceList = (typeof INVOICE_LISTS)[number]

export const LOOKUP_SCHEMAS: Record<string, AnthropicTool> = {
  get_contact_history: {
    name: 'get_contact_history',
    description:
      'Read everything saved about one contact (id from search_contacts): recent texts, emails and other messages, calls and what was said, notes, open tasks, deals, appointments and invoices. Use it for any question about what happened with someone, what they asked for, or what is next with them.',
    input_schema: {
      type: 'object',
      properties: { contactId: { type: 'string', description: 'The contact id from search_contacts.' } },
      required: ['contactId'],
    },
  },
  list_waiting_replies: {
    name: 'list_waiting_replies',
    description: 'List the customers who wrote last and have had no reply yet, longest wait first, with what they said.',
    input_schema: { type: 'object', properties: {} },
  },
  list_quiet_deals: {
    name: 'list_quiet_deals',
    description: 'List the open deals nobody has been in touch about for a week or more, biggest first. These are the deals at risk.',
    input_schema: { type: 'object', properties: {} },
  },
  list_calls: {
    name: 'list_calls',
    description: 'List recent phone calls in and out, newest first, with how each ended and a short piece of what was said when it is saved.',
    input_schema: {
      type: 'object',
      properties: { withinDays: { type: 'number', description: 'How many days back to include (default 7, max 90).' } },
    },
  },
  list_invoices: {
    name: 'list_invoices',
    description:
      'List invoices with who they are for, the amount, and when they are due, plus the total. Reading only: invoices can not be created, changed, sent, charged or refunded from here.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: [...INVOICE_LISTS], description: 'unpaid (sent and not paid, the default), overdue, paid, draft, or all.' },
      },
    },
  },
}

/** Keeps a list short, and says so when it does. */
function listed(title: string, lines: string[]): Outcome {
  const more = lines.length > MAX_ROWS_SHOWN ? `\n(${lines.length - MAX_ROWS_SHOWN} more not shown.)` : ''
  return { content: `${title}:\n${lines.slice(0, MAX_ROWS_SHOWN).join('\n')}${more}` }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function makeLookups({ db, locationId, now, sources }: { db: Database; locationId: string; now: () => Date; sources: Sources }): Record<string, (input: Record<string, unknown>) => Promise<Outcome>> {
  const calendarDay = (at: string | Date) => new Intl.DateTimeFormat('en-CA', { timeZone: safeTimezone(), dateStyle: 'short' }).format(new Date(at))
  /** Sent, not paid, and its whole due day has passed: the same rule as the Invoices page. */
  const unpaid = (i: NamedInvoice) => i.status === 'sent' && !i.paid_at
  const overdue = (i: NamedInvoice) => unpaid(i) && i.due_at !== null && calendarDay(i.due_at) < calendarDay(now())
  const onList: Record<InvoiceList, (i: NamedInvoice) => boolean> = {
    unpaid, overdue, paid: (i) => i.status === 'paid', draft: (i) => i.status === 'draft', all: () => true,
  }

  return {
    async get_contact_history(input) {
      const id = typeof input.contactId === 'string' ? input.contactId.trim() : ''
      if (!id) return { content: 'get_contact_history needs a `contactId`. Search for the contact first.', isError: true }
      const history = await new ContactRecapsRepo(db, locationId).history(id)
      if (!history) return { content: `No contact found with id ${id}.` }
      const lines = itemsOf(history, now()).map((i) => {
        const tag = sources.tag(i.kind, i.id, i.label, { contactId: id, contact: history.person.name, conversationId: i.conversation_id, at: i.at })
        return `- ${tag} ${plain(i.shown)}`
      })
      return { content: `Everything saved about ${who(history.person.name, id)}, plans first, then the newest:\n${lines.join('\n')}` }
    },

    async list_waiting_replies() {
      const waiting = await new ConversationsRepo(db, locationId).listUnanswered()
      if (!waiting.length) return { content: 'Nobody is waiting on a reply.' }
      return listed(`${count(waiting.length, 'customer')} waiting on a reply`, waiting.map((w) => {
        const tag = sources.tag('message', w.id, 'Message', { contactId: w.contact_id, contact: w.contact_name, conversationId: w.id, at: w.last_message_at })
        return `- ${tag} ${who(w.contact_name, w.contact_id)} wrote on ${day(w.last_message_at)}: ${plain(w.last_message).slice(0, 300) || '(a picture or file)'}`
      }))
    },

    async list_quiet_deals() {
      const deals = await new OpportunitiesRepo(db, locationId).quiet()
      if (!deals.length) return { content: 'No open deal has gone quiet.' }
      return listed(`${count(deals.length, 'open deal')} gone quiet`, deals.map((d) => {
        const tag = sources.tag('deal', d.id, 'Deal', { contactId: d.contact_id, contact: d.contact_name })
        return `- ${tag} ${plain(d.name)} [id=${d.id}], $${(Number(d.value_cents) / 100).toFixed(2)}, ${who(d.contact_name, d.contact_id)}, no contact since ${day(d.quiet_since!)}`
      }))
    },

    async list_calls(input) {
      const asked = typeof input.withinDays === 'number' && Number.isFinite(input.withinDays) ? Math.floor(input.withinDays) : 7
      const days = Math.min(90, Math.max(1, asked))
      const calls = await new CallsRepo(db, locationId).since(new Date(now().getTime() - days * 86_400_000).toISOString())
      if (!calls.length) return { content: `No calls in the last ${count(days, 'day')}.` }
      return listed(`${count(calls.length, 'call')} in the last ${count(days, 'day')}`, calls.map((c) => {
        const tag = sources.tag('call', c.id, c.status === 'voicemail' ? 'Voicemail' : 'Call', { contactId: c.contact_id, contact: c.contact_name, at: c.created_at })
        const number = c.direction === 'inbound' ? c.from_number : c.to_number
        const person = c.contact_id ? who(c.contact_name, c.contact_id) : (number ?? 'an unknown number')
        return `- ${tag} ${c.direction === 'inbound' ? 'Call from' : 'Call to'} ${person} on ${day(c.created_at)} (${c.status})${c.words ? `: ${plain(c.words)}` : ''}`
      }))
    },

    async list_invoices(input) {
      const status = (input.status ?? 'unpaid') as InvoiceList
      if (!INVOICE_LISTS.includes(status)) return { content: `status must be one of: ${INVOICE_LISTS.join(', ')}.`, isError: true }
      const invoices = (await new InvoicesRepo(db, locationId).listNamed()).filter(onList[status])
      const kind = status === 'all' ? 'invoice' : `${status} invoice`
      if (!invoices.length) return { content: `No ${kind}s.` }
      const totals = new Map<string, number>()
      for (const i of invoices) totals.set(i.currency, (totals.get(i.currency) ?? 0) + invoiceTotalCents(i.items))
      // Drafts, paid and void ones added together would be a number that means nothing.
      const total = status === 'all' ? '' : `, ${[...totals].map(([currency, cents]) => formatMoneyCents(cents, currency)).join(' and ')} in total`
      return listed(`${count(invoices.length, kind)}${total}`, invoices.map((i) => {
        const tag = sources.tag('invoice', i.id, `Invoice ${plain(i.number)}`, { contactId: i.contact_id, contact: i.contact_name, at: i.created_at })
        const when = i.paid_at ? `, paid ${day(i.paid_at)}` : i.due_at && i.status !== 'void' ? `, ${overdue(i) ? 'overdue since' : 'due'} ${day(i.due_at)}` : ''
        return `- ${tag} Invoice ${plain(i.number)}, ${who(i.contact_name, i.contact_id)}, ${formatMoneyCents(invoiceTotalCents(i.items), i.currency)}, ${i.status}${when}`
      }))
    },
  }
}
