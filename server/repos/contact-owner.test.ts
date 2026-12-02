import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { expect, test } from 'vitest'
import { PgliteDatabase } from '../db/pglite-database'
import { ContactsRepo } from './contacts-repo'
import { OperatorsRepo } from './operators-repo'

// Contact owner: a contact can have one owner, picked from the people with access to the
// contact's location. Same database as production (PGlite), real repos.

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')
const loc = 'loc_test'

async function setup() {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await db.query("INSERT INTO locations (id, name, slug) VALUES ($1,'Test','test'), ('loc_other','Other','other')", [loc])
  await db.query(
    `INSERT INTO operators (id, email, name, role, password_hash) VALUES
       ('op_zoe','zoe@example.invalid','Zoe Park','owner','x'),
       ('op_al','al@example.invalid','Al Diaz','member','x'),
       ('op_none','none@example.invalid',NULL,'member','x'),
       ('op_out','out@example.invalid','Olga Out','owner','x')`,
  )
  await db.query(
    `INSERT INTO operator_locations (operator_id, location_id) VALUES
       ('op_zoe',$1), ('op_al',$1), ('op_none',$1), ('op_out','loc_other')`,
    [loc],
  )
  await db.query(
    `INSERT INTO contacts (id, location_id, name) VALUES ('c1',$1,'Derek Lane'), ('c_other','loc_other','Olive')`,
    [loc],
  )
  return db
}

const ownerOf = async (db: PgliteDatabase, id: string) =>
  (await db.query<{ owner_id: string | null }>('SELECT owner_id FROM contacts WHERE id = $1', [id]))[0]?.owner_id

test('the team lists only people with access to this location, by name, with id and name only', async () => {
  const db = await setup()
  const team = await new OperatorsRepo(db).listTeam(loc)
  expect(team).toEqual([
    { id: 'op_al', name: 'Al Diaz' },
    { id: 'op_zoe', name: 'Zoe Park' },
    { id: 'op_none', name: null },
  ])
})

test('a contact owner can be set to someone on this team, and cleared', async () => {
  const db = await setup()
  const contacts = new ContactsRepo(db, loc)
  const set = await contacts.setOwner('c1', 'op_zoe')
  expect(set?.owner_id).toBe('op_zoe')
  expect(await ownerOf(db, 'c1')).toBe('op_zoe')
  const cleared = await contacts.setOwner('c1', null)
  expect(cleared?.owner_id).toBeNull()
  expect(await ownerOf(db, 'c1')).toBeNull()
})

test('the database refuses an owner who has no access to the contact location', async () => {
  const db = await setup()
  const contacts = new ContactsRepo(db, loc)
  await contacts.setOwner('c1', 'op_al')
  expect(await contacts.setOwner('c1', 'op_out')).toBeUndefined()
  expect(await contacts.setOwner('c1', 'nobody')).toBeUndefined()
  expect(await ownerOf(db, 'c1')).toBe('op_al')
})

test('a contact in another location is never changed', async () => {
  const db = await setup()
  expect(await new ContactsRepo(db, loc).setOwner('c_other', 'op_zoe')).toBeUndefined()
  expect(await ownerOf(db, 'c_other')).toBeNull()
})

test('removing a person from the system clears them as owner', async () => {
  const db = await setup()
  await new ContactsRepo(db, loc).setOwner('c1', 'op_al')
  await db.query("DELETE FROM operators WHERE id = 'op_al'")
  expect(await ownerOf(db, 'c1')).toBeNull()
})

test('the sample data has a second teammate to pick, who cannot sign in', async () => {
  const { seedDatabase } = await import('../../db/seed')
  const { verifyPassword } = await import('../lib/password')
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  await seedDatabase(db)
  const team = await new OperatorsRepo(db).listTeam('loc_alex')
  expect(team.map((m) => m.id).sort()).toEqual(['op_AL', 'op_sample_mia'])
  const mia = await new OperatorsRepo(db).getById('op_sample_mia')
  expect(mia?.name).toBe('Mia Sample')
  for (const guess of ['openlevel', '', '!', 'password']) {
    expect(await verifyPassword(mia!.password_hash, guess)).toBe(false)
  }
})
