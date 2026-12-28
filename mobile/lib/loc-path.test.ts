import { expect, it } from 'vitest'
import { locPath } from './loc-path'

it('builds the same address with or without a leading slash', () => {
  expect(locPath('locA', 'tasks')).toBe('/api/loc/locA/tasks')
  expect(locPath('locA', '/contacts/c1/notes')).toBe('/api/loc/locA/contacts/c1/notes')
})
