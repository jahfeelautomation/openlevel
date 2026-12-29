/** The sums and wording behind Dashboard, Templates and Trigger Links. lib/sections.test.ts holds them to the website's. */
import { money } from './format'

export interface Stage { id: string; name: string; count: number; valueCents: number }
export interface Summary {
  contacts: number
  openOpportunities: { count: number; valueCents: number }
  wonOpportunities: { count: number; valueCents: number }
  upcomingAppointments: number
  campaignsSent: number
  messagesSent: number
  pipeline: { id: string; name: string; stages: Stage[] } | null
}

export const dashboardCards = (s: Summary) => [
  { key: 'contacts', label: 'Contacts', value: String(s.contacts), detail: 'Total contacts', path: '/contacts' },
  { key: 'open', label: 'Open deals', value: String(s.openOpportunities.count), detail: 'Open in pipeline', path: '/pipelines' },
  { key: 'value', label: 'Pipeline value', value: money(s.openOpportunities.valueCents), detail: 'Open deal value', path: '/pipelines' },
  { key: 'won', label: 'Won value', value: money(s.wonOpportunities.valueCents), detail: `${s.wonOpportunities.count} closed won`, path: '/pipelines' },
  { key: 'visits', label: 'Appointments', value: String(s.upcomingAppointments), detail: 'Scheduled ahead', path: '/calendar' },
  {
    key: 'sent', label: 'Messages sent', value: String(s.messagesSent),
    detail: `${s.campaignsSent} ${s.campaignsSent === 1 ? 'campaign' : 'campaigns'} sent`, path: '/inbox',
  },
] as const

/** Each stage with how long its bar is, against the stage worth the most. */
export function stageBars(stages: Stage[]) {
  const most = Math.max(0, ...stages.map((s) => s.valueCents))
  return stages.map((s) => ({ ...s, percent: most ? Math.round((s.valueCents / most) * 100) : 0 }))
}

export interface Named { first_name: string | null; last_name: string | null; name: string | null }

export const MERGE_FIELDS = [
  { token: '{{first_name}}', label: 'First name' },
  { token: '{{last_name}}', label: 'Last name' },
  { token: '{{name}}', label: 'Full name' },
]

export const SAMPLE_CONTACT: Named = { first_name: 'Derek', last_name: 'Sull', name: 'Jordan Doe' }

/** What a message looks like once a contact's details are filled in. Unknown fields stay as written. */
export function renderTemplate(body: string, contact: Named | null, customValues: Record<string, string> = {}): string {
  const words = (contact?.name ?? '').trim().split(/\s+/).filter(Boolean)
  const values: Record<string, string> = {
    first_name: contact?.first_name?.trim() || (words[0] ?? ''),
    last_name: contact?.last_name?.trim() || words.slice(1).join(' '),
    name: contact?.name ?? '',
    full_name: contact?.name ?? '',
  }
  return body
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (written, raw: string) => {
      const key = raw.toLowerCase()
      const custom = key.startsWith('custom_values.') ? key.slice('custom_values.'.length) : null
      return (custom === null ? values[key] : customValues[custom]) ?? written
    })
    .replace(/ {2,}/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .trim()
}

export interface TriggerLink {
  id: string
  name: string
  slug: string
  destination_url: string
  clicks: number
  contacts: number
  last_clicked_at: string | null
  link: string
}

export const linkTotals = (links: Pick<TriggerLink, 'clicks' | 'last_clicked_at'>[]) => ({
  links: links.length,
  clicks: links.reduce((sum, l) => sum + l.clicks, 0),
  clickedLinks: links.filter((l) => l.clicks > 0).length,
  lastClickedAt: links.reduce<string | null>(
    (last, l) => (l.last_clicked_at && (!last || Date.parse(l.last_clicked_at) > Date.parse(last)) ? l.last_clicked_at : last),
    null,
  ),
})

export const prettyUrl = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
