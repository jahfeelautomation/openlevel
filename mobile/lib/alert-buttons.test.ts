import { describe, expect, it } from 'vitest'
import { ALERT_BUTTONS, buttonRequest, opensApp, snoozeCopy } from './alert-buttons'

const loc = { locationId: 'shop', notificationId: 'alert-1' }

describe('alert buttons', () => {
  it('has a set for every name the server sends', () => {
    expect(Object.keys(ALERT_BUTTONS).sort()).toEqual(['booking', 'draft', 'message', 'person', 'task'])
  })

  it('fits what an iPhone shows', () => {
    for (const set of Object.values(ALERT_BUTTONS)) expect(set.length).toBeLessThanOrEqual(4)
  })
})

describe('buttonRequest', () => {
  it('sends a typed reply once, even if the phone reports the press twice', () => {
    const data = { ...loc, screen: 'conversation', id: 'v1' }
    const first = buttonRequest('reply', data, '  On my way  ')
    expect(first).toEqual({
      method: 'POST', path: '/api/loc/shop/conversations/v1/messages',
      body: { body: 'On my way', sendKey: 'alert-reply-alert-1' },
    })
    expect(buttonRequest('reply', data, 'On my way')).toEqual(first)
  })

  it('does not send an empty reply', () => {
    expect(buttonRequest('reply', { ...loc, screen: 'conversation', id: 'v1' }, '   ')).toBeNull()
  })

  it('marks a task done', () => {
    expect(buttonRequest('done', { ...loc, screen: 'task', id: 't1', contactId: 'c1' })).toEqual({
      method: 'PATCH', path: '/api/loc/shop/contacts/c1/tasks/t1', body: { completed: true },
    })
  })

  it('confirms a booking', () => {
    expect(buttonRequest('confirm', { ...loc, screen: 'appointment', id: 'a1' })).toEqual({
      method: 'PATCH', path: '/api/loc/shop/calendars/appointments/a1', body: { status: 'confirmed', was: 'scheduled' },
    })
  })

  it('turns down an AI reply', () => {
    expect(buttonRequest('reject', { ...loc, screen: 'conversation', id: 'v1', draftId: 'd1' })).toEqual({
      method: 'POST', path: '/api/loc/shop/conversations/v1/reply-drafts/d1/reject', body: {},
    })
  })

  it('marks the alert read', () => {
    expect(buttonRequest('read', { ...loc, screen: 'conversation', id: 'v1' })).toEqual({
      method: 'POST', path: '/api/notifications/read', body: { ids: ['alert-1'] },
    })
  })

  it('does nothing when the alert is missing what the button needs', () => {
    expect(buttonRequest('done', { ...loc, screen: 'task', id: 't1' })).toBeNull()
    expect(buttonRequest('confirm', { screen: 'appointment', id: 'a1' })).toBeNull()
    expect(buttonRequest('reply', undefined, 'hi')).toBeNull()
    expect(buttonRequest('nonsense', { ...loc, id: 'x' })).toBeNull()
  })
})

describe('opensApp', () => {
  it('opens the app to check an AI reply, call or text, and not for the quick ones', () => {
    expect(['review', 'call', 'text'].map(opensApp)).toEqual([true, true, true])
    expect(['reply', 'done', 'confirm', 'reject', 'read', 'snooze'].map(opensApp)).toEqual(Array(6).fill(false))
  })

  it('opens the app for a plain tap', () => {
    expect(opensApp('expo.modules.notifications.actions.DEFAULT')).toBe(true)
  })
})

describe('snoozeCopy', () => {
  it('brings the same alert back with its buttons', () => {
    const data = { ...loc, screen: 'task', id: 't1', contactId: 'c1' }
    expect(snoozeCopy({ title: 'Task due', body: 'Call Ana', data, categoryIdentifier: 'task' })).toEqual({
      title: 'Task due', body: 'Call Ana', data, categoryIdentifier: 'task', sound: true,
    })
  })
})
