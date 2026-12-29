/**
 * Who has row `t`: the person it was given to, or else the contact's owner. Null when nobody has it. Someone who is not
 * on this location's team never counts, so work left behind by a person who is gone shows as nobody's.
 * `assignee` is the column that says who it was given to, for a row that has one. Contract: workflows/design/CONTEXT.md
 */
export const inCharge = (t: string, contactId: string, assignee = 'NULL::text') => `(SELECT p.operator_id
     FROM operator_locations p LEFT JOIN contacts w ON w.id = ${contactId} AND w.location_id = p.location_id
    WHERE p.location_id = ${t}.location_id AND p.operator_id IN (${assignee}, w.owner_id)
    ORDER BY (p.operator_id = ${assignee}) DESC NULLS LAST LIMIT 1) AS in_charge`
