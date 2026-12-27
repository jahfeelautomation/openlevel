import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { PgliteDatabase } from '../db/pglite-database'
import type { PushMessage, PushTicket } from './expo-push'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')

let template: Promise<PGlite> | undefined
/** The empty schema is built once per test file, then copied, which is much quicker than building it for every test. */
async function emptyDatabase() {
  template ??= (async () => {
    const pg = new PGlite()
    await pg.exec(SCHEMA)
    return pg
  })()
  return (await (await template).clone()) as PGlite
}

/** For tests: a real database with one shop (owner Zoe, member Al, a phone each) and an outsider at another business. */
export async function openTestShop() {
  const db = new PgliteDatabase(await emptyDatabase())
  await db.query("INSERT INTO locations (id, name, slug) VALUES ('shop','Shop','shop'), ('other','Other','other')")
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('zoe','zoe@example.test','Zoe','owner','x'), ('al','al@example.test','Al','member','x'), ('out','out@example.test','Out','owner','x')`,
  )
  await db.query("INSERT INTO operator_locations (operator_id, location_id) VALUES ('zoe','shop'), ('al','shop'), ('out','other')")
  await db.query(
    `INSERT INTO push_tokens (id, operator_id, token, platform) VALUES
       ('t1','zoe','Tok[zoe]','ios'), ('t2','al','Tok[al]','ios'), ('t3','out','Tok[out]','ios')`,
  )
  const sent: PushMessage[] = []
  const push = async (messages: PushMessage[]): Promise<PushTicket[]> => {
    sent.push(...messages)
    return messages.map((m) => ({ status: 'ok', id: `ticket-${m.to}` }))
  }
  return { db, sent, push }
}
