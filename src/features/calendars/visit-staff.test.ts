import { ApiError, type Appointment } from '../../lib/api'
import { staffChoices, whyNotSaved, withSaved } from './appointment-meta'

const team = [{ id: 'zoe', name: 'Zoe' }, { id: 'al', name: null }]

describe('who is doing a visit', () => {
  it('offers nobody, then everyone on the team', () => {
    expect(staffChoices(team, { assignee: 'zoe', assignee_name: 'Zoe' })).toEqual([
      { id: '', label: 'Nobody picked' },
      { id: 'zoe', label: 'Zoe' },
      { id: 'al', label: 'No name' },
    ])
  })

  it('still shows someone who has left the team', () => {
    expect(staffChoices(team, { assignee: 'mia', assignee_name: 'Mia' }).at(-1)).toEqual({ id: 'mia', label: 'Mia (not on this team now)' })
    expect(staffChoices(team, { assignee: 'gone', assignee_name: null }).at(-1)).toEqual({ id: 'gone', label: 'Someone (not on this team now)' })
  })

  it('says so when a pick may not have been saved', () => {
    expect(whyNotSaved('person', new Error('offline'))).toBe("We couldn't confirm who is doing this visit. Refresh the page to see what's saved.")
    expect(whyNotSaved('person', new ApiError(400, 'Pick someone on this team.'))).toBe('Pick someone on this team.')
  })
})

describe('a saved visit', () => {
  const before = { id: 'v1', status: 'scheduled', assignee: 'gone', assignee_name: 'Pat' } as Appointment
  const other = { id: 'v2', status: 'scheduled' } as Appointment

  it('keeps the names the answer leaves out', () => {
    const saved = { id: 'v1', status: 'confirmed', assignee: 'gone' } as Appointment
    expect(withSaved([before, other], saved)).toEqual([{ ...before, status: 'confirmed' }, other])
  })

  it('does not put the old name on a new person', () => {
    const saved = { id: 'v1', status: 'confirmed', assignee: 'al' } as Appointment
    expect(withSaved([before], saved)[0]?.assignee_name).toBeUndefined()
  })
})
