import { useState } from 'react'
import { Pressable, SectionList, View } from 'react-native'
import { Text } from '@/components/text'
import { INK } from '@/lib/colors'

import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { TaskRow, TaskSheet, type Member, type Task } from '@/components/tasks'
import { Choices, Empty, Icon, pull, Screen, useLoad } from '@/components/ui'
import { api } from '@/lib/api'
import { taskGroups } from '@/lib/task-groups'
import { useSession } from '@/app/ctx'

type Show = 'mine' | 'open' | 'done'

export default function TasksScreen() {
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const on = useLoad<{ tasks: Task[]; team: Member[] }>(async () => {
    const [tasks, team] = await Promise.all([api.get(loc, '/tasks'), api.get(loc, '/team')])
    return { tasks: tasks.tasks, team: team.team }
  }, [loc])

  const [show, setShow] = useState<Show>('open')
  const [task, setTask] = useState<Task | null>(null)
  const [contactId, setContactId] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)

  const groups = taskGroups(on.data?.tasks ?? [], {
    now: new Date(),
    show: show === 'done' ? 'done' : 'open',
    onlyFor: show === 'mine' ? operator?.id : undefined,
  })
  const close = () => { setTask(null); setContactId(null) }

  return (
    <Screen top
      title="Tasks"
      on={on}
      scroll={false}
      right={
        <Pressable accessibilityRole="button" accessibilityLabel="Add a task" className="w-12 h-12 items-center justify-center" onPress={() => setPicking(true)}>
          <Icon name={icons.add} color={INK} />
        </Pressable>
      }
    >
      <View className="px-4 pt-3">
        <Choices
          options={[{ id: 'open', label: 'Everyone' }, { id: 'mine', label: 'Mine' }, { id: 'done', label: 'Done' }]}
          value={show}
          onChange={(id) => setShow(id as Show)}
        />
      </View>
      <SectionList
        sections={groups}
        keyExtractor={(item) => item.id}
        refreshControl={pull(on)}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 48, flexGrow: 1 }}
        renderSectionHeader={({ section }) => (
          <Text accessibilityRole="header" className={`px-4 pt-5 pb-1 text-sm font-semibold ${section.title === 'Late' ? 'text-rose-600' : 'text-slate-500'}`}>
            {section.title} ({section.data.length})
          </Text>
        )}
        renderItem={({ item }) => (
          <TaskRow
            task={item}
            locationId={loc}
            team={on.data?.team ?? []}
            onChanged={on.reload}
            onPress={() => { setTask(item); setContactId(item.contact_id) }}
          />
        )}
        ListEmptyComponent={<Empty icon={icons.task} text={show === 'done' ? 'Nothing finished yet.' : show === 'mine' ? 'Nothing is waiting on you.' : 'No open tasks.'} />}
      />
      <PickContact
        open={picking}
        title="Who is the task about?"
        locationId={loc}
        onClose={() => setPicking(false)}
        onPick={(contact: Contact) => { setPicking(false); setTask(null); setContactId(contact.id) }}
      />
      <TaskSheet
        open={!!contactId}
        task={task}
        contactId={contactId}
        locationId={loc}
        team={on.data?.team ?? []}
        onClose={close}
        onSaved={() => { close(); on.reload() }}
      />
    </Screen>
  )
}
