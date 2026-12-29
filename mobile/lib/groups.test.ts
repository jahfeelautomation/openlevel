import { describe, expect, it } from 'vitest'
import { roleLabel } from '../../src/features/communities/communities-meta'
import { inChannel, ROLES, swapPlaces, videoProblem } from './groups'

describe('courses and communities on the phone', () => {
  it('moves a lesson by trading places with the one next to it', () => {
    const list = [{ id: 'a', position: 0 }, { id: 'b', position: 3 }, { id: 'c', position: 4 }]
    expect(swapPlaces(list, 1, -1)).toEqual([{ id: 'b', position: 0 }, { id: 'a', position: 3 }])
    expect(swapPlaces(list, 0, -1)).toBeNull()
    expect(swapPlaces(list, 2, 1)).toBeNull()
  })
  it('only takes a video link that students will see', () => {
    expect(videoProblem('')).toBeNull()
    expect(videoProblem(' https://youtu.be/x ')).toBeNull()
    expect(videoProblem('youtu.be/x')).toBe('Start the video link with https://')
    expect(videoProblem('javascript:alert(1)')).toBe('Start the video link with https://')
  })
  it('names each role like the website', () => {
    expect(ROLES.map((r) => r.label)).toEqual(ROLES.map((r) => roleLabel(r.id as 'member')))
  })
  it('shows only the chosen channel, pinned first as the server sent them', () => {
    const posts = [{ id: '1', channel_id: 'x' }, { id: '2', channel_id: 'y' }]
    expect(inChannel(posts, '')).toEqual(posts)
    expect(inChannel(posts, 'y')).toEqual([posts[1]])
  })
})
