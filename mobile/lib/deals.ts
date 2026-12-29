/** The deal board on a phone: one list, stage by stage, instead of columns. */
export interface Stage {
  id: string
  name: string
}

export interface Pipeline {
  id: string
  name: string
  stages: Stage[]
}

export interface Deal {
  id: string
  pipeline_id: string
  stage_id: string
  contact_id: string | null
  contact_name: string | null
  name: string
  value_cents: number
  status: string
  source: string | null
  assignee: string | null
  lost_reason?: string | null
  /** The last contact, when an open deal has gone quiet. */
  quiet_since?: string | null
  updated_at: string
}

/** How long an open deal has gone without contact, or null when it is not quiet (src/features/opportunities/quiet.ts). */
export function quietText(since: string | null | undefined, now: Date): string | null {
  if (!since) return null
  return `No contact for ${Math.floor((now.getTime() - Date.parse(since)) / 86_400_000)} days`
}

export type Show = 'open' | 'won' | 'lost'

export interface BoardSection {
  id: string
  title: string
  cents: number
  count: number
  data: Deal[]
}

const section = (id: string, title: string, data: Deal[]): BoardSection => ({
  id,
  title,
  cents: data.reduce((sum, deal) => sum + Number(deal.value_cents), 0),
  count: data.length,
  data,
})

export function board(stages: Stage[], deals: Deal[], { show, onlyFor }: { show: Show; onlyFor?: string }): BoardSection[] {
  const mine = onlyFor ? deals.filter((deal) => deal.assignee === onlyFor) : deals
  if (show !== 'open') {
    const done = mine
      .filter((deal) => (show === 'won' ? deal.status === 'won' : deal.status === 'lost' || deal.status === 'abandoned'))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    return [section(show, show === 'won' ? 'Won' : 'Lost', done)]
  }
  const open = mine.filter((deal) => deal.status === 'open')
  const known = new Set(stages.map((stage) => stage.id))
  const strays = open.filter((deal) => !known.has(deal.stage_id))
  return [
    ...stages.map((stage) => section(stage.id, stage.name, open.filter((deal) => deal.stage_id === stage.id))),
    ...(strays.length ? [section('none', 'No stage', strays)] : []),
  ]
}

/** Cents from a typed amount, 0 when left empty, null when it is not an amount. */
export function dollars(text: string): number | null {
  const plain = text.trim().replace(/^\$\s*/, '').replace(/,/g, '')
  if (!plain) return 0
  if (!/^\d{1,10}(\.\d{0,2})?$/.test(plain)) return null
  return Math.round(Number(plain) * 100)
}

/** What to put in the amount box for a deal already saved. */
export const amountText = (cents: number) => (cents ? (cents / 100).toFixed(cents % 100 ? 2 : 0) : '')

export interface DealForm {
  name: string
  amount: string
  assignee: string
  contactId: string | null
}

export function dealEdits(was: Deal, form: DealForm) {
  const name = form.name.trim()
  const cents = dollars(form.amount)
  return {
    ...(name && name !== was.name ? { name } : {}),
    ...(cents !== null && cents !== Number(was.value_cents) ? { valueCents: cents } : {}),
    ...((form.assignee || null) !== was.assignee ? { assignee: form.assignee || null } : {}),
    ...(form.contactId !== was.contact_id ? { contactId: form.contactId } : {}),
  }
}

export function startPipeline(pipelines: Pipeline[], lastId: string | null): Pipeline | null {
  return pipelines.find((pipeline) => pipeline.id === lastId) ?? pipelines[0] ?? null
}

/** Every stage of every pipeline, named with its pipeline. */
export const stageOptions = (pipelines: Pipeline[]) =>
  pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, label: `${s.name} (${p.name})` })))
