import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Pick } from '@/components/pick'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'

interface CustomField { id: string; label: string; type: string; options: string[]; placeholder: string | null }
const TYPES = [
  { id: 'text', label: 'Short answer' }, { id: 'textarea', label: 'Long answer' }, { id: 'number', label: 'Number' },
  { id: 'date', label: 'Date' }, { id: 'dropdown', label: 'Pick from a list' }, { id: 'checkbox', label: 'Yes or no' },
]
interface Draft { id?: string; label: string; type: string; options: string; placeholder: string }

/** Extra boxes on every contact (src/features/custom-fields). */
export default function CustomFields() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad<CustomField[]>(async () => (await api.get(loc, 'custom-fields')).fields, [loc])
  const [open, setOpen] = useState<Draft | null>(null)
  const { busy, problem, act, clear } = useAct()
  const options = (open?.options ?? '').split('\n').map((o) => o.trim()).filter(Boolean)
  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setOpen(null)
    await on.reload()
  }
  const save = (d: Draft) =>
    void finish(() => api.change(loc, d.id ? 'PATCH' : 'POST', d.id ? `custom-fields/${d.id}` : 'custom-fields', {
      label: d.label.trim(), type: d.type, options: d.type === 'dropdown' ? options : [], placeholder: d.placeholder.trim() || null,
    }))
  const remove = (id: string) =>
    popUp('Delete this field?', 'It comes off every contact, along with what was filled in.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void finish(() => api.change(loc, 'DELETE', `custom-fields/${id}`)) },
    ])
  const show = (next: Draft) => { clear(); setOpen(next) }

  return (
    <Screen title="Custom Fields" on={on}>
      <Text className="mb-3 text-sm text-slate-600">Extra details you keep about every contact.</Text>
      <Button title="New field" className="mb-3" onPress={() => show({ label: '', type: 'text', options: '', placeholder: '' })} />
      {on.data?.length === 0 && <Empty icon={icons.edit} text="No custom fields yet." />}
      {on.data?.map((f) => (
        <Row
          key={f.id}
          title={f.label}
          detail={[TYPES.find((t) => t.id === f.type)?.label ?? f.type, f.options.join(', ')].filter(Boolean).join(': ')}
          onPress={() => show({ id: f.id, label: f.label, type: f.type, options: f.options.join('\n'), placeholder: f.placeholder ?? '' })}
        />
      ))}
      <Sheet open={!!open} title={open?.id ? 'Edit field' : 'New field'} onClose={() => setOpen(null)}>
        {open && (
          <>
            <Field label="Name" value={open.label} onChangeText={(label) => setOpen({ ...open, label })} />
            <Pick label="Kind of answer" options={TYPES} value={open.type} onChange={(type) => setOpen({ ...open, type })} />
            {open.type === 'dropdown' && <Field label="Choices, one on each line" value={open.options} onChangeText={(text) => setOpen({ ...open, options: text })} multiline />}
            <Field label="Hint shown while it is empty" value={open.placeholder} onChangeText={(placeholder) => setOpen({ ...open, placeholder })} />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!open.label.trim() || (open.type === 'dropdown' && !options.length)} onPress={() => save(open)} />
            {!!open.id && <Button title="Delete" tone="quiet" className="mt-2" disabled={busy} onPress={() => remove(open.id!)} />}
          </>
        )}
      </Sheet>
    </Screen>
  )
}
