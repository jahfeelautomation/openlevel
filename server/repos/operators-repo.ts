import type { Database } from '../db/database'

export interface Operator {
  id: string
  email: string
  name: string | null
  role: string
  password_hash: string
}

/** What the team list shows about a person: nothing that could sign in as them. */
export interface TeamMember {
  id: string
  name: string | null
}

export interface Location {
  id: string
  name: string
  slug: string
  client_slug: string | null
  branding: Record<string, unknown>
  settings: Record<string, unknown>
}

/**
 * NOT location-scoped — operators are global identities. Their access to a
 * location is mediated by operator_locations; `hasAccess` is what the
 * location-access middleware calls to decide 403.
 */
export class OperatorsRepo {
  constructor(private db: Database) {}

  async findByEmail(email: string): Promise<Operator | undefined> {
    const rows = await this.db.query<Operator>(
      'SELECT id, email, name, role, password_hash FROM operators WHERE email=$1',
      [email.toLowerCase()],
    )
    return rows[0]
  }

  async getById(id: string): Promise<Operator | undefined> {
    const rows = await this.db.query<Operator>(
      'SELECT id, email, name, role, password_hash FROM operators WHERE id=$1',
      [id],
    )
    return rows[0]
  }

  async hasAccess(operatorId: string, locationId: string): Promise<boolean> {
    const rows = await this.db.query(
      'SELECT 1 FROM operator_locations WHERE operator_id=$1 AND location_id=$2',
      [operatorId, locationId],
    )
    return rows.length > 0
  }

  /** The people with access to one location, for picking a contact owner. Only id
   *  and name leave this method: never email, role or password hash. */
  listTeam(locationId: string): Promise<TeamMember[]> {
    return this.db.query<TeamMember>(
      `SELECT o.id, o.name
         FROM operators o
         JOIN operator_locations ol ON ol.operator_id = o.id
        WHERE ol.location_id = $1
        ORDER BY lower(o.name) NULLS LAST, o.id`,
      [locationId],
    )
  }

  listLocations(operatorId: string): Promise<Location[]> {
    return this.db.query<Location>(
      `SELECT l.id, l.name, l.slug, l.client_slug, l.branding, l.settings
       FROM locations l
       JOIN operator_locations ol ON ol.location_id = l.id
       WHERE ol.operator_id=$1
       ORDER BY l.name`,
      [operatorId],
    )
  }
}
