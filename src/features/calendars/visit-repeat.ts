import type { Appointment, NewAppointment } from '../../lib/api'

// Repeating visits. The rules are in workflows/appointments/CONTEXT.md.

export type RepeatChoice = '' | NonNullable<NewAppointment['repeat']>['every']

export const REPEAT_CHOICES: { id: RepeatChoice; label: string }[] = [
  { id: '', label: 'Does not repeat' },
  { id: 'week', label: 'Every week' },
  { id: 'two_weeks', label: 'Every 2 weeks' },
  { id: 'month', label: 'Every month' },
]
export const MOST_VISITS = 52

export const repeatOf = (every: RepeatChoice, times: number): NewAppointment['repeat'] =>
  every ? { every, times } : undefined

/** True when this visit is still to come and is one of a repeat. */
export const canCancelRest = (a: Pick<Appointment, 'series_id' | 'status' | 'arrived_at'>): boolean =>
  a.series_id !== null && !a.arrived_at && (a.status === 'scheduled' || a.status === 'confirmed')
