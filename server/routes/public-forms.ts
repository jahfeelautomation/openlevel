import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import type { WorkflowDispatch } from '../jobs/workflow-dispatcher'
import { eventKey, tagAddedEvent } from '../lib/event-key'
import { renderFormNotFound, renderFormPage } from '../lib/form-page'
import { readFields } from '../lib/page-html'
import { type LeadAlertInput, type LeadAlertResult, sendLeadAlert } from '../lib/sending/lead-alert'
import { ContactsRepo } from '../repos/contacts-repo'
import { FormSubmissionsRepo } from '../repos/form-submissions-repo'
import { FormsRepo } from '../repos/forms-repo'
import { LocationsRepo } from '../repos/locations-repo'
import { TimelineRepo } from '../repos/timeline-repo'

const submitSchema = z.object({
  values: z.record(z.string(), z.string()).default({}),
})

/**
 * Public, UNAUTHENTICATED standalone forms — mounted at `/api/public/forms`
 * BEFORE the operatorAuth boundary, so it reads the location from the URL
 * (`:loc`) itself. A form is single-page (no `:path`, no `next`), unlike a
 * funnel:
 *
 *   GET  /:loc/:slug         → a published form (visitor render)
 *   POST /:loc/:slug/submit  → capture a lead off the form
 *
 * The submit runs the same capture keystone as a funnel — upsert a contact,
 * apply the form's tag, bump the honest counter, log a timeline event, dispatch
 * `contact_created` — and ADDITIONALLY STORES the raw submission in
 * form_submissions, the capability that distinguishes a form from a funnel step
 * (which only counts). Only published forms are reachable.
 */
export function publicFormsRoute(deps: {
  db: Database
  /** Fired after a capture so live workflows enroll the new lead. */
  dispatch?: WorkflowDispatch
  /** Other sites allowed to post to these forms from a browser. Defaults to PUBLIC_FORM_ORIGINS. */
  allowedOrigins?: string[]
  /** Texts the owner about the new lead (workflows/lead-alert/CONTEXT.md). Defaults to sendLeadAlert. */
  leadAlert?: (db: Database, input: LeadAlertInput) => Promise<LeadAlertResult>
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  // A form embedded on another site (for example your marketing site) posts here from the browser, which needs
  // CORS. Only the origins you list are allowed; with none listed, no other site can post from a browser.
  const origins = deps.allowedOrigins ?? formOrigins(process.env.PUBLIC_FORM_ORIGINS)
  if (origins.length) {
    app.use(
      '*',
      cors({ origin: origins, allowMethods: ['GET', 'POST', 'OPTIONS'], allowHeaders: ['Content-Type'], maxAge: 86400 }),
    )
  }

  /** The location's branding color (for the CTA + accents), or undefined. */
  async function brandColor(loc: string): Promise<string | undefined> {
    const location = await new LocationsRepo(deps.db).getById(loc)
    const color = location?.branding.color
    return typeof color === 'string' ? color : undefined
  }

  // A published form renders as a real, hostable HTML landing page. Unpublished
  // or unknown → a styled 404 page.
  app.get('/:loc/:slug', async (c) => {
    const loc = c.req.param('loc')
    const slug = c.req.param('slug')
    const form = await new FormsRepo(deps.db, loc).getBySlug(slug)
    if (!form || form.status !== 'published') return c.html(renderFormNotFound(), 404)
    return c.html(renderFormPage(form, { brandColor: await brandColor(loc) }))
  })

  app.post('/:loc/:slug/submit', zValidator('json', submitSchema), async (c) => {
    const loc = c.req.param('loc')
    const slug = c.req.param('slug')
    const { values } = c.req.valid('json')

    const formsRepo = new FormsRepo(deps.db, loc)
    const form = await formsRepo.getBySlug(slug)
    if (!form || form.status !== 'published') return c.json({ error: 'not found' }, 404)

    // Validate every required field the form declares is present.
    for (const field of readFields(form.content)) {
      if (field.required && !values[field.name]?.trim()) {
        return c.json({ error: 'missing required field', field: field.name }, 400)
      }
    }

    // Capture the lead. Known field names map onto contact identity; the full
    // raw values map is preserved on the stored submission below.
    const contactsRepo = new ContactsRepo(deps.db, loc)
    const contact = await contactsRepo.upsertByMatch(
      {
        name: values.full_name ?? values.name,
        email: values.email,
        phone: values.phone,
      },
      `form:${slug}`,
    )

    const tag = typeof form.content.tag === 'string' ? form.content.tag : undefined
    if (tag) {
      const { addId } = await contactsRepo.addTagReporting(contact.id, tag, `form:${slug}`)
      if (addId) await deps.dispatch?.(tagAddedEvent(loc, contact.id, tag, addId))
    }

    // STORE the submission — the form's distinguishing capability. The operator
    // submissions viewer reads these raw values back per form.
    const submission = await new FormSubmissionsRepo(deps.db, loc).create({
      formId: form.id,
      contactId: contact.id,
      values,
    })

    await formsRepo.incrementSubmissions(form.id)
    await new TimelineRepo(deps.db, loc).add({
      actor: { type: 'public' },
      contactId: contact.id,
      type: 'form_submission',
      refTable: 'forms',
      refId: form.id,
      payload: { form: slug },
    })

    // Drive the capture → automation loop: a live contact_created workflow runs.
    await deps.dispatch?.({
      locationId: loc,
      triggerType: 'contact_created',
      contactId: contact.id,
      eventKey: eventKey('contact_created', 'form_submission', submission.id),
    })

    // Text the owner's own cell, if they saved one. Never blocks or fails the lead's submit.
    try {
      const alert = await (deps.leadAlert ?? sendLeadAlert)(deps.db, {
        locationId: loc,
        formName: form.name,
        contactId: contact.id,
        values,
      })
      if (!alert.sent && alert.reason !== 'no lead alert number saved' && alert.reason !== 'test submission') {
        console.warn(`[lead-alert] ${loc} form=${slug} not sent: ${alert.reason}`)
      }
    } catch (err) {
      console.warn(`[lead-alert] ${loc} form=${slug} failed: ${err instanceof Error ? err.message : 'error'}`)
    }

    return c.json({ ok: true, contactId: contact.id })
  })

  return app
}

/** PUBLIC_FORM_ORIGINS: comma-separated origins such as `https://example.com,https://www.example.com`. */
export function formOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\/[^/\s]+$/.test(o))
}
