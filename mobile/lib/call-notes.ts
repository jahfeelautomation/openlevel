import { at } from './when'

/** A note and next step suggested from a call or a conversation, waiting on a person. */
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
  words: string
}

export const dueAt = (day: string | null): Date | null => (day ? at(day, '09:00') : null)

/** What to save, or null when the person left nothing. */
export function answerFor(note: string, step: string, due: Date | null) {
  const nextStep = step.trim() || null
  const kept = note.trim() || null
  return kept || nextStep ? { note: kept, nextStep, dueAt: (nextStep && due?.toISOString()) || null } : null
}
