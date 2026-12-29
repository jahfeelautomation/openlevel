/** A message `m` on one line, so its line breaks cannot pass for another message. */
export const BODY = `btrim(regexp_replace(m.body, '\\s+', ' ', 'g'))`

/** The customer sent it, or it really went out to them. */
export const GOT_THROUGH = `(m.direction = 'inbound'
  OR (m.status = 'sent' AND COALESCE(m.delivery_status, '') NOT IN ('failed', 'undelivered')))`

/** What the customer wrote and what really went out to them. */
export const WAS_SAID = `btrim(COALESCE(m.body, '')) <> '' AND ${GOT_THROUGH}`
