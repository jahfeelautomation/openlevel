import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { TalkField } from '@/components/talk-field'
import { Text } from '@/components/text'
import { WHITE } from '@/lib/colors'

import { popUp } from '@/components/ask'
import { api } from '@/lib/api'
import { dueLabel } from '@/lib/format'
import { icons } from './icons'
import { Button, Choices, errorText, Field, Icon, Problem, Sheet } from './ui'
import { When } from './when'

type Priority = 'low' | 'normal' | 'high'
type Repeat = 'none' | 'daily' | 'weekly' | 'monthly'

export interface Task {
  id: string
  contact_id: string
  contact_name?: string | null
  title: string
  body: string | null
  due_at: string | null
  completed_at: string | null
  created_at: string
  assignee?: string | null
  priority?: Priority
  repeat?: Repeat
}

export interface Member {
  id: string
  name: string | null
}

export const teamChoices = (team: Member[]) => [
  { id: '', label: 'Nobody' },
  ...team.map((member) => ({ id: member.id, label: member.name ?? 'No name' })),
]

export function TaskRow({
  task, locationId, team, onChanged, onPress,
}: {
  task: Task
  locationId: string
  team: Member[]
  onChanged: () => void
  onPress: () => void
}) {
  const [busy, setBusy] = useState(false)
  const done = !!task.completed_at
  const due = done ? null : dueLabel(task.due_at)
  const owner = team.find((member) => member.id === task.assignee)?.name
  const detail = [task.contact_name, owner].filter(Boolean).join(' · ')

  const toggle = async () => {
    setBusy(true)
    try {
      await api.change(locationId, 'PATCH', `/contacts/${task.contact_id}/tasks/${task.id}`, { completed: !done })
      if (!done) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      onChanged()
    } catch (e) {
      popUp('That did not save', errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <View className="flex-row items-center border-b border-slate-200">
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={task.title}
        accessibilityState={{ checked: done, busy }}
        disabled={busy}
        onPress={toggle}
        className="w-14 min-h-[56px] items-center justify-center"
      >
        <View className={`w-6 h-6 rounded-md border-2 items-center justify-center ${done ? 'bg-brand-600 border-brand-600' : 'border-slate-400'} ${busy ? 'opacity-40' : ''}`}>
          {done && <Icon name={icons.task} size={14} color={WHITE} />}
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onPress} className="flex-1 min-h-[56px] py-3 pr-4 justify-center">
        <Text className={`text-base ${done ? 'text-slate-500 line-through' : 'text-ink'}`}>
          {task.priority === 'high' && !done ? 'High priority: ' : ''}
          {task.title}
        </Text>
        {due && <Text className={`text-sm mt-0.5 ${due.late ? 'text-rose-600' : 'text-slate-500'}`}>{due.late ? `Late. ${due.text}` : due.text}</Text>}
        {!!detail && <Text className="text-sm mt-0.5 text-slate-500">{detail}</Text>}
      </Pressable>
    </View>
  )
}

/** Add a task for a customer, or change one. `task` null means a new one. */
export function TaskSheet({
  open, task, contactId, locationId, team, onClose, onSaved,
}: {
  open: boolean
  task: Task | null
  contactId: string | null
  locationId: string
  team: Member[]
  onClose: () => void
  onSaved: () => void
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [due, setDue] = useState<Date | null>(null)
  const [who, setWho] = useState('')
  const [priority, setPriority] = useState<Priority>('normal')
  const [repeat, setRepeat] = useState<Repeat>('none')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTitle(task?.title ?? '')
    setBody(task?.body ?? '')
    setDue(task?.due_at ? new Date(task.due_at) : null)
    setWho(task?.assignee ?? '')
    setPriority(task?.priority ?? 'normal')
    setRepeat(task?.repeat ?? 'none')
    setProblem(null)
  }, [open, task])

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setProblem(null)
    try {
      await work()
      onSaved()
      onClose()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const path = `/contacts/${task?.contact_id ?? contactId}/tasks`
  const save = () =>
    run(() =>
      api.change(locationId, task ? 'PATCH' : 'POST', task ? `${path}/${task.id}` : path, {
        title: title.trim(),
        body: body.trim() || null,
        dueAt: due?.toISOString() ?? null,
        assigneeId: who || null,
        priority,
        repeat,
      }),
    )
  const remove = () =>
    popUp('Delete this task?', task?.title, [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => run(() => api.change(locationId, 'DELETE', `${path}/${task!.id}`)) },
    ])

  return (
    <Sheet open={open} title={task ? 'Task' : 'New task'} onClose={onClose}>
      <Field label="What needs doing" value={title} onChangeText={setTitle} placeholder="Send the quote" />
      <When label="Due" value={due} onChange={setDue} none="No date" />
      <Text className="text-slate-600 text-sm mb-1.5">Who</Text>
      <Choices options={teamChoices(team)} value={who} onChange={setWho} />
      <Text className="text-slate-600 text-sm mb-1.5">Priority</Text>
      <Choices
        options={[{ id: 'low', label: 'Low' }, { id: 'normal', label: 'Normal' }, { id: 'high', label: 'High' }]}
        value={priority}
        onChange={setPriority}
      />
      <Text className="text-slate-600 text-sm mb-1.5">Repeats</Text>
      <Choices
        options={[
          { id: 'none', label: 'Never' },
          { id: 'daily', label: 'Every day' },
          { id: 'weekly', label: 'Every week' },
          { id: 'monthly', label: 'Every month' },
        ]}
        value={repeat}
        onChange={setRepeat}
      />
      <TalkField label="Details" value={body} onChangeText={setBody} />
      <Problem text={problem} />
      <Button title="Save task" onPress={save} busy={busy} disabled={!title.trim()} />
      {task && <Button title="Delete task" tone="danger" onPress={remove} disabled={busy} className="mt-3" />}
    </Sheet>
  )
}
