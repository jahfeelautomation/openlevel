import { Upload } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { api, type ContactImportCheck, type CustomField } from '../../lib/api'
import { buildRows, type ColumnUse, guessColumns, type ImportRow, type Table } from '../../lib/csv'
import { checkLines, defaultTag, importAll, type ImportProgress, openList, skippedPeople, usable } from './import-contacts'

const USES: { value: ColumnUse; label: string }[] = [
  { value: '', label: 'Leave out' },
  { value: 'name', label: 'Full name' },
  { value: 'first', label: 'First name' },
  { value: 'last', label: 'Last name' },
  { value: 'phone', label: 'Phone' },
  { value: 'email', label: 'Email' },
  { value: 'tags', label: 'Tags' },
  { value: 'dnc', label: 'Do not contact' },
]

type Step =
  | { at: 'file' }
  | { at: 'columns' }
  | { at: 'check'; rows: ImportRow[]; check: ContactImportCheck }
  | { at: 'done'; rows: ImportRow[]; result: ImportProgress }

const message = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.')

/** Bring in a contact list from a CSV file: pick it, match the columns, see what will happen, import. */
export function ImportContactsDialog({ loc, onClose }: { loc: string; onClose: (saved: boolean) => void }) {
  const [step, setStep] = useState<Step>({ at: 'file' })
  const [table, setTable] = useState<Table>({ headers: [], rows: [] })
  const [fields, setFields] = useState<CustomField[]>([])
  const [uses, setUses] = useState<ColumnUse[]>([])
  const [tag, setTag] = useState(() => defaultTag(new Date()))
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(work: () => Promise<void>) {
    setWorking(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(message(e))
    } finally {
      setWorking(false)
    }
  }

  const choose = (file: File) =>
    run(async () => {
      const opened = openList(await file.arrayBuffer())
      if ('problem' in opened) return setError(opened.problem)
      const own = (await api.customFields(loc)).fields
      setFields(own)
      setTable(opened.table)
      setUses(guessColumns(opened.table, own))
      setStep({ at: 'columns' })
    })

  const check = () =>
    run(async () => {
      const rows = buildRows(table.rows, uses)
      setStep({ at: 'check', rows, check: await api.checkContactImport(loc, rows) })
    })

  // After a failure, pressing the button again carries on from the last part saved.
  const save = (rows: ImportRow[]) =>
    run(async () => {
      const send = (part: ImportRow[]) => api.importContacts(loc, part, tag.trim())
      const result = await importAll(rows, send, setProgress, progress ?? undefined)
      setStep({ at: 'done', rows, result })
    })

  const close = () => !working && onClose(progress !== null)
  const total = table.rows.length.toLocaleString('en-US')

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-lg flex-col rounded-xl border border-slate-200 bg-white shadow-xl"
      >
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 id="import-title" className="text-base font-semibold text-slate-900">
            Import contacts
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {step.at === 'file' && 'Bring in a list from a CSV file. You see what will happen before anything is saved.'}
            {step.at === 'columns' && `${total} in this file. Check what each column is.`}
            {step.at === 'check' && 'Nothing is saved yet. Nobody is texted or emailed, and no automation starts.'}
            {step.at === 'done' && 'All done.'}
          </p>
        </div>

        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {step.at === 'file' && (
            <div>
              <Label htmlFor="import-file">CSV file</Label>
              <input
                id="import-file"
                type="file"
                accept=".csv,.tsv,.txt,.xlsx,text/csv,text/plain"
                disabled={working}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) void choose(file)
                }}
                className="mt-1 block w-full text-sm text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-200 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium"
              />
              <p className="mt-2 text-xs text-slate-500">
                Most CRMs, Google Contacts and Excel can save one. Each person needs a phone or an email.
              </p>
            </div>
          )}

          {step.at === 'columns' && (
            <>
              <ul className="space-y-2">
                {table.headers.map((header, i) => (
                  <li key={i} className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">{header}</p>
                      <p className="truncate text-xs text-slate-500">
                        {table.rows.find((row) => row[i])?.[i] ?? 'Empty'}
                      </p>
                    </div>
                    <select
                      aria-label={`What ${header} is`}
                      value={uses[i]}
                      onChange={(e) => setUses(uses.map((use, at) => (at === i ? (e.target.value as ColumnUse) : use)))}
                      className="w-44 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm text-slate-900"
                    >
                      {USES.map((use) => (
                        <option key={use.value} value={use.value}>
                          {use.label}
                        </option>
                      ))}
                      {fields.map((field) => (
                        <option key={field.id} value={`field:${field.key}`}>
                          {field.label}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
              {!usable(uses) && <p className="text-sm text-slate-600">Pick which column is the phone or the email.</p>}
              <div>
                <Label htmlFor="import-tag">Tag everyone in this import</Label>
                <Input id="import-tag" value={tag} maxLength={100} onChange={(e) => setTag(e.target.value)} />
              </div>
            </>
          )}

          {step.at === 'check' && (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-800">
                {checkLines(step.check).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <Skipped rows={step.rows} skipped={step.check.skipped} />
              {progress && (
                <div>
                  <progress
                    aria-label="Import progress"
                    className="h-2 w-full accent-brand"
                    value={progress.sent}
                    max={step.rows.length}
                  />
                  <p className="text-xs text-slate-500">
                    {progress.sent.toLocaleString('en-US')} of {total}
                  </p>
                </div>
              )}
            </>
          )}

          {step.at === 'done' && (
            <>
              <p className="text-sm text-slate-800">
                {step.result.created.toLocaleString('en-US')} added, {step.result.matched.toLocaleString('en-US')} already
                here, {step.result.skipped.length.toLocaleString('en-US')} left out.
              </p>
              <Skipped rows={step.rows} skipped={step.result.skipped} />
            </>
          )}

          {error && (
            <p role="alert" className="text-sm text-rose-700">
              {error}
              {step.at === 'check' && progress && ' What was already imported is saved. Press the button to carry on.'}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3.5">
          {(step.at === 'columns' || (step.at === 'check' && !progress)) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mr-auto"
              disabled={working}
              onClick={() => {
                setError(null)
                setStep({ at: step.at === 'check' ? 'columns' : 'file' })
              }}
            >
              Back
            </Button>
          )}
          <Button type="button" variant={step.at === 'done' ? 'brand' : 'outline'} size="sm" disabled={working} onClick={close}>
            {step.at === 'done' ? 'Close' : 'Cancel'}
          </Button>
          {step.at === 'columns' && (
            <Button type="button" size="sm" disabled={working || !usable(uses)} onClick={() => void check()}>
              {working ? 'Checking…' : 'Check the list'}
            </Button>
          )}
          {step.at === 'check' && (
            <Button
              type="button"
              size="sm"
              disabled={working || step.check.created + step.check.matched === 0}
              onClick={() => void save(step.rows)}
            >
              <Upload className="h-4 w-4" />
              {working ? 'Importing…' : progress ? 'Carry on' : 'Import'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function Skipped({ rows, skipped }: { rows: ImportRow[]; skipped: ContactImportCheck['skipped'] }) {
  if (!skipped.length) return null
  const shown = skippedPeople(rows, skipped.slice(0, 100))
  return (
    <details className="text-sm text-slate-700">
      <summary className="cursor-pointer">Who is left out</summary>
      <ul className="mt-2 space-y-1">
        {shown.map((person, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="truncate">{person.who}</span>
            <span className="shrink-0 text-slate-500">{person.why}</span>
          </li>
        ))}
      </ul>
      {skipped.length > shown.length && (
        <p className="mt-1 text-xs text-slate-500">And {(skipped.length - shown.length).toLocaleString('en-US')} more.</p>
      )}
    </details>
  )
}
