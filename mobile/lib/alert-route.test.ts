import { describe, expect, it } from 'vitest'
import { alertPath, alertData, silentPush } from './alert-route'

describe('alertPath', () => {
  it('opens the contact list when several contacts were handed over at once', () => {
    expect(alertPath({ screen: 'contacts' })).toBe('/contacts')
  })

  it.each([
    [{ screen: 'conversation', id: 'v1' }, '/conversation/v1'],
    [{ screen: 'contact', id: 'c1' }, '/contact/c1'],
    [{ screen: 'appointment', id: 'a1' }, '/appointment/a1'],
    [{ screen: 'deal', id: 'd1' }, '/deal/d1'],
    [{ screen: 'task', id: 't1', contactId: 'c1' }, '/contact/c1'],
    [{ screen: 'task', id: 't1' }, '/tasks'],
    [{ screen: 'calls' }, '/calls'],
    [{ screen: 'reviews' }, '/reviews'],
    [{ screen: 'today' }, '/'],
  ])('%j opens %s', (data, path) => {
    expect(alertPath(data)).toBe(path)
  })

  it('opens the bell for a screen this version of the app does not have', () => {
    expect(alertPath({ screen: 'spaceship', id: 'x' })).toBe('/notifications')
    expect(alertPath({ screen: 'invoice', id: 'i1' })).toBe('/notifications')
    expect(alertPath({ screen: 'conversation' })).toBe('/notifications')
    expect(alertPath(undefined)).toBe('/notifications')
  })

  it('goes on to the call or the message when that button was pressed', () => {
    const data = { screen: 'contact', id: 'c1' }
    expect(alertPath(data, 'call')).toBe('/contact/c1?then=call')
    expect(alertPath(data, 'text')).toBe('/contact/c1?then=text')
    expect(alertPath(data, 'expo.modules.notifications.actions.DEFAULT')).toBe('/contact/c1')
    expect(alertPath({ screen: 'spaceship' }, 'call')).toBe('/notifications')
  })

  it('never lets an id change which screen opens', () => {
    expect(alertPath({ screen: 'contact', id: '../deal/d1?x=1' })).toBe('/contact/..%2Fdeal%2Fd1%3Fx%3D1')
  })
})

describe('silentPush', () => {
  const want = { gone: ['n1', 'n2'], unread: 3 }

  it('reads the Android shape', () => {
    expect(silentPush({ notification: null, data: { dataString: JSON.stringify(want) } })).toEqual(want)
  })

  it('reads the iPhone shape', () => {
    expect(silentPush({ notification: null, data: { body: want }, aps: {} })).toEqual(want)
    expect(silentPush({ notification: null, data: { ...want } })).toEqual(want)
  })

  it('reads "clear everything"', () => {
    expect(silentPush({ data: { dataString: '{"gone":"all","unread":0}' } })).toEqual({ gone: 'all', unread: 0 })
  })

  it('leaves an ordinary alert alone', () => {
    expect(silentPush({ data: { dataString: '{"screen":"contact","id":"c1"}' } })).toBeNull()
    expect(silentPush({ data: { dataString: 'not json' } })).toBeNull()
    expect(silentPush(null)).toBeNull()
  })
})

describe('alertData', () => {
  const data = { screen: 'conversation', id: 'v1', notificationId: 'a1' }

  it('reads what an alert carries, as an object or as the text Android hands a closed app', () => {
    expect(alertData({ data })).toEqual(data)
    expect(alertData({ dataString: JSON.stringify(data) })).toEqual(data)
  })

  it('gives nothing for an alert without any, instead of failing', () => {
    for (const content of [undefined, {}, { dataString: 'not json' }, { data: null }]) expect(alertData(content)).toEqual({})
  })
})
