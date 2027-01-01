import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { coerceCustomFieldValue } from '../lib/custom-field-key'
import { valueFor } from '../lib/said-fields'
import { eventKey, tagAddedEvent, taskCompletedEvent } from '../lib/event-key'
import { ContactNotesRepo } from '../repos/contact-notes-repo'
import { ContactTasksRepo } from '../repos/contact-tasks-repo'
import { normalizeEmail, normalizePhone } from '../lib/contact-match'
import { ContactsRepo, type DetailsEdit } from '../repos/contacts-repo'
import { CustomFieldsRepo } from '../repos/custom-fields-repo'
import { OperatorsRepo } from '../repos/operators-repo'
import { OptOutsRepo } from '../repos/opt-outs-repo'
import { TimelineRepo } from '../repos/timeline-repo'
import { WorkflowRunsRepo } from '../repos/workflow-runs-repo'
import { contactBulkRoute } from './contact-bulk'
import { contactImportRoute } from './contact-import'
import { markDealtWith } from '../notifications/dealt-with'
import type { PushSender } from '../notifications/expo-push'
import { assigneeBefore, type Notify, tellAssigned } from '../notifications/people-alerts'

/** The most contacts one location's list returns. */
const CONTACT_LIST_MAX = 10_000

// Operator-typed new contact. All three fields are optional and trimmed; the
// refine requires at least one non-empty value so a blank form is a 400 at
// validation (db untouched) rather than inserting an anonymous ghost. A
// whitespace-only name collapses to '' here, so it does NOT count as present.
const createContactSchema = z
  .object({
    name: z.string().trim().optional(),
    phone: z.string().trim().optional(),
    email: z.string().trim().optional(),
    /** What else is known, for example the rest of a business card. Saved as a note. */
    note: z.string().trim().max(5000).optional(),
    /** A history importer (Google Voice texts) adds the person without starting any "New contact created" automation. */
    quiet: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.name || v.phone || v.email), {
    message: 'provide a name, phone, or email',
  })

const mergeSchema = z.object({ fromId: z.string().min(1) })
const keepSeparateSchema = z.object({ ids: z.tuple([z.string().min(1), z.string().min(1)]) })

const createNoteSchema = z.object({
  body: z.string().min(1),
  author: z.string().min(1).nullish(),
})

// At least one editable field must be present, so an empty patch is a 400 at
// validation rather than a misleading 404 from the repo's no-op guard.
const patchNoteSchema = z
  .object({
    body: z.string().min(1).optional(),
    pinned: z.boolean().optional(),
  })
  .refine((v) => v.body !== undefined || v.pinned !== undefined, {
    message: 'provide body or pinned',
  })

const createTaskSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1).nullish(),
  // A due date is optional; a non-empty string (date or datetime). Omitted/cleared
  // tasks simply have no due status in the worklist math.
  dueAt: z.string().min(1).nullish(),
  // Owner (someone on this team, or null) and priority. Contract: workflows/task-owner/CONTEXT.md
  assigneeId: z.string().trim().min(1).nullish(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  // How often it comes back once done. Contract: workflows/task-repeat/CONTEXT.md
  repeat: z.enum(['none', 'daily', 'weekly', 'monthly']).optional(),
})

