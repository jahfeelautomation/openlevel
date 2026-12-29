/** One of the business's own fields on a contact. */
export interface CustomField {
  key: string
  label: string
  type: 'text' | 'textarea' | 'number' | 'date' | 'dropdown' | 'checkbox'
  options: string[]
  placeholder?: string | null
}

interface FieldSuggestion extends CustomField {
  value: string | number | boolean
  quote: string
}

/** A value on a suggestion in Needs review. `now` is what the field holds today. */
export interface SuggestedField extends FieldSuggestion {
  now: unknown
}

/** A value found in what was said before, for a field that is empty. */
export interface FoundField extends FieldSuggestion {
  source: string
  at: string
}

/** A field value in words: Yes and No for a yes or no field, and nothing for an empty one. */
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

/** What to save after a person edited the boxes: only the changed ones, and null for one they emptied. */
export const changedFields = (fields: CustomField[], held: Record<string, unknown>, boxes: Record<string, string>) =>
  fields.flatMap(({ key, type }) => {
    const box = (boxes[key] ?? '').trim()
    if (box === valueText(held[key])) return []
    return [{ key, value: box === '' ? null : type === 'checkbox' ? box === 'Yes' : box }]
  })
