import { reviewer } from './reviews'

describe('who left a review', () => {
  it('names the person and the site it came from', () => {
    expect(reviewer({ author: 'Dana Reed', source: 'google' })).toBe('Dana Reed on Google')
    expect(reviewer({ author: 'Dana Reed', source: 'facebook' })).toBe('Dana Reed on Facebook')
  })

  it('says a review left on your own page was given to you', () => {
    expect(reviewer({ author: 'Dana Reed', source: 'direct' })).toBe('Dana Reed, on your review page')
  })

  it('does not call someone "No name"', () => {
    expect(reviewer({ author: null, source: 'direct' })).toBe('Someone, on your review page')
    expect(reviewer({ author: ' ', source: 'google' })).toBe('Someone on Google')
  })
})
