import { describe, expect, it } from 'vitest'
import { heard, startTalk, talkProblem, wordsSoFar } from './talk'

const say = (before: string, ...pieces: [words: string, finished: boolean][]) =>
  wordsSoFar(pieces.reduce((talk, [words, finished]) => heard(talk, words, finished), startTalk(before)))

describe('talking instead of typing', () => {
  it('shows the words as they are said, and settles on the finished ones', () => {
    expect(say('', ['wants the', false])).toBe('Wants the')
    expect(say('', ['wants the', false], ['wants the blue one', false], ['Wants the blue one.', true])).toBe('Wants the blue one.')
  })

  it('adds each finished piece after the last, with one space, whichever phone it comes from', () => {
    expect(say('', ['Call Thursday.', true], [' Bring the keys.', true])).toBe('Call Thursday. Bring the keys.')
    expect(say('', ['call thursday', true], ['bring the keys', true], ['and', false])).toBe('Call thursday bring the keys and')
  })

  it('goes after what was already typed, and never changes it', () => {
    expect(say('Gate code 4412', ['ask for Sam', true])).toBe('Gate code 4412 ask for Sam')
    expect(say('Gate code 4412.', ['ask for Sam', true])).toBe('Gate code 4412. Ask for Sam')
    expect(say('List:\n', ['ask for Sam', true])).toBe('List:\nAsk for Sam')
    expect(say('Gate code 4412 ', ['', false])).toBe('Gate code 4412 ')
  })

  it('keeps the last words when the phone stops before it finishes them', () => {
    expect(say('', ['Call Thursday.', true], ['after lunch', false], ['', true])).toBe('Call Thursday. After lunch')
  })

  it('says what to do when it cannot listen, and says nothing when nothing is wrong', () => {
    expect(talkProblem('not-allowed')).toContain('Settings')
    expect(talkProblem('no-speech')).toBe('Nothing was heard. Tap Talk and try again.')
    expect(talkProblem('network')).toContain('internet')
    expect(talkProblem('aborted')).toBeNull()
    expect(talkProblem('something new')).toBe('This phone could not listen just now. You can type instead.')
  })
})
