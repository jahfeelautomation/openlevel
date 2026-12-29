/** Courses and communities: the website's rules (src/features/memberships, communities). */
export const ROLES = [
  { id: 'member', label: 'Member' },
  { id: 'moderator', label: 'Moderator' },
  { id: 'admin', label: 'Admin' },
]

/** The two saves that move one item up or down, or null at either end. */
export function swapPlaces(list: { id: string; position: number }[], at: number, by: 1 | -1) {
  const one = list[at]
  const other = list[at + by]
  return one && other ? [{ id: one.id, position: other.position }, { id: other.id, position: one.position }] : null
}

/** The student's page leaves out any link that is not http or https. */
export const videoProblem = (text: string) => (!text.trim() || /^https?:\/\/\S+$/i.test(text.trim()) ? null : 'Start the video link with https://')

export const inChannel = <T extends { channel_id: string }>(posts: T[], channel: string) => (channel ? posts.filter((p) => p.channel_id === channel) : posts)
