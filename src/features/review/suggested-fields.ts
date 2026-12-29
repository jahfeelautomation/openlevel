/** A field value in words: Yes and No for a box to tick, and nothing for an empty one. */
export const valueText = (value: unknown): string =>
  value === true ? 'Yes' : value === false ? 'No' : value === null || value === undefined ? '' : String(value)

/** What each box holds before a person changes it. */
export const startingValues = (fields: { key: string; value: unknown }[]): Record<string, string> =>
  Object.fromEntries(fields.map((field) => [field.key, valueText(field.value)]))

/** The boxes a person left something in. An emptied one is left out, so that field stays as it is. */
export const keptFields = (values: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (value.trim() ? [[key, value.trim()]] : [])))

/** Where a found value was said, and when. */
export const foundLine = (found: { source: string; at: string }): string =>
  `${found.source}, ${new Date(found.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
