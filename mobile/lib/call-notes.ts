import { keptFields, type SuggestedField } from './custom-fields'
import { at } from './when'

/** A note, next step and field values suggested from a call or a conversation, waiting on a person. */
export interface CallNote {
  id: string
  contact_id: string
  contact_name: string | null
  in_charge?: string | null
  source: 'call' | 'messages'
  conversation_id: string | null
  direction: string
  called_at: string
  note: string | null
  next_step: string | null
  due_on: string | null
  quote: string | null
  fields: SuggestedField[]
  words: string
}

export const dueAt = (day: string | null): Date | null => (day ? at(day, '09:00') : null)

/** What to save, or null when the person left nothing. */
export function answerFor(note: string, step: string, due: Date | null, values: Record<string, string> = {}) {
  const nextStep = step.trim() || null
  const kept = note.trim() || null
  const fields = keptFields(values)
  return kept || nextStep || Object.keys(fields).length ? { note: kept, nextStep, dueAt: (nextStep && due?.toISOString()) || null, fields } : null
}
