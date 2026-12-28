import type { StoredPicture } from '../repos/message-files-repo'

/** Twilio's own limit for a picture message. */
export const PICTURE_LIMIT = 5 * 1024 * 1024

const STARTS: [string, number[]][] = [
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
]

/** What the bytes really are, whatever the sender says. Only pictures every phone can show by text. */
export function pictureType(data: Uint8Array): string | null {
  return STARTS.find(([, start]) => start.every((byte, i) => data[i] === byte))?.[0] ?? null
}

export function pictureResponse(picture: StoredPicture): Response {
  return new Response(new Uint8Array(picture.data), {
    headers: {
      'content-type': picture.content_type,
      'content-disposition': 'inline',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    },
  })
}
