import { describe, expect, it } from 'vitest'
import { refusal } from './refusal'

describe('what the phone says when the server refuses', () => {
  it('passes on the reason and the status', () => {
    expect(refusal(409, { error: 'This invoice is void.' })).toMatchObject({ status: 409, message: 'This invoice is void.' })
  })
  it('says so plainly when the reason is a list of field problems', () => {
    expect(refusal(400, { success: false, error: { name: 'ZodError', issues: [] } }).message).toBe('OpenLevel could not accept that. Check what you typed.')
  })
  it('has something to say when there is no reason at all', () => {
    expect(refusal(500, null).message).toBe('An error occurred')
  })
})
