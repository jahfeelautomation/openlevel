import { describe, expect, it } from 'vitest'
import * as webTemplates from '../../src/features/templates/templates-meta'
import * as webLinks from '../../src/features/trigger-links/trigger-links-meta'
import { dashboardCards, linkTotals, MERGE_FIELDS, prettyUrl, renderTemplate, SAMPLE_CONTACT, stageBars } from './sections'

const summary = {
  contacts: 12,
  openOpportunities: { count: 3, valueCents: 450000 },
  wonOpportunities: { count: 1, valueCents: 120000 },
  upcomingAppointments: 2,
  campaignsSent: 1,
  messagesSent: 40,
  pipeline: { id: 'p', name: 'Sales', stages: [{ id: 'a', name: 'New', count: 2, valueCents: 100 }, { id: 'b', name: 'Won', count: 1, valueCents: 400 }] },
}

describe('Dashboard', () => {
  it('shows the six numbers the website shows, in its order', () => {
    expect(dashboardCards(summary).map((c) => [c.label, c.value, c.detail])).toEqual([
      ['Contacts', '12', 'Total contacts'],
      ['Open deals', '3', 'Open in pipeline'],
      ['Pipeline value', '$4,500', 'Open deal value'],
      ['Won value', '$1,200', '1 closed won'],
      ['Appointments', '2', 'Scheduled ahead'],
      ['Messages sent', '40', '1 campaign sent'],
    ])
  })
  it('sizes each stage against the biggest one, and never divides by zero', () => {
    expect(stageBars(summary.pipeline.stages).map((s) => s.percent)).toEqual([25, 100])
    expect(stageBars([{ id: 'a', name: 'New', count: 0, valueCents: 0 }])[0].percent).toBe(0)
  })
})

describe('Templates', () => {
  it('offers the same merge fields', () => {
    expect(MERGE_FIELDS).toEqual(webTemplates.MERGE_FIELDS)
  })
  it.each([
    'Hi {{first_name}}, this is {{name}}.',
    'Hi {{ First_Name }} , call {{custom_values.phone}} or {{custom_values.missing}} {{unknown}}',
    '',
  ])('previews %j the same way', (body) => {
    const values = { phone: '555-0142' }
    for (const contact of [SAMPLE_CONTACT, { first_name: null, last_name: null, name: 'Sam Smith' }, null])
      expect(renderTemplate(body, contact, values)).toBe(webTemplates.renderTemplate(body, contact, values))
  })
})

describe('Trigger links', () => {
  const link = (clicks: number, last_clicked_at: string | null) => ({ clicks, last_clicked_at }) as never
  it('adds clicks up the same way', () => {
    for (const links of [[], [link(0, null)], [link(2, '2026-12-01T00:00:00Z'), link(3, '2026-12-05T00:00:00Z'), link(0, null)]])
      expect(linkTotals(links)).toEqual(webLinks.triggerLinkTotals(links))
  })
  it('shortens an address the same way', () => {
    for (const url of ['https://a.example/offer/', 'HTTP://b.example', 'c.example/x'])
      expect(prettyUrl(url)).toBe(webLinks.prettyUrl(url))
  })
})
