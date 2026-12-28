/**
 * What to call the contact a row belongs to: the name, or the phone or email
 * when nobody has typed a name. Null when the row has no contact. Use it as a
 * column in a query that calls the row's table `t`. The contact must be in the
 * same location as the row.
 */
export const CONTACT_NAME = `(SELECT COALESCE(NULLIF(btrim(c.name), ''), c.phones[1], c.emails[1])
   FROM contacts c WHERE c.id = t.contact_id AND c.location_id = t.location_id) AS contact_name`