// Any one editable field is enough. `completed` is a toggle: true marks done,
// false re-opens. body/dueAt accept null so the operator can clear them.
const patchTaskSchema = z
  .object({
    title: z.string().min(1).optional(),
    body: z.string().nullish(),
    dueAt: z.string().min(1).nullish(),
    completed: z.boolean().optional(),
    assigneeId: z.string().trim().min(1).nullable().optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
    repeat: z.enum(['none', 'daily', 'weekly', 'monthly']).optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.body !== undefined ||
      v.dueAt !== undefined ||
      v.completed !== undefined ||
      v.assigneeId !== undefined ||
      v.priority !== undefined ||
      v.repeat !== undefined,
    { message: 'provide at least one field' },
  )

// A tag is free text; trim it and require something left (matches the automation
// runner's add_tag, which also trims, so manual and automated tags stay aligned).
const contactTagSchema = z.object({ tag: z.string().trim().min(1) })

// A custom-field value as the operator typed it; coerced server-side by the
// field's declared type. null clears the value (removes the key).
const customFieldValueSchema = z.object({
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
})

// The contact's US state for legal texting hours. Free text (trimmed) or null —
// NOT an enum here on purpose: the gateway is the single legal authority for
// which states are valid (it blocks anything it can't pin), and the UI dropdown
// constrains input to AZ/NC/not-set in practice. The key must be present; a
// blank/whitespace value is normalized to null (cleared) in the handler.
const contactStateSchema = z.object({ state: z.string().trim().nullable() })

// The contact owner: one person on this location's team, or null for no owner.
// The key must be present. Contract: workflows/contact-owner/CONTEXT.md
const contactOwnerSchema = z.object({ ownerId: z.string().trim().min(1).nullable() })

// Who sent this contact: another contact here, or null for nobody.
// The key must be present. Contract: workflows/contact-referral/CONTEXT.md
const referrerSchema = z.object({ contactId: z.string().trim().min(1).nullable() })

// A person opts the contact's main phone or main email out. Contract: workflows/opt-outs/CONTEXT.md
const optOutSchema = z.object({ channel: z.enum(['sms', 'email']) })

// A person's edit of the name, main phone or main email. A missing key is left alone; blank or null clears
// it. `was` is what the form loaded, so a change someone else saved first is never overwritten.
// Contract: workflows/contact-edit/CONTEXT.md
const editContactSchema = z
  .object({
    name: z.string().max(200).nullish(),
    phone: z.string().max(40).nullish(),
    email: z.string().max(320).nullish(),
    was: z.object({ name: z.string().nullable(), phone: z.string().nullable(), email: z.string().nullable() }),
  })
  .refine((v) => v.name !== undefined || v.phone !== undefined || v.email !== undefined, {
    message: 'change the name, phone or email',
  })

/**
 * Contacts for the current location. Mounted behind operatorAuth +
 * locationAccess, so `locationId` is set and verified. GET /:id returns the
 * unified contact record plus its timeline (newest first).
 *
 * Each contact also carries free-text notes (the GHL "Notes" panel), nested at
 * /:id/notes, and operator to-dos (the "Tasks" panel), nested at /:id/tasks.
 * Both are operator-only and never move money or send anything.
 */
export function contactsRoute(deps: { db: Database; dispatch?: WorkflowDispatch; notify?: Notify; push?: PushSender }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/', async (c) => {
    const loc = c.get('locationId')
    // ContactsPage filters this list CLIENT-SIDE (search box runs over the array
    // it's given), so the whole book must come down in one fetch — anything past
    // the cap is invisible AND unsearchable in the UI, and syncs that read this
    // list to avoid duplicates miss people. Keep it well above the largest live
    // location. Revisit with real pagination before a
    // location gets near it.
    const contacts = await new ContactsRepo(deps.db, loc).list(CONTACT_LIST_MAX)
    return c.json({ contacts })
  })

  // Operator adds a contact by hand (the "Add contact" button). upsertByMatch is
  // the create path: a matching phone/email resolves to the existing row instead
  // of a duplicate, and a keyless contact inserts fresh. Source 'manual' marks it
  // operator-entered (vs. a Beeper/Chatwoot inbound). It never sends or charges by
  // itself, but a contact that is really new starts the live new-contact
  // automations, which may. Rules: workflows/automation-start/CONTEXT.md.
  app.post('/', zValidator('json', createContactSchema), async (c) => {
    const loc = c.get('locationId')
    const { name, phone, email, note, quiet } = c.req.valid('json')
    const repo = new ContactsRepo(deps.db, loc)
    const found = await repo.upsertByMatchReporting(
      { name: name || undefined, phone: phone || undefined, email: email || undefined },
      'manual',
    )
    const { created } = found
    const contact = created ? found.contact : await repo.fillBlanks(found.contact, { name, email }, c.get('operatorId'))
    if (note) {
      const notes = new ContactNotesRepo(deps.db, loc)
      // Saving the same card again, after a lost answer for example, does not add its note twice.
      if (!(await notes.listByContact(contact.id)).some((saved) => saved.body === note)) {
        const author = await new OperatorsRepo(deps.db).getById(c.get('operatorId'))
        await notes.create({ contactId: contact.id, body: note, author: author?.name ?? null })
      }
    }
    if (created && !quiet) {
      await deps.dispatch?.({
        locationId: loc,
        triggerType: 'contact_created',
        contactId: contact.id,
        eventKey: eventKey('contact_created', 'contact', contact.id),
        actorId: c.get('operatorId'),
      })
    }
    return c.json({ ok: true, contact, created }, 201)
  })

  // Contacts from a spreadsheet. Contract: workflows/contact-import/CONTEXT.md
  app.route('/import', contactImportRoute(deps))

  // One change to many contacts. Contract: workflows/contact-bulk/CONTEXT.md
  app.route('/bulk', contactBulkRoute(deps))

  // Contacts that may be the same person. Both paths sit before GET /:id. Contract: workflows/contact-merge/CONTEXT.md
  app.get('/duplicates', async (c) => {
    return c.json({ pairs: await new ContactsRepo(deps.db, c.get('locationId')).possibleDuplicates() })
  })

  app.post('/duplicates/keep-separate', zValidator('json', keepSeparateSchema), async (c) => {
    const { ids } = c.req.valid('json')
    const saved = await new ContactsRepo(deps.db, c.get('locationId')).keepSeparate(ids, c.get('operatorId'))
    return saved ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404)
  })

  // A person merges another contact into this one. It cannot be undone. NOT an AI tool.
  app.post('/:id/merge', zValidator('json', mergeSchema), async (c) => {
    const repo = new ContactsRepo(deps.db, c.get('locationId'))
    const result = await repo.merge(c.req.param('id'), c.req.valid('json').fromId, c.get('operatorId'))
    if (result.kind === 'same') return c.json({ error: 'Pick a different contact to merge.' }, 400)
    if (result.kind === 'not_found') return c.json({ error: 'One of these contacts is no longer here.' }, 404)
    return c.json({ ok: true, contact: result.contact })
  })

  // Archived (soft-deleted) contacts — the "Archived" view, newest-archived
  // first. Registered BEFORE GET /:id so the literal /archived path is not
  // swallowed as a contact id. Read-only.
  app.get('/archived', async (c) => {
    const loc = c.get('locationId')
    const contacts = await new ContactsRepo(deps.db, loc).listArchived()
    return c.json({ contacts })
  })

  app.get('/:id', async (c) => {
    const loc = c.get('locationId')
    const repo = new ContactsRepo(deps.db, loc)
    let contact = await repo.get(c.req.param('id'))
    // A link to a contact that was merged opens the one that was kept.
    if (contact?.merged_into) contact = await repo.get(contact.merged_into)
    if (!contact) return c.json({ error: 'not found' }, 404)
    const timeline = await new TimelineRepo(deps.db, loc).listByContact(contact.id)
    const opt_outs = await new OptOutsRepo(deps.db, loc).listFor(contact.phones ?? [], contact.emails ?? [])
    const referrals = await repo.referrals(contact)
    return c.json({ contact, timeline, opt_outs, referrals })
  })

  // A person opts the contact's main phone or main email out of marketing messages, or undoes an opt-out a
  // person made. Only the customer can undo their own STOP. NOT an AI tool.
  // Contract: workflows/opt-outs/CONTEXT.md
  app.post('/:id/opt-outs', zValidator('json', optOutSchema), async (c) => {
    const loc = c.get('locationId')
    const contact = await new ContactsRepo(deps.db, loc).get(c.req.param('id'))
    if (!contact) return c.json({ error: 'not found' }, 404)
    const { channel } = c.req.valid('json')
    const address = channel === 'sms' ? contact.phones?.[0] : contact.emails?.[0]
    if (!address) return c.json({ error: `This contact has no ${channel === 'sms' ? 'phone number' : 'email'} to opt out.` }, 400)
    await new OptOutsRepo(deps.db, loc).optOut(channel, address, contact.id, { type: 'person', operatorId: c.get('operatorId') })
    return c.json({ ok: true })
  })

  app.delete('/:id/opt-outs/:channel', async (c) => {
    const loc = c.get('locationId')
    const channel = c.req.param('channel')
    if (channel !== 'sms' && channel !== 'email') return c.json({ error: 'not found' }, 404)
    const contact = await new ContactsRepo(deps.db, loc).get(c.req.param('id'))
    if (!contact) return c.json({ error: 'not found' }, 404)
    const address = channel === 'sms' ? contact.phones?.[0] : contact.emails?.[0]
    if (!address) return c.json({ ok: true })
    const result = await new OptOutsRepo(deps.db, loc).optIn(channel, address, contact.id, {
      type: 'person',
      operatorId: c.get('operatorId'),
    })
    if (result === 'customer') {
      return c.json(
        { error: channel === 'sms' ? 'Only the customer can opt back in, by texting START.' : 'Only the customer can opt back in.' },
        409,
      )
    }
    return c.json({ ok: true })
  })

  // Operator "Delete" — a SOFT delete (archive). The contact drops out of the
  // book but is kept intact and restorable; a hard delete would cascade away
  // its notes/tasks/timeline. This route is behind operatorAuth and is NOT an
  // AI tool — only the operator's own click reaches it. 404 if not in location.
  app.delete('/:id', async (c) => {
    const loc = c.get('locationId')
    const contact = await new ContactsRepo(deps.db, loc).archive(c.req.param('id'))
    if (!contact) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, contact })
  })

  // Restore an archived contact back into the book (the Archived view's
  // "Restore" control). 404 if the contact is not in this location.
  app.post('/:id/restore', async (c) => {
    const loc = c.get('locationId')
    const contact = await new ContactsRepo(deps.db, loc).restore(c.req.param('id'))
    if (!contact) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, contact })
  })

  // Set (or clear) the contact's US state — the per-state legal texting-hours
  // setting that the assistant's send path passes to the gateway. A
  // blank/whitespace value clears it back to "not set", which the gateway then
  // refuses as unknown_state (it never guesses a timezone). Operator-only; NOT
  // an AI tool. 404 if the contact is not in this location.
  app.put('/:id/state', zValidator('json', contactStateSchema), async (c) => {
    const loc = c.get('locationId')
    const raw = c.req.valid('json').state
    const state = raw ? raw : null // '' (trimmed) or null both clear
    const contact = await new ContactsRepo(deps.db, loc).setState(c.req.param('id'), state)
    if (!contact) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, contact })
  })

  // A person edits the contact's name, main phone or main email. NOT an AI tool.
  // Contract: workflows/contact-edit/CONTEXT.md
  app.patch('/:id', zValidator('json', editContactSchema), async (c) => {
    const loc = c.get('locationId')
    const body = c.req.valid('json')
    const edit: DetailsEdit = {}
    if (body.name !== undefined) edit.name = body.name?.trim() || null
    if (body.phone !== undefined) {
      const raw = body.phone?.trim() || null
      if (raw && !/^\d{10,15}$/.test(raw.replace(/\D/g, ''))) {
        return c.json({ error: 'Enter the full phone number, with area code.' }, 400)
      }
      edit.phone = raw ? normalizePhone(raw) : null
    }
    if (body.email !== undefined) {
      const raw = body.email?.trim() || null
      if (raw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
        return c.json({ error: 'Enter an email like name@example.com.' }, 400)
      }
      edit.email = raw ? normalizeEmail(raw) : null
    }
    const result = await new ContactsRepo(deps.db, loc).editDetails(c.req.param('id'), edit, body.was, c.get('operatorId'))
    switch (result.kind) {
      case 'saved':
        return c.json({ ok: true, contact: result.contact, changed: result.changed })
      case 'not_found':
        return c.json({ error: 'not found' }, 404)
      case 'empty':
        return c.json({ error: 'Keep a name, phone or email.' }, 400)
      case 'stale':
        return c.json({ error: 'Someone else changed this contact. Here is what it says now.', contact: result.contact }, 409)
      case 'duplicate': {
        const who = `${result.other.name ?? 'Another contact'}${result.other.archived ? ' (deleted)' : ''}`
        const what = result.field === 'phone' ? 'phone number' : 'email'
        return c.json({ error: `${who} already has this ${what}.`, duplicate: result.other }, 409)
      }
    }
  })

  // Set (or clear) the contact owner. A person picks the owner; this is NOT an AI
  // tool. The database write refuses anyone without access to this location; the
  // follow-up read only decides which reason to give: 400 for someone not on this
  // team, 404 for a contact not in this location.
  app.put('/:id/owner', zValidator('json', contactOwnerSchema), async (c) => {
    const loc = c.get('locationId')
    const { ownerId } = c.req.valid('json')
    const id = c.req.param('id')
    const before = await assigneeBefore(deps, 'contact', loc, id)
    const contact = await new ContactsRepo(deps.db, loc).setOwner(id, ownerId)
    if (contact) {
      await tellAssigned(deps, { what: 'contact', loc, id, to: ownerId, before, by: c.get('operatorId') })
      return c.json({ ok: true, contact })
    }
    if (ownerId && !(await new OperatorsRepo(deps.db).hasAccess(ownerId, loc))) {
      return c.json({ error: 'Pick someone on this team.' }, 400)
    }
    return c.json({ error: 'not found' }, 404)
  })

  // Set (or clear) who sent this contact. A person picks it; NOT an AI tool.
  // Contract: workflows/contact-referral/CONTEXT.md
  app.put('/:id/referrer', zValidator('json', referrerSchema), async (c) => {
    const { contactId } = c.req.valid('json')
    const id = c.req.param('id')
    if (contactId === id) return c.json({ error: 'A contact cannot refer themselves.' }, 400)
    const repo = new ContactsRepo(deps.db, c.get('locationId'))
    const contact = await repo.setReferrer(id, contactId)
    if (contact) return c.json({ ok: true, contact })
    if (await repo.get(id)) return c.json({ error: 'Pick a contact from this business.' }, 400)
    return c.json({ error: 'not found' }, 404)
  })

  app.get('/:id/notes', async (c) => {
    const loc = c.get('locationId')
    const notes = await new ContactNotesRepo(deps.db, loc).listByContact(c.req.param('id'))
    return c.json({ notes })
  })

  app.post('/:id/notes', zValidator('json', createNoteSchema), async (c) => {
    const loc = c.get('locationId')
    const { body, author } = c.req.valid('json')
    const note = await new ContactNotesRepo(deps.db, loc).create({
      contactId: c.req.param('id'),
      body,
      author: author ?? null,
    })
    return c.json({ ok: true, note }, 201)
  })

  app.patch('/:id/notes/:noteId', zValidator('json', patchNoteSchema), async (c) => {
    const loc = c.get('locationId')
    const note = await new ContactNotesRepo(deps.db, loc).update(
      c.req.param('id'),
      c.req.param('noteId'),
      c.req.valid('json'),
    )
    if (!note) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, note })
  })

  app.delete('/:id/notes/:noteId', async (c) => {
    const loc = c.get('locationId')
    const ok = await new ContactNotesRepo(deps.db, loc).remove(
      c.req.param('id'),
      c.req.param('noteId'),
    )
    if (!ok) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true })
  })

  // The automations this person is in right now.
  app.get('/:id/automations', async (c) => {
    const automations = await new WorkflowRunsRepo(deps.db, c.get('locationId')).activeForContact(c.req.param('id'))
    return c.json({ automations })
  })

  app.get('/:id/tasks', async (c) => {
    const loc = c.get('locationId')
    const tasks = await new ContactTasksRepo(deps.db, loc).listByContact(c.req.param('id'))
    return c.json({ tasks })
  })

  app.post('/:id/tasks', zValidator('json', createTaskSchema), async (c) => {
    const loc = c.get('locationId')
    const { title, body, dueAt, assigneeId, priority, repeat } = c.req.valid('json')
    const task = await new ContactTasksRepo(deps.db, loc).createByPerson({
      contactId: c.req.param('id'),
      title,
      body: body ?? null,
      dueAt: dueAt ?? null,
      assigneeId: assigneeId ?? null,
      priority,
      repeat,
    })
    if (task) {
      await tellAssigned(deps, { what: 'task', loc, id: task.id, to: assigneeId, by: c.get('operatorId') })
      return c.json({ ok: true, task }, 201)
    }
    if (assigneeId && !(await new OperatorsRepo(deps.db).hasAccess(assigneeId, loc))) {
      return c.json({ error: 'Pick someone on this team.' }, 400)
    }
    return c.json({ error: 'not found' }, 404)
  })

  app.patch('/:id/tasks/:taskId', zValidator('json', patchTaskSchema), async (c) => {
    const loc = c.get('locationId')
    const before = await assigneeBefore(deps, 'task', loc, c.req.param('taskId'))
    const task = await new ContactTasksRepo(deps.db, loc).update(
      c.req.param('id'),
      c.req.param('taskId'),
      c.req.valid('json'),
    )
    if (!task) {
      const { assigneeId } = c.req.valid('json')
      if (assigneeId && !(await new OperatorsRepo(deps.db).hasAccess(assigneeId, loc))) {
        return c.json({ error: 'Pick someone on this team.' }, 400)
      }
      return c.json({ error: 'not found' }, 404)
    }
    await tellAssigned(deps, { what: 'task', loc, id: task.id, to: c.req.valid('json').assigneeId, before, by: c.get('operatorId') })
    // Marking a repeating task done makes the next one, once (workflows/task-repeat/CONTEXT.md).
    if (c.req.valid('json').completed === true && task.completed_at && task.repeat !== 'none') {
      await new ContactTasksRepo(deps.db, loc).repeatNext(task.contact_id, task.id)
    }
    // Marking it done starts the "Task completed" automations. The key is the task and
    // the time it was first marked done, so marking it done again starts nothing new,
    // and if the first start failed, marking it done again starts it.
    if (c.req.valid('json').completed === true && task.completed_at) {
      await markDealtWith(deps, { locationId: loc, screen: 'task', id: task.id })
      await deps.dispatch?.({
        ...taskCompletedEvent(loc, { id: task.id, contact_id: task.contact_id, completed_at: task.completed_at }),
        actorId: c.get('operatorId'),
      })
    }
    return c.json({ ok: true, task })
  })

  app.delete('/:id/tasks/:taskId', async (c) => {
    const loc = c.get('locationId')
    const ok = await new ContactTasksRepo(deps.db, loc).remove(
      c.req.param('id'),
      c.req.param('taskId'),
    )
    if (!ok) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true })
  })

  // Tag the contact (the "Add tag" control on the record). Idempotent: re-adding
  // a present tag is a no-op. Returns the updated contact so the UI re-renders
  // its chips. 404 if the contact is not in this location.
  app.post('/:id/tags', zValidator('json', contactTagSchema), async (c) => {
    const loc = c.get('locationId')
    const tag = c.req.valid('json').tag
    const { contact, addId } = await new ContactsRepo(deps.db, loc).addTagReporting(
      c.req.param('id'),
      tag,
      'manual',
    )
    if (!contact) return c.json({ error: 'not found' }, 404)
    // Only a tag the contact didn't have starts the "Tag added" automations.
    if (addId) await deps.dispatch?.({ ...tagAddedEvent(loc, contact.id, tag, addId), actorId: c.get('operatorId') })
    return c.json({ ok: true, contact })
  })

  // Untag the contact (the chip's remove control). The tag travels URL-encoded in
  // the path; idempotent — removing an absent tag still returns the contact.
  app.delete('/:id/tags/:tag', async (c) => {
    const loc = c.get('locationId')
    const contact = await new ContactsRepo(deps.db, loc).removeTag(
      c.req.param('id'),
      c.req.param('tag'),
    )
    if (!contact) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, contact })
  })

  // Set one custom-field value on the contact (the contact record's "Custom
  // Fields" editor). The field key travels URL-encoded in the path; the value is
  // coerced by the field's declared type, and a null or empty value clears it. One
  // that does not fit is refused, so it never wipes what was there. 404 if the
  // key has no definition in this location, or the contact is not in it.
  app.put('/:id/custom-fields/:key', zValidator('json', customFieldValueSchema), async (c) => {
    const loc = c.get('locationId')
    const key = c.req.param('key')
    const field = await new CustomFieldsRepo(deps.db, loc).getByKey(key)
    if (!field) return c.json({ error: 'unknown field' }, 404)
    const raw = c.req.valid('json').value
    const clears = raw === null || raw === undefined || String(raw).trim() === ''
    const coerced = clears || field.type === 'checkbox' ? coerceCustomFieldValue(field.type, raw) : valueFor(field, raw)
    if (coerced === null && !clears) return c.json({ error: `Check the value for ${field.label}.` }, 400)
    const contact = await new ContactsRepo(deps.db, loc).setCustomField(
      c.req.param('id'),
      key,
      coerced,
    )
    if (!contact) return c.json({ error: 'not found' }, 404)
    return c.json({ ok: true, contact })
  })

  return app
}
