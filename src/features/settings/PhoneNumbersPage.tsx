import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { PageSpinner } from '../../components/ui/spinner'
import { Textarea } from '../../components/ui/textarea'
import { api, type FoundNumber, type NumberMove, type PhoneNumber } from '../../lib/api'
import { formatPhone } from '../../lib/utils'
import { Dialog, OwnerOnly, Panel, Problem, selectClass, SettingsPage, TypeToConfirm, useLoaded, usePhoneOwner, useWork } from './phone-parts'
import { numbersToMove } from './phone-setup'

/** The business's Twilio numbers (workflows/phone-numbers/CONTEXT.md). Buying and connecting need the exact words typed. */
export function PhoneNumbersPage() {
  const { loc, owner } = usePhoneOwner()
  return <Numbers key={loc} loc={loc} owner={owner} />
}

function Numbers({ loc, owner }: { loc: string; owner: boolean }) {
  const on = useLoaded(async (l) => (await api.phoneNumbers(l)).numbers, loc)
  const team = useLoaded(async (l) => (await api.team(l)).team, loc)
  const [open, setOpen] = useState<PhoneNumber | null>(null)
  const [buying, setBuying] = useState<FoundNumber | null>(null)
  const [area, setArea] = useState('')
  const [found, setFound] = useState<FoundNumber[] | null>(null)
  const [typed, setTyped] = useState('')
  const { busy, problem, work, clear } = useWork()

  const close = () => { setOpen(null); setBuying(null); setTyped(''); clear() }
  const finish = async (action: () => Promise<unknown>) => {
    if (!(await work(action))) return false
    close()
    await on.reload()
    return true
  }

  if (!on.data && !on.error) return <PageSpinner label="Loading phone numbers" />
  return (
    <SettingsPage title="Phone numbers" detail="The numbers your business calls and texts from.">
      <OwnerOnly owner={owner} />
      <Problem text={on.error ?? (open || buying ? null : problem)} />
      {on.data ? (
        <Panel title="Your numbers">
          {on.data.length === 0 ? <p className="text-sm text-slate-600">No numbers here yet. Bring in the ones you already have in Twilio, or find a new one.</p> : null}
          <ul className="divide-y divide-slate-100">
            {on.data.map((n) => (
              <li key={n.id} className="flex items-center justify-between gap-3 py-2.5">
                <div>
                  <p className="text-sm font-medium text-slate-900">{formatPhone(n.e164)}</p>
                  <p className="text-xs text-slate-500">{[n.label !== n.e164 && n.label, team.data?.find((m) => m.id === n.operator_id)?.name].filter(Boolean).join(', ') || 'No name yet'}</p>
                </div>
                {owner ? <Button size="sm" variant="outline" aria-label={`Change ${formatPhone(n.e164)}`} onClick={() => { close(); setOpen(n) }}>Change</Button> : null}
              </li>
            ))}
          </ul>
          {owner ? <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={() => void work(async () => on.setData((await api.syncPhoneNumbers(loc)).numbers))}>Bring in my Twilio numbers</Button> : null}
        </Panel>
      ) : null}

      {owner ? (
        <Panel title="Find a new number">
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void work(async () => setFound((await api.findPhoneNumbers(loc, area)).numbers)) }}>
            <div className="w-32">
              <Label htmlFor="area">Area code</Label>
              <Input id="area" inputMode="numeric" className="mt-1" placeholder="404" value={area} onChange={(e) => setArea(e.target.value.replace(/\D/g, '').slice(0, 3))} />
            </div>
            <Button type="submit" disabled={area.length !== 3 || busy}>Search</Button>
          </form>
          {found?.length === 0 ? <p className="mt-3 text-sm text-slate-600">Twilio has none in that area code right now. Try one nearby.</p> : null}
          <ul className="mt-2 divide-y divide-slate-100">
            {found?.map((n) => (
              <li key={n.e164} className="flex items-center justify-between gap-3 py-2.5">
                <div>
                  <p className="text-sm font-medium text-slate-900">{formatPhone(n.e164)}</p>
                  <p className="text-xs text-slate-500">{[n.locality, n.region].filter(Boolean).join(', ')}</p>
                </div>
                <Button size="sm" variant="outline" aria-label={`Buy ${formatPhone(n.e164)}`} onClick={() => { close(); setBuying(n) }}>Buy</Button>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Moves loc={loc} owner={owner} />

      {buying ? (
        <Dialog title={formatPhone(buying.e164)} busy={busy} onClose={close}>
          <p className="text-sm text-slate-600">This buys the number. Twilio charges your Twilio account for it every month until you release it there.</p>
          <TypeToConfirm words={`BUY ${buying.e164}`} typed={typed} onType={setTyped} />
          <Problem text={problem} />
          <Button disabled={busy || typed.trim() !== `BUY ${buying.e164}`} onClick={() => void finish(() => api.buyPhoneNumber(loc, buying.e164, typed.trim())).then((ok) => ok && setFound(null))}>{busy ? 'Buying…' : 'Buy this number'}</Button>
        </Dialog>
      ) : null}

      {open ? (
        <Dialog title={formatPhone(open.e164)} busy={busy} onClose={close}>
          <div>
            <Label htmlFor="number-name">Name</Label>
            <Input id="number-name" className="mt-1" maxLength={80} placeholder="Main line" value={open.label ?? ''} onChange={(e) => setOpen({ ...open, label: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="number-owner">Belongs to</Label>
            <select id="number-owner" className={`mt-1 ${selectClass}`} value={open.operator_id ?? ''} onChange={(e) => setOpen({ ...open, operator_id: e.target.value || null })}>
              <option value="">The whole team</option>
              {team.data?.map((m) => <option key={m.id} value={m.id}>{m.name ?? 'No name yet'}</option>)}
            </select>
          </div>
          <Problem text={problem} />
          <Button size="sm" disabled={busy} onClick={() => void finish(() => api.updatePhoneNumber(loc, open.id, { label: open.label?.trim() || null, operatorId: open.operator_id }))}>Save</Button>
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">Connect to OpenLevel</h3>
            <p className="text-sm text-slate-600">Calls and texts to this number will come to OpenLevel instead of wherever they go today.</p>
            <TypeToConfirm words={`CONNECT ${open.e164}`} typed={typed} onType={setTyped} />
            <Button size="sm" variant="outline" disabled={busy || typed.trim() !== `CONNECT ${open.e164}`} onClick={() => void finish(() => api.connectPhoneNumber(loc, open.id, typed.trim()))}>Connect</Button>
          </div>
        </Dialog>
      ) : null}
    </SettingsPage>
  )
}

const STATES: Record<NumberMove['status'], string> = {
  draft: 'Not sent yet', submitted: 'Sent to Twilio', in_review: 'Being checked', completed: 'Moved', rejected: 'Turned down', canceled: 'Cancelled',
}
const NEXT = ['in_review', 'completed', 'rejected', 'canceled'] as const
const BLANK = { numbers: '', customerName: '', customerType: 'Business' as 'Business' | 'Individual', carrierName: '', email: '', date: '', note: '' }
const NOTHING = { account: '', pin: '', typed: '' }

/** Moving a number you already own to Twilio. */
function Moves({ loc, owner }: { loc: string; owner: boolean }) {
  const on = useLoaded(async (l) => (await api.numberMoves(l)).ports, loc)
  const [draft, setDraft] = useState<typeof BLANK | null>(null)
  const [open, setOpen] = useState<NumberMove | null>(null)
  const [send, setSend] = useState(NOTHING)
  const { busy, problem, work, clear } = useWork()

  const close = () => { setDraft(null); setOpen(null); setSend(NOTHING); clear() }
  const finish = async (action: () => Promise<unknown>) => {
    if (await work(action)) close()
    // A refused send can still change the request's note, so the list is read again either way.
    await on.reload()
  }
  const create = (d: typeof BLANK) =>
    finish(async () =>
      api.createNumberMove(loc, {
        numbers: numbersToMove(d.numbers), customerName: d.customerName.trim(), customerType: d.customerType, notificationEmails: [d.email.trim()],
        ...(d.carrierName.trim() && { carrierName: d.carrierName.trim() }), ...(d.date && { targetPortInDate: d.date }), ...(d.note.trim() && { note: d.note.trim() }),
      }),
    )

  return (
    <Panel title="Move a number from another company" detail="Keep the number your customers know and bring it to Twilio. Do not cancel your old phone company until it has moved.">
      <Problem text={on.error} />
      <ul className="divide-y divide-slate-100">
        {on.data?.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 py-2.5">
            <div>
              <p className="text-sm font-medium text-slate-900">{p.numbers.map((n) => formatPhone(n)).join(', ')}</p>
              <p className="text-xs text-slate-500">{[STATES[p.status], p.note].filter(Boolean).join('. ')}</p>
            </div>
            {owner ? <Button size="sm" variant="outline" onClick={() => { close(); setOpen(p) }}>{p.status === 'draft' ? 'Send' : 'Update'}</Button> : null}
          </li>
        ))}
      </ul>
      {owner ? <Button size="sm" variant="outline" className="mt-2" onClick={() => { close(); setDraft(BLANK) }}>New request</Button> : null}

      {draft ? (
        <Dialog title="New request" busy={busy} onClose={close}>
          <div>
            <Label htmlFor="move-numbers">Numbers to move, one on each line</Label>
            <Textarea id="move-numbers" className="mt-1" rows={2} value={draft.numbers} onChange={(e) => setDraft({ ...draft, numbers: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="move-name">Name on the phone bill</Label>
            <Input id="move-name" className="mt-1" value={draft.customerName} onChange={(e) => setDraft({ ...draft, customerName: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="move-type">The bill belongs to</Label>
            <select id="move-type" className={`mt-1 ${selectClass}`} value={draft.customerType} onChange={(e) => setDraft({ ...draft, customerType: e.target.value as 'Business' | 'Individual' })}>
              <option value="Business">Business</option>
              <option value="Individual">Person</option>
            </select>
          </div>
          <div>
            <Label htmlFor="move-carrier">Phone company now</Label>
            <Input id="move-carrier" className="mt-1" value={draft.carrierName} onChange={(e) => setDraft({ ...draft, carrierName: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="move-email">Email for updates</Label>
            <Input id="move-email" type="email" className="mt-1" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="move-date">Day to move, or empty for as soon as possible</Label>
            <Input id="move-date" type="date" className="mt-1" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="move-note">Note</Label>
            <Textarea id="move-note" className="mt-1" rows={2} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          </div>
          <Problem text={problem} />
          <Button disabled={busy || !draft.customerName.trim() || !draft.email.trim()} onClick={() => void create(draft)}>{busy ? 'Saving…' : 'Save request'}</Button>
          <p className="text-xs text-slate-500">Saving does not send it. You check it and send it next.</p>
        </Dialog>
      ) : null}

      {open?.status === 'draft' ? (
        <Dialog title="Send to Twilio" busy={busy} onClose={close}>
          <p className="text-sm text-slate-600">These are on your phone bill. They go straight to Twilio and are not saved here.</p>
          <div>
            <Label htmlFor="move-account">Account number at your phone company</Label>
            <Input id="move-account" className="mt-1" autoComplete="off" value={send.account} onChange={(e) => setSend({ ...send, account: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="move-pin">Transfer PIN, if they gave you one</Label>
            <Input id="move-pin" className="mt-1" autoComplete="off" value={send.pin} onChange={(e) => setSend({ ...send, pin: e.target.value })} />
          </div>
          <TypeToConfirm words="SUBMIT PORT" typed={send.typed} onType={(typed) => setSend({ ...send, typed })} />
          <Problem text={problem} />
          <Button
            disabled={busy || !send.account.trim() || send.typed.trim() !== 'SUBMIT PORT'}
            onClick={() => void finish(() => api.sendNumberMove(loc, open.id, { confirm: send.typed.trim(), losingCarrierAccountNumber: send.account.trim(), ...(send.pin.trim() && { losingCarrierPin: send.pin.trim() }) }))}
          >
            {busy ? 'Sending…' : 'Send to Twilio'}
          </Button>
          <p className="text-xs text-slate-500">After sending, check that the request shows in your Twilio console.</p>
        </Dialog>
      ) : open ? (
        <Dialog title="What did they tell you?" busy={busy} onClose={close}>
          <Problem text={problem} />
          <div className="grid gap-2">
            {NEXT.map((s) => <Button key={s} variant={open.status === s ? 'brand' : 'outline'} disabled={busy} onClick={() => void finish(() => api.updateNumberMove(loc, open.id, s))}>{STATES[s]}</Button>)}
          </div>
        </Dialog>
      ) : null}
    </Panel>
  )
}
