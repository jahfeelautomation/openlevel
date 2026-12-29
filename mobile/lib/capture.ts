import { phoneLabel } from './people'

/** Forms, surveys and blog posts: the website's rules (src/features/forms, surveys, blog). */
export interface Question { name: string; label?: string; type?: string; required?: boolean; options?: string[] }
export interface Step { id?: string; title?: string; subtitle?: string; fields: Question[] }
export interface Content {
  headline?: string
  subhead?: string
  cta?: string
  tag?: string
  successMessage?: string
  fields?: Question[]
  steps?: Step[]
  [key: string]: unknown
}
/** A form or a survey: a form has questions, a survey has steps of them. */
export interface Capture { id: string; name: string; slug: string; status: string; content: Content; submissions: number }

export const FIELD_TYPES = [
  { id: 'text', label: 'Short text' },
  { id: 'email', label: 'Email' },
  { id: 'tel', label: 'Phone' },
  { id: 'textarea', label: 'Long text' },
  { id: 'select', label: 'Dropdown' },
]

const chosen = (type?: string) => type === 'textarea' || type === 'select'

/** Email and phone questions are recognized by name, so the answers land on the contact. */
export function relabel(question: Question, label: string): Question {
  const name = label.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  const type = name.includes('email') ? 'email' : name.includes('phone') ? 'tel' : 'text'
  return { ...question, label, name: name || 'field', type: chosen(question.type) ? question.type : type }
}

export const retype = (question: Question, type: string): Question => ({
  ...question,
  type,
  ...(type === 'select' && !question.options?.length ? { options: ['Option 1', 'Option 2'] } : {}),
})

export function addQuestion(list: Question[]): Question[] {
  let n = list.length + 1
  while (list.some((q) => q.name === `question_${n}`)) n++
  return [...list, { name: `question_${n}`, label: `Question ${n}`, type: 'text' }]
}

export function move<T>(list: T[], from: number, by: -1 | 1): T[] {
  const to = from + by
  if (to < 0 || to >= list.length) return list
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const questions = (content: Content): Question[] => content.fields ?? (content.steps ?? []).flatMap((s) => s.fields)

const spell = (key: string) => {
  const words = key.replace(/_/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function answers(asked: Question[], values: Record<string, unknown>) {
  const names = [...new Set([...asked.map((q) => q.name), ...Object.keys(values)])]
  return names.flatMap((name) => {
    const value = values[name]
    return value === undefined || value === null || value === '' ? [] : [{ label: asked.find((q) => q.name === name)?.label || spell(name), value: /^\+1\d{10}$/.test(String(value)) ? phoneLabel(String(value)) : String(value) }]
  })
}

/** A question in front of its answer. */
export const asLabel = (question: string) => (/[?:]$/.test(question.trim()) ? `${question.trim()} ` : `${question}: `)

export const slugify = (text: string) => text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/** A web address while it is being typed: a dash at the end stays, so the next word can follow. */
export const typedSlug = (text: string) => text.toLowerCase().trimStart().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '')

export function blogLine(posts: { status: string; readingMinutes: number }[]) {
  const live = posts.filter((p) => p.status === 'published')
  const drafts = posts.length - live.length
  const minutes = live.reduce((n, p) => n + p.readingMinutes, 0)
  return `${live.length} published, ${drafts} ${drafts === 1 ? 'draft' : 'drafts'}, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} of reading`
}
