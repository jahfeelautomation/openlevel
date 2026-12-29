import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { Text } from '@/components/text'
import { Button, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { move } from '@/lib/capture'

interface Stage { id: string; name: string }
interface Pipeline extends Stage { stages: Stage[] }
/** What the sheet is naming: `path` is where it is saved, `remove` what deleting it is called. */
interface Naming { title: string; method: 'POST' | 'PATCH'; path: string; name: string; remove?: string; pipeline?: Pipeline; at?: number }

/** The steps a deal moves through (src/features/settings/PipelinesSettingsPage.tsx). */
export default function PipelineSettings() {
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Pipeline[]>(async () => (await api.get(loc, 'pipelines')).pipelines, [loc])
  const [open, setOpen] = useState<Naming | null>(null)
  const { busy, problem, act, clear } = useAct()
  const show = (next: Naming) => { clear(); setOpen(next) }
  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return
    setOpen(null)
    await on.reload()
  }
  const shift = (by: -1 | 1) => {
    if (!open?.pipeline || open.at === undefined) return
    const orderedIds = move(open.pipeline.stages, open.at, by).map((s) => s.id)
    void finish(() => api.change(loc, 'POST', `pipelines/${open.pipeline!.id}/stages-reorder`, { orderedIds }))
  }
  const remove = (n: Naming) =>
    popUp(`Delete this ${n.remove}?`, 'It can only be deleted when no deals are in it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void finish(() => api.change(loc, 'DELETE', n.path)) },
    ])

  return (
    <Screen title="Pipelines" on={on}>
      <Text className="mb-3 text-sm text-slate-600">The steps a deal moves through, from new to won.</Text>
      <Button title="New pipeline" onPress={() => show({ title: 'New pipeline', method: 'POST', path: 'pipelines', name: '' })} />
      {on.data?.map((p) => (
        <PipelineStages key={p.id} pipeline={p} show={show} />
      ))}
      <Sheet open={!!open} title={open?.title ?? ''} onClose={() => setOpen(null)}>
        {open && (
          <>
            <Field label="Name" value={open.name} onChangeText={(name) => setOpen({ ...open, name })} />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!open.name.trim()} onPress={() => void finish(() => api.change(loc, open.method, open.path, { name: open.name.trim() }))} />
            {open.pipeline && open.at !== undefined && (
              <>
                {open.at > 0 && <Button title="Move up" tone="quiet" className="mt-2" disabled={busy} onPress={() => shift(-1)} />}
                {open.at < open.pipeline.stages.length - 1 && <Button title="Move down" tone="quiet" className="mt-2" disabled={busy} onPress={() => shift(1)} />}
              </>
            )}
            {!!open.remove && <Button title="Delete" tone="quiet" className="mt-2" disabled={busy} onPress={() => remove(open)} />}
          </>
        )}
      </Sheet>
    </Screen>
  )
}

function PipelineStages({ pipeline, show }: { pipeline: Pipeline; show: (n: Naming) => void }) {
  return (
    <>
      <Heading>{pipeline.name}</Heading>
      {pipeline.stages.map((s, at) => (
        <Row key={s.id} title={s.name} detail={`Step ${at + 1}`} onPress={() => show({ title: 'Stage', method: 'PATCH', path: `pipelines/stages/${s.id}`, name: s.name, remove: 'stage', pipeline, at })} />
      ))}
      <Button title="Add a stage" tone="quiet" className="mt-2" onPress={() => show({ title: 'New stage', method: 'POST', path: `pipelines/${pipeline.id}/stages`, name: '' })} />
      <Button title="Rename or delete pipeline" tone="quiet" className="mt-2" onPress={() => show({ title: 'Pipeline', method: 'PATCH', path: `pipelines/${pipeline.id}`, name: pipeline.name, remove: 'pipeline' })} />
    </>
  )
}
