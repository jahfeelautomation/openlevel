import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { LiveCard } from '@/components/live-card'
import { names } from '@/components/payments/parts'
import { PickContact } from '@/components/pick-contact'
import { ShareLink } from '@/components/share-link'
import { Text } from '@/components/text'
import { Button, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api, BASE_URL } from '@/lib/api'
import { swapPlaces, videoProblem } from '@/lib/groups'

interface Lesson { id: string; position: number; title: string; content: string | null; video_url: string | null }
interface Student { id: string; contact_id: string | null; link: string; progress: { total: number; completed: number; percent: number } }
interface Data { course: { title: string; description: string | null; status: string }; lessons: Lesson[]; enrollments: Student[]; people: Record<string, string> }
interface LessonDraft { id: string | null; title: string; content: string; video: string }

/** One course: its lessons in order, and each student's own link and progress (CourseEditor.tsx). */
export default function CourseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const path = `courses/${id}`
  const on = useLoad<Data>(async () => {
    const [data, people] = await Promise.all([api.get(loc, path), names(loc)])
    return { ...data, people }
  }, [loc, path])
  const [about, setAbout] = useState<{ title: string; description: string } | null>(null)
  const [lesson, setLesson] = useState<LessonDraft | null>(null)
  const [student, setStudent] = useState<Student | null>(null)
  const [adding, setAdding] = useState(false)
  const { busy, problem, act, clear } = useAct()
  const course = on.data?.course
  const lessons = on.data?.lessons ?? []
  const live = course?.status === 'published'
  const nameOf = (s: Student) => (s.contact_id ? (on.data?.people[s.contact_id] ?? 'A contact') : 'Open link')
  const video = lesson && videoProblem(lesson.video)

  const run = async (work: () => Promise<unknown>) => {
    const ok = await act(work)
    await on.reload()
    if (ok) { setAbout(null); setLesson(null); setStudent(null) }
  }
  const move = (at: number, by: 1 | -1) => {
    const saves = swapPlaces(lessons, at, by)
    if (saves) void run(() => Promise.all(saves.map((s) => api.change(loc, 'PATCH', `${path}/lessons/${s.id}`, { position: s.position }))))
  }
  const saveLesson = () => {
    if (!lesson) return
    const body = { title: lesson.title.trim(), content: lesson.content.trim() || null, videoUrl: lesson.video.trim() || null }
    void run(() => (lesson.id ? api.change(loc, 'PATCH', `${path}/lessons/${lesson.id}`, body) : api.change(loc, 'POST', `${path}/lessons`, body)))
  }
  const enroll = (contactId: string | null) => run(() => api.change(loc, 'POST', `${path}/enroll`, { contactId }))
  const drop = (title: string, text: string, yes: string, work: () => Promise<unknown>) =>
    popUp(title, text, [{ text: 'Keep it', style: 'cancel' }, { text: yes, style: 'destructive', onPress: () => void run(work) }])
  const dropCourse = () =>
    popUp('Delete this course?', 'Its lessons, its students and their progress are gone for good.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void act(() => api.change(loc, 'DELETE', path)).then((ok) => ok && router.back()) },
    ])
  const closed = !about && !lesson && !student

  return (
    <Screen title={course?.title ?? 'Course'} on={on}>
      {course && (
        <>
          <LiveCard
            live={live} busy={busy} on="Students can open it with their own link." off="Student links do not work until you put it live."
            ask="Everyone who is enrolled can open it with their link." warn="Student links stop working until you put it live again. Their progress is kept."
            onChange={(next) => void run(() => api.change(loc, 'PATCH', path, { status: next ? 'published' : 'draft' }))}
          />
          {closed && <Problem text={problem} />}
          <Row title="Course details" detail={course.description || 'Title and description'} onPress={() => { clear(); setAbout({ title: course.title, description: course.description ?? '' }) }} />
          <Heading>Lessons, in order</Heading>
          {lessons.length === 0 && <Text className="mb-3 text-sm text-slate-500">No lessons yet.</Text>}
          {lessons.map((l, at) => (
            <Row key={l.id} title={`${at + 1}. ${l.title}`} detail={l.video_url ? 'Has a video' : null} onPress={() => { clear(); setLesson({ id: l.id, title: l.title, content: l.content ?? '', video: l.video_url ?? '' }) }} />
          ))}
          <Button title="Add a lesson" tone="quiet" onPress={() => { clear(); setLesson({ id: null, title: '', content: '', video: '' }) }} />
          <Heading>Students</Heading>
          {on.data?.enrollments.length === 0 && <Text className="mb-3 text-sm text-slate-500">No students yet.</Text>}
          {on.data?.enrollments.map((s) => (
            <Row key={s.id} title={nameOf(s)} detail={`${s.progress.completed} of ${s.progress.total} lessons`} right={<Text className="text-sm font-bold text-ink">{s.progress.percent}%</Text>} onPress={() => { clear(); setStudent(s) }} />
          ))}
          <Button title="Enroll a contact" tone="quiet" busy={busy} onPress={() => setAdding(true)} />
          <Button className="mt-2" title="Make a link for anyone" tone="quiet" busy={busy} onPress={() => void enroll(null)} />
          <Button className="mt-8" title="Delete course" tone="danger" busy={busy} onPress={dropCourse} />

          <PickContact open={adding} title="Who are you enrolling?" locationId={loc} onClose={() => setAdding(false)} onPick={(c) => { setAdding(false); void enroll(c.id) }} />
          <Sheet open={!!about} title="Course details" onClose={() => setAbout(null)}>
            <Field label="Title" value={about?.title ?? ''} onChangeText={(title) => setAbout((a) => a && { ...a, title })} />
            <Field label="Description" value={about?.description ?? ''} onChangeText={(description) => setAbout((a) => a && { ...a, description })} multiline placeholder="A short summary students see at the top." />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!about?.title.trim()} onPress={() => void run(() => api.change(loc, 'PATCH', path, { title: about?.title.trim(), description: about?.description.trim() || null }))} />
          </Sheet>
          <Sheet open={!!lesson} title={lesson?.id ? 'Edit lesson' : 'New lesson'} onClose={() => setLesson(null)}>
            {lesson && (
              <>
                <Field label="Title" value={lesson.title} onChangeText={(title) => setLesson({ ...lesson, title })} />
                <Field label="What it teaches" value={lesson.content} onChangeText={(content) => setLesson({ ...lesson, content })} multiline />
                <Field label="Video link (optional)" value={lesson.video} onChangeText={(text) => setLesson({ ...lesson, video: text })} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://" />
                <Problem text={problem ?? video} />
                <Button title="Save" busy={busy} disabled={!lesson.title.trim() || !!video} onPress={saveLesson} />
                {!!lesson.id && (
                  <>
                    <View className="mt-2 flex-row gap-2">
                      <View className="flex-1"><Button title="Move up" tone="quiet" busy={busy} disabled={lessons[0]?.id === lesson.id} onPress={() => move(lessons.findIndex((l) => l.id === lesson.id), -1)} /></View>
                      <View className="flex-1"><Button title="Move down" tone="quiet" busy={busy} disabled={lessons.at(-1)?.id === lesson.id} onPress={() => move(lessons.findIndex((l) => l.id === lesson.id), 1)} /></View>
                    </View>
                    <Button className="mt-2" title="Delete lesson" tone="danger" busy={busy} onPress={() => drop('Delete this lesson?', 'Students lose it, and their progress on it.', 'Delete', () => api.change(loc, 'DELETE', `${path}/lessons/${lesson.id}`))} />
                  </>
                )}
              </>
            )}
          </Sheet>
          <Sheet open={!!student} title={student ? nameOf(student) : ''} onClose={() => setStudent(null)}>
            {student && (
              <>
                {!live && <Text className="mb-3 text-sm text-amber-700">This link does not work until the course is live.</Text>}
                <ShareLink url={`${BASE_URL}${student.link}`} canOpen={live} />
                <Problem text={problem} />
                {!!student.contact_id && <Button className="mt-2" title="Open contact" tone="quiet" onPress={() => { setStudent(null); router.push(`/contact/${student.contact_id}`) }} />}
                <Button className="mt-2" title="Remove from course" tone="danger" busy={busy} onPress={() => drop('Remove this student?', 'Their link stops working and their progress is gone for good.', 'Remove', () => api.change(loc, 'DELETE', `${path}/enrollments/${student.id}`))} />
              </>
            )}
          </Sheet>
        </>
      )}
    </Screen>
  )
}
