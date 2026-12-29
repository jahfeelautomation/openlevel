import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { OwnerOnly, TypeToConfirm } from '@/components/business-settings'
import { Day } from '@/components/day'
import { icons } from '@/components/icons'
import { Text } from '@/components/text'
import { Button, Choices, Empty, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { phoneLabel } from '@/lib/people'
import { fullNumber } from '@/lib/setup'

type State = 'draft' | 'submitted' | 'in_review' | 'completed' | 'rejected' | 'canceled'
interface Port { id: string; numbers: string[]; status: State; note: string | null; details: { customerName?: string; carrierName?: string } }
const STATES: Record<State, string> = {
  draft: 'Not sent yet', submitted: 'Sent to Twilio', in_review: 'Being checked', completed: 'Moved', rejected: 'Turned down', canceled: 'Cancelled',
}
const NEXT = (['in_review', 'completed', 'rejected', 'canceled'] as const).map((id) => ({ id, label: STATES[id] }))
const BLANK = { numbers: '', customerName: '', customerType: 'Business' as 'Business' | 'Individual', carrierName: '', email: '', date: '', note: '' }

/** Moving a number you already own to Twilio (workflows/phone-numbers/CONTEXT.md). */
export default function Porting() {
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const owner = operator?.role === 'owner'
  const on = useLoad<Port[]>(async () => (await api.get(loc, 'phone-numbers/ports')).ports, [loc])
  const [draft, setDraft] = useState<typeof BLANK | null>(null)
  const [open, setOpen] = useState<Port | null>(null)
  const [send, setSend] = useState({ account: '', pin: '', typed: '' })
  const { busy, problem, act, clear } = useAct()

  const close = () => { setDraft(null); setOpen(null); setSend({ account: '', pin: '', typed: '' }) }
  const finish = async (work: () => Promise<unknown>) => {
    const ok = await act(work)
    if (ok) close()
    // A refused send can still change the request's note, so the list is read again either way.
    await on.reload()
  }
  const create = (d: typeof BLANK) =>
    finish(async () => {
      const numbers = d.numbers.split(/[\n,]/).map((n) => n.trim()).filter(Boolean).map((n) => {
        const full = fullNumber(n)
        if (!full) throw new Error(`${n} is not a full phone number.`)
        return full
      })
      if (!numbers.length) throw new Error('Type the number you want to move.')
      await api.change(loc, 'POST', 'phone-numbers/ports', {
        numbers, customerName: d.customerName.trim(), customerType: d.customerType, notificationEmails: [d.email.trim()],
        ...(d.carrierName.trim() && { carrierName: d.carrierName.trim() }), ...(d.date && { targetPortInDate: d.date }), ...(d.note.trim() && { note: d.note.trim() }),
      })
    })

  return (
    <Screen title="Move a number" on={on}>
      <OwnerOnly owner={owner} />
      <Text className="mb-3 text-sm text-slate-600">Keep the number your customers know and bring it to Twilio. Do not cancel your old phone company until it has moved.</Text>
      {owner && <Button title="New request" onPress={() => { clear(); setDraft(BLANK) }} />}
      {on.data?.length === 0 && <Empty icon={icons.call} text="No requests yet." />}
      {on.data?.map((p) => (
        <Row key={p.id} title={p.numbers.map(phoneLabel).join(', ')} detail={[STATES[p.status], p.note].filter(Boolean).join('. ')} onPress={owner ? () => { clear(); setOpen(p) } : undefined} />
      ))}

      <Sheet open={!!draft} title="New request" onClose={close}>
        {draft && (
          <>
            <Field label="Numbers to move, one on each line" value={draft.numbers} onChangeText={(numbers) => setDraft({ ...draft, numbers })} multiline />
            <Field label="Name on the phone bill" value={draft.customerName} onChangeText={(customerName) => setDraft({ ...draft, customerName })} />
            <Choices options={[{ id: 'Business', label: 'Business' }, { id: 'Individual', label: 'Person' }]} value={draft.customerType} onChange={(customerType) => setDraft({ ...draft, customerType })} />
            <Field label="Phone company now" value={draft.carrierName} onChangeText={(carrierName) => setDraft({ ...draft, carrierName })} />
            <Field label="Email for updates" value={draft.email} onChangeText={(email) => setDraft({ ...draft, email })} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
            <Day label="Day to move" none="As soon as possible" value={draft.date} onChange={(date) => setDraft({ ...draft, date })} />
            <Field label="Note" value={draft.note} onChangeText={(note) => setDraft({ ...draft, note })} multiline />
            <Problem text={problem} />
            <Button title="Save request" busy={busy} disabled={!draft.customerName.trim() || !draft.email.trim()} onPress={() => void create(draft)} />
            <Text className="mt-2 text-xs text-slate-500">Saving does not send it. You check it and send it next.</Text>
          </>
        )}
      </Sheet>

      <Sheet open={!!open} title={open ? STATES[open.status] : ''} onClose={close}>
        {open && open.status === 'draft' && (
          <>
            <Text className="mb-3 text-sm text-slate-600">These are on your phone bill. They go straight to Twilio and are not saved here.</Text>
            <Field label="Account number at your phone company" value={send.account} onChangeText={(account) => setSend({ ...send, account })} autoCorrect={false} />
            <Field label="Transfer PIN, if they gave you one" value={send.pin} onChangeText={(pin) => setSend({ ...send, pin })} autoCorrect={false} />
            <TypeToConfirm words="SUBMIT PORT" typed={send.typed} onType={(typed) => setSend({ ...send, typed })} />
            <Problem text={problem} />
            <Button
              title="Send to Twilio"
              busy={busy}
              disabled={!send.account.trim() || send.typed.trim() !== 'SUBMIT PORT'}
              onPress={() => void finish(() => api.change(loc, 'POST', `phone-numbers/ports/${open.id}/submit`, {
                confirm: send.typed.trim(), losingCarrierAccountNumber: send.account.trim(), ...(send.pin.trim() && { losingCarrierPin: send.pin.trim() }),
              }))}
            />
            <Text className="mt-2 text-xs text-slate-500">After sending, check that the request shows in your Twilio console.</Text>
          </>
        )}
        {open && open.status !== 'draft' && (
          <>
            <Heading>What did they tell you?</Heading>
            {NEXT.map((s) => <Row key={s.id} title={s.label} ticked={open.status === s.id} onPress={() => void finish(() => api.change(loc, 'PATCH', `phone-numbers/ports/${open.id}`, { status: s.id }))} />)}
            <Problem text={problem} />
          </>
        )}
      </Sheet>
    </Screen>
  )
}
