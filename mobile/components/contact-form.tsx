import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'

import { api } from '@/lib/api'
import { contactEdits, type Person } from '@/lib/people'
import { Button, errorText, Field, Problem, Sheet } from './ui'

export type Contact = Person & {
  id: string
  source?: string | null
  owner_id?: string | null
  /** Their US state, which sets the hours a text may reach them. */
  state?: string | null
  archived_at?: string | null
  created_at?: string
  custom_fields?: Record<string, unknown> | null
}

/** `note` is only for a new contact, and its box only shows when there is something to put in it. */
export type ContactDraft = { name: string; phone: string; email: string; note?: string }

/** Add a contact, or change the name, phone and email of one. `contact` null means a new one. */
export function ContactSheet({
  open, contact, start, locationId, onClose, onSaved,
}: {
  open: boolean
  contact: Contact | null
  /** What a new contact starts with, for example from a phone contact or a business card. */
  start?: ContactDraft | null
  locationId: string
  onClose: () => void
  /** `created` is false when a new contact turned out to be someone already on the list. */
  onSaved: (contact: Contact, created: boolean) => void
}) {
  const [form, setForm] = useState<ContactDraft>({ name: '', phone: '', email: '' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setForm(
      contact
        ? { name: contact.name ?? '', phone: contact.phones?.[0] ?? '', email: contact.emails?.[0] ?? '' }
        : { ...(start ?? { name: '', phone: '', email: '' }) },
    )
    setProblem(null)
  }, [open, contact, start])

  const save = async () => {
    setBusy(true)
    setProblem(null)
    try {
      if (contact) {
        const was = { name: contact.name ?? null, phone: contact.phones?.[0] ?? null, email: contact.emails?.[0] ?? null }
        const edits = contactEdits(was, form)
        if (edits) onSaved((await api.change(locationId, 'PATCH', `/contacts/${contact.id}`, edits)).contact, false)
      } else {
        const filled = Object.fromEntries(Object.entries(form).flatMap(([key, value]) => (value.trim() ? [[key, value.trim()]] : [])))
        const saved = await api.change(locationId, 'POST', '/contacts', filled)
        onSaved(saved.contact, saved.created !== false)
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      onClose()
    } catch (e) {
      setProblem(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const set = (key: keyof ContactDraft) => (value: string) => setForm((now) => ({ ...now, [key]: value }))
  const empty = !form.name.trim() && !form.phone.trim() && !form.email.trim()
  return (
    <Sheet open={open} title={contact ? 'Edit contact' : 'New contact'} onClose={onClose}>
      <Field label="Name" value={form.name} onChangeText={set('name')} autoCapitalize="words" autoComplete="off" />
      <Field label="Phone" value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" autoComplete="off" />
      <Field label="Email" value={form.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="off" />
      {!contact && !!start?.note && <Field label="Note" value={form.note ?? ''} onChangeText={set('note')} multiline />}
      <Problem text={problem} />
      <Button title="Save" onPress={save} busy={busy} disabled={empty} />
    </Sheet>
  )
}
