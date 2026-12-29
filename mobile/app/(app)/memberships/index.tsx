import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { icons } from '@/components/icons'
import { Totals } from '@/components/payments/parts'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'

interface Course { id: string; title: string; status: string; lessonCount: number; summary: { enrollments: number; averagePercent: number; completed: number } }

/** Courses, and how far students have got (src/features/memberships/MembershipsPage.tsx). */
export default function MembershipsScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad<Course[]>(async () => (await api.get(loc, 'courses')).courses, [loc])
  const [title, setTitle] = useState<string | null>(null)
  const { busy, problem, act, clear } = useAct()
  const list = on.data ?? []
  const sum = (of: (c: Course) => number) => list.reduce((n, c) => n + of(c), 0)
  const create = () =>
    act(async () => {
      const { course } = await api.change(loc, 'POST', 'courses', { title: title?.trim() })
      setTitle(null)
      router.push(`/memberships/${course.id}`)
    })
  return (
    <Screen top title="Memberships" on={on}>
      <Totals list={[['Courses', list.length], ['Live', sum((c) => (c.status === 'published' ? 1 : 0))], ['Students', sum((c) => c.summary.enrollments)], ['Finished', sum((c) => c.summary.completed)]]} />
      <Button title="New course" className="mb-4" onPress={() => { clear(); setTitle('') }} />
      {on.data?.length === 0 && <Empty icon={icons.note} text="No courses yet. Create one, add lessons, then enroll a student." />}
      {list.map((course) => (
        <Row
          key={course.id}
          title={course.title}
          detail={`${course.lessonCount} ${course.lessonCount === 1 ? 'lesson' : 'lessons'}, ${course.summary.enrollments ? `${course.summary.enrollments} ${course.summary.enrollments === 1 ? 'student' : 'students'}, ${course.summary.averagePercent}% average` : 'no students yet'}`}
          right={<Text className={`text-xs font-bold ${course.status === 'published' ? 'text-emerald-700' : 'text-slate-500'}`}>{course.status === 'published' ? 'Live' : 'Draft'}</Text>}
          onPress={() => router.push(`/memberships/${course.id}`)}
        />
      ))}
      <Sheet open={title !== null} title="New course" onClose={() => setTitle(null)}>
        <Field label="Course title" value={title ?? ''} onChangeText={setTitle} placeholder="Getting started" />
        <Problem text={problem} />
        <Button title="Create course" busy={busy} disabled={!title?.trim()} onPress={() => void create()} />
      </Sheet>
    </Screen>
  )
}
