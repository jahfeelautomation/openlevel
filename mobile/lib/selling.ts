import { amountText, dollars } from './deals'
import { money } from './format'

/** Proposals and affiliates: the website's rules (src/features/proposals, affiliates). Amounts are cents. */
export interface Line { description: string; quantity: number; unit_amount: number }
export interface ProposalContent { intro?: string; terms?: string; signer_role?: string; line_items?: unknown; [key: string]: unknown }
/** A line as it is typed. */
export interface LineDraft { description: string; quantity: string; price: string }
export interface Program { commission_type: string; commission_value: number | string }

const number = (value: unknown) => (Number.isFinite(value) ? Number(value) : 0)

function lines(content: ProposalContent): Line[] {
  if (!Array.isArray(content.line_items)) return []
  return content.line_items.map((line: Partial<Line> | null) => ({
    description: typeof line?.description === 'string' ? line.description : '',
    quantity: number(line?.quantity),
    unit_amount: number(line?.unit_amount),
  }))
}

export const addUp = (list: Line[]) => list.reduce((sum, line) => sum + line.quantity * line.unit_amount, 0)
export const total = (content: ProposalContent) => addUp(lines(content))

export const lineDrafts = (content: ProposalContent): LineDraft[] =>
  lines(content).map((line) => ({ description: line.description, quantity: String(line.quantity), price: amountText(line.unit_amount) }))

/** The typed lines, or null when an amount or a quantity cannot be read. */
export function linesToSave(drafts: LineDraft[]): Line[] | null {
  const list = drafts.map((draft) => ({
    description: draft.description.trim(),
    quantity: /^\d+(\.\d+)?$/.test(draft.quantity.trim()) ? Number(draft.quantity) : null,
    unit_amount: dollars(draft.price),
  }))
  return list.some((line) => line.quantity === null || line.unit_amount === null) ? null : (list as Line[])
}

const STATUS: Record<string, string> = { draft: 'Draft', sent: 'Sent', viewed: 'Viewed', signed: 'Signed', declined: 'Declined' }
export const proposalStatus = (status: string) => STATUS[status] ?? status

export function sendBlock(changed: boolean, count: number): string | null {
  if (changed) return 'Save your changes first.'
  return count ? null : 'Add a line first.'
}

/** What a sale earns the affiliate. The server works it out again and keeps its own answer. */
export function commission(program: Program, sale: number): number {
  const value = Number(program.commission_value)
  if (!(value > 0)) return 0
  if (program.commission_type === 'percent') return Math.round((sale * value) / 100)
  return program.commission_type === 'flat' ? Math.round(value) : 0
}

export const rateLabel = (program: Program) =>
  program.commission_type === 'flat' ? `${money(program.commission_value)} flat per sale` : `${Number(program.commission_value)}% per sale`

/** The rate to save: a percentage as typed, a flat amount in cents, null when it cannot be read. */
export function rate(type: string, text: string): number | null {
  if (!text.trim()) return null
  if (type === 'flat') return dollars(text)
  const plain = text.trim().replace(/\s*%$/, '')
  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : null
}
