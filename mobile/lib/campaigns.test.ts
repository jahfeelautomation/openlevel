import { describe, expect, it } from 'vitest'
import { audienceBody, audienceName, audiences, describeDelivery, sendWarning } from './campaigns'

const none = { waiting: 0, sending: 0, sent: 0, skipped: 0, failed: 0, uncertain: 0 }
const contacts = [{ tags: ['vip', 'seller'] }, { tags: ['seller'] }, { tags: [] }]
const lists = [{ id: 'l1', name: 'Hot', count: 2 }, { id: 'l2', name: 'Broken', count: null, readable: false }]

describe('campaigns', () => {
  it('says how a send went, leaving out the zeros', () => {
    expect(describeDelivery({ ...none, sent: 2, skipped: 1 })).toBe('2 sent, 1 skipped')
    expect(describeDelivery({ ...none, failed: 1, uncertain: 2, waiting: 3, sending: 1 })).toBe('1 failed, 2 not confirmed, 4 to go')
    expect(describeDelivery(none)).toBe('')
  })
  it('offers everyone, readable lists, then tags, each with its size', () => {
    expect(audiences(contacts, lists)).toEqual([
      { id: 'all', label: 'All contacts (3)', count: 3 },
      { id: 'list:l1', label: 'List: Hot (2)', count: 2 },
      { id: 'tag:seller', label: 'Tag: seller (2)', count: 2 },
      { id: 'tag:vip', label: 'Tag: vip (1)', count: 1 },
    ])
  })
  it('sends the chosen audience and nothing wider', () => {
    expect(audienceBody('all')).toEqual({ audienceTag: null, audienceListId: null })
    expect(audienceBody('tag:a:b')).toEqual({ audienceTag: 'a:b', audienceListId: null })
    expect(audienceBody('list:l1')).toEqual({ audienceTag: null, audienceListId: 'l1' })
    expect(() => audienceBody('')).toThrow()
  })
  it('names the audience of a saved campaign', () => {
    expect(audienceName({ audience_tag: 'vip', audience_list_id: null }, lists)).toBe('Tag: vip')
    expect(audienceName({ audience_tag: null, audience_list_id: 'gone' }, lists)).toBe('List: a list that no longer exists')
    expect(audienceName({ audience_tag: null, audience_list_id: null }, lists)).toBe('All contacts')
  })
  it('warns with the channel and who gets it before anything goes out', () => {
    expect(sendWarning({ channel: 'sms', audience_tag: 'vip', audience_list_id: null }, contacts, lists)).toBe(
      'This texts 1 contact (Tag: vip). People who opted out are skipped. It cannot be undone.',
    )
    expect(sendWarning({ channel: 'email', audience_tag: null, audience_list_id: null }, contacts, lists)).toBe(
      'This emails 3 contacts (All contacts). People who opted out are skipped. It cannot be undone.',
    )
  })
})
