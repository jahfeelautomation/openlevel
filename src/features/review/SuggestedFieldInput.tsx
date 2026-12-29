import { Input } from '../../components/ui/input'
import type { SuggestedField } from '../../lib/api'
import { valueText } from './suggested-fields'

const TYPES: Partial<Record<SuggestedField['type'], string>> = { number: 'number', date: 'date' }

/** One suggested value a person can change or leave out, with the customer's words and what it would replace. */
export function SuggestedFieldInput({ field, value, disabled, onChange }: { field: SuggestedField; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const choices = field.type === 'dropdown' ? field.options : field.type === 'checkbox' ? ['Yes', 'No'] : null
  const now = valueText(field.now)
  return (
    <label className="block text-xs font-medium text-slate-600">
      {field.label}
      {choices ? (
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
        >
          <option value="">Leave it out</option>
          {choices.map((choice) => (
            <option key={choice}>{choice}</option>
          ))}
        </select>
      ) : (
        <Input type={TYPES[field.type] ?? 'text'} step="any" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      )}
      <span className="mt-0.5 block font-normal text-slate-500">
        “{field.quote}”{now ? ` Replaces: ${now}` : ''}
      </span>
    </label>
  )
}
