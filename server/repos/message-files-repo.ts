import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import { LocationScopedRepo } from './base-repo'

export interface MessageFile {
  id: string
  token: string
  content_type: string
}
export type StoredPicture = { content_type: string; data: Uint8Array }

/** Pictures staff send by text, kept by OpenLevel (workflows/two-way-sms/CONTEXT.md). */
export class MessageFilesRepo extends LocationScopedRepo {
  async add(contentType: string, data: Uint8Array, operatorId: string): Promise<MessageFile> {
    const rows = await this.db.query<MessageFile>(
      `INSERT INTO message_files (location_id, id, token, content_type, data, operator_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, token, content_type`,
      [this.locationId, nanoid(), nanoid(40), contentType, Buffer.from(data), operatorId],
    )
    return rows[0]!
  }

  /** The files with these ids, in the order asked. One that is not this location's is left out. */
  async list(ids: string[]): Promise<MessageFile[]> {
    const rows = await this.db.query<MessageFile>(
      'SELECT id, token, content_type FROM message_files WHERE location_id = $1 AND id = ANY($2::text[])',
      [this.locationId, ids],
    )
    return ids.flatMap((id) => rows.find((r) => r.id === id) ?? [])
  }

  async picture(id: string): Promise<StoredPicture | null> {
    const rows = await this.db.query<StoredPicture>(
      'SELECT content_type, data FROM message_files WHERE location_id = $1 AND id = $2',
      [this.locationId, id],
    )
    return rows[0] ?? null
  }
}

/** The picture behind a public link. Twilio fetches it while sending, so the link works for one day only. */
export async function pictureByToken(db: Database, token: string): Promise<StoredPicture | null> {
  const rows = await db.query<StoredPicture>(
    "SELECT content_type, data FROM message_files WHERE token = $1 AND created_at > now() - interval '1 day'",
    [token],
  )
  return rows[0] ?? null
}
