import type { Appointment } from '../../lib/api'
import { checkInLine } from './appointment-meta'

const at = (h: number, m: number) => new Date(2026, 0, 5, h, m).toISOString()
const visit = (more: Partial<Appointment> = {}): Appointment => ({
  id: 'a', calendar_id: 'c', contact_id: null, title: 'Roof check', starts_at: at(14, 0), ends_at: at(15, 0), status: 'confirmed',
  location_text: null, notes: null, arrived_at: null, arrived_by_name: null, arrived_lat: null, arrived_lng: null, left_at: null, assignee: null, series_id: null, ...more,
})

describe('checkInLine', () => {
  it('says nothing before anyone checks in', () => {
    expect(checkInLine(visit())).toBeNull()
  })
  it('says who arrived and when, with a map link to the saved place', () => {
    expect(checkInLine(visit({ arrived_at: at(14, 2), arrived_by_name: 'AL', arrived_lat: 33.75, arrived_lng: -84.39 }))).toEqual({
      text: 'AL arrived at 2:02 PM', map: 'https://www.google.com/maps/search/?api=1&query=33.75%2C-84.39',
    })
  })
  it('adds when they left, and gives no map when no place was saved', () => {
    expect(checkInLine(visit({ arrived_at: at(14, 2), left_at: at(14, 50) }))).toEqual({ text: 'Arrived at 2:02 PM, left at 2:50 PM', map: null })
  })
  it('keeps a place that sits exactly on zero', () => {
    expect(checkInLine(visit({ arrived_at: at(14, 2), arrived_lat: 0, arrived_lng: 0 }))?.map).toContain('0%2C0')
  })
})
