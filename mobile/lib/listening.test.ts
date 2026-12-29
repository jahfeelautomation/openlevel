import { describe, expect, it, vi } from 'vitest'
import { createListening } from './listening'

function phoneThat({ allowed = true, onACall = false } = {}) {
  const did: string[] = []
  let ask = Promise.resolve(allowed)
  const listening = createListening({
    allowed: () => ask,
    onACall: () => onACall,
    start: () => void did.push('start'),
    stop: () => void did.push('stop'),
    abort: () => void did.push('abort'),
  })
  return { did, listening, slowly: (answer: Promise<boolean>) => { ask = answer } }
}

describe('listening for a spoken note', () => {
  it('gives the box its words until the phone says it is done', async () => {
    const { did, listening } = phoneThat()
    const write = vi.fn()
    await listening.start('note', 'Gate 4.', write)
    expect(listening.get()).toEqual({ who: 'note', problem: null })
    listening.heard('ask for Sam', false)
    expect(write).toHaveBeenLastCalledWith('Gate 4. Ask for Sam')
    listening.stop('note')
    listening.heard('Ask for Sam.', true)
    expect(write).toHaveBeenLastCalledWith('Gate 4. Ask for Sam.')
    listening.ended()
    expect(listening.get()).toEqual({ who: null, problem: null })
    expect(did).toEqual(['start', 'stop'])
  })

  it('listens for one box at a time', async () => {
    const { did, listening } = phoneThat()
    await listening.start('note', '', () => {})
    await listening.start('details', '', () => {})
    expect(listening.get().who).toBe('note')
    expect(did).toEqual(['start'])
  })

  it('stops at once when the box closes, and writes nothing after that', async () => {
    const { did, listening } = phoneThat()
    const write = vi.fn()
    await listening.start('note', '', write)
    listening.leave('note')
    listening.heard('late words', true)
    listening.failed('aborted')
    listening.ended()
    expect(did).toEqual(['start', 'abort'])
    expect(write).not.toHaveBeenCalled()
    expect(listening.get()).toEqual({ who: null, problem: null })
  })

  it('leaves another box alone when one that is not listening closes', async () => {
    const { did, listening } = phoneThat()
    await listening.start('note', '', () => {})
    listening.leave('details')
    expect(listening.get().who).toBe('note')
    expect(did).toEqual(['start'])
  })

  it('never starts when the box closed while the phone was asking for the microphone', async () => {
    const { did, listening, slowly } = phoneThat()
    let answer = (_: boolean) => {}
    slowly(new Promise((done) => { answer = done }))
    const starting = listening.start('note', '', () => {})
    listening.leave('note')
    answer(true)
    await starting
    expect(did).toEqual([])
    expect(listening.get().who).toBeNull()
  })

  it('does not let the end of the last one stop the next one', async () => {
    const { listening } = phoneThat()
    const write = vi.fn()
    await listening.start('note', '', () => {})
    listening.leave('note')
    await listening.start('details', '', write)
    listening.ended()
    listening.heard('new words', true)
    expect(listening.get().who).toBe('details')
    expect(write).toHaveBeenCalledWith('New words')
  })

  it('hears the next one even when the phone never said the last one ended', async () => {
    const { listening } = phoneThat()
    const write = vi.fn()
    await listening.start('note', '', () => {})
    listening.leave('note')
    await listening.start('details', '', write)
    listening.began()
    listening.heard('new words', true)
    expect(write).toHaveBeenCalledWith('New words')
  })

  it('stays off during a call, and when the phone says no', async () => {
    const busy = phoneThat({ onACall: true })
    await busy.listening.start('note', '', () => {})
    expect(busy.did).toEqual([])
    expect(busy.listening.get()).toEqual({ who: null, problem: { who: 'note', text: 'Finish the call first. You can type meanwhile.' } })

    const refused = phoneThat({ allowed: false })
    await refused.listening.start('note', '', () => {})
    expect(refused.did).toEqual([])
    expect(refused.listening.get().problem?.text).toContain('Settings')
  })

  it('keeps the words and shows why when the phone gives up, until the next try', async () => {
    const { listening } = phoneThat()
    const write = vi.fn()
    await listening.start('note', '', write)
    listening.heard('Call Thursday', false)
    listening.failed('network')
    listening.ended()
    expect(write).toHaveBeenLastCalledWith('Call Thursday')
    expect(listening.get().who).toBeNull()
    expect(listening.get().problem).toMatchObject({ who: 'note' })
    await listening.start('note', 'Call Thursday', write)
    expect(listening.get().problem).toBeNull()
  })

  it('does not call it a problem when words were heard before it went quiet', async () => {
    const { listening } = phoneThat()
    await listening.start('note', '', () => {})
    listening.heard('Call Thursday', true)
    listening.failed('no-speech')
    listening.ended()
    expect(listening.get()).toEqual({ who: null, problem: null })
  })

  it('a second tap on Stop ends it even if the phone never says it is done', async () => {
    const { did, listening } = phoneThat()
    await listening.start('note', '', () => {})
    listening.stop('note')
    listening.stop('note')
    expect(did).toEqual(['start', 'stop', 'abort'])
    expect(listening.get().who).toBeNull()
  })
})
