import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'

interface Value { id: string; key: string; name: string; value: string }

/** Words a business reuses in its messages (src/features/custom-values). */
export default function CustomValues() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Value[]>(async () => (await api.get(loc, 'custom-values')).values, [loc])
  const [open, setOpen] = useState<{ id?: string; name: string; value: string } | null>(null)
  const { busy, problem, act, clear } = useAct()
  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setOpen(null)
    await on.reload()
  }
  const remove = (id: string) =>
    popUp('Delete this value?', 'Messages that use it will show nothing in its place.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void finish(() => api.change(loc, 'DELETE', `custom-values/${id}`)) },
    ])
  const show = (next: { id?: string; name: string; value: string }) => { clear(); setOpen(next) }

  return (
    <Screen title="Custom Values" on={on}>
      <Text className="mb-3 text-sm text-slate-600">Words you use again and again, like your office hours or a booking link. Change one here and every message that uses it follows.</Text>
      <Button title="New value" className="mb-3" onPress={() => show({ name: '', value: '' })} />
      {on.data?.length === 0 && <Empty icon={icons.edit} text="No custom values yet." />}
      {on.data?.map((v) => <Row key={v.id} title={v.name} detail={v.value || 'Empty'} onPress={() => show(v)} />)}
      <Sheet open={!!open} title={open?.id ? 'Edit value' : 'New value'} onClose={() => setOpen(null)}>
        {open && (
          <>
            <Field label="Name" value={open.name} onChangeText={(name) => setOpen({ ...open, name })} />
            <Field label="Value" value={open.value} onChangeText={(value) => setOpen({ ...open, value })} multiline />
            <Problem text={problem} />
            <Button
              title="Save"
              busy={busy}
              disabled={!open.name.trim()}
              onPress={() => void finish(() => api.change(loc, open.id ? 'PATCH' : 'POST', open.id ? `custom-values/${open.id}` : 'custom-values', { name: open.name.trim(), value: open.value }))}
            />
            {!!open.id && <Button title="Delete" tone="quiet" className="mt-2" disabled={busy} onPress={() => remove(open.id!)} />}
          </>
        )}
      </Sheet>
    </Screen>
  )
}
