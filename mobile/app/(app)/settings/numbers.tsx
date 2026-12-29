import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { OwnerOnly, TypeToConfirm } from '@/components/business-settings'
import { icons } from '@/components/icons'
import { Pick } from '@/components/pick'
import { Text } from '@/components/text'
import { Button, Empty, Field, Heading, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api } from '@/lib/api'
import { phoneLabel } from '@/lib/people'

interface PhoneNumber { id: string; e164: string; twilio_sid: string | null; label: string | null; operator_id: string | null; source: string }
interface Found { e164: string; locality: string | null; region: string | null }

/** The business's Twilio numbers (workflows/phone-numbers/CONTEXT.md). Buying and connecting need the exact words typed. */
export default function PhoneNumbers() {
  const router = useRouter()
  const { location, operator } = useSession()
  const loc = location?.id ?? ''
  const owner = operator?.role === 'owner'
  const on = useLoad<PhoneNumber[]>(async () => (await api.get(loc, 'phone-numbers')).numbers, [loc])
  const team = useLoad<{ id: string; name: string | null; email: string }[]>(async () => (await api.get(loc, 'team')).team, [loc])
  const [open, setOpen] = useState<PhoneNumber | null>(null)
  const [area, setArea] = useState('')
  const [found, setFound] = useState<Found[] | null>(null)
  const [buying, setBuying] = useState<Found | null>(null)
  const [typed, setTyped] = useState('')
  const { busy, problem, act, clear } = useAct()

  const sync = () => act(async () => on.setData((await api.change(loc, 'POST', 'phone-numbers/sync')).numbers))
  const search = () => act(async () => setFound((await api.get(loc, `phone-numbers/available?country=US&areaCode=${area}`)).numbers))
  const finish = async (work: () => Promise<unknown>) => {
    if (!(await act(work))) return false
    setOpen(null)
    setBuying(null)
    await on.reload()
    return true
  }
  const show = (n: PhoneNumber) => { clear(); setTyped(''); setOpen(n) }

  return (
    <Screen title="Phone numbers" on={on}>
      <OwnerOnly owner={owner} />
      {!open && !buying && <Problem text={problem} />}
      {on.data?.length === 0 && <Empty icon={icons.call} text="No numbers here yet. Bring in the ones you already have in Twilio, or find a new one." />}
      {on.data?.map((n) => (
        <Row
          key={n.id}
          title={phoneLabel(n.e164)}
          detail={[n.label !== n.e164 && n.label, team.data?.find((m) => m.id === n.operator_id)?.name].filter(Boolean).join(', ') || 'No name yet'}
          icon={icons.call}
          onPress={owner ? () => show(n) : undefined}
        />
      ))}
      {owner && (
        <>
          <Button title="Bring in my Twilio numbers" tone="quiet" className="mt-2" busy={busy && !open && !buying} onPress={() => void sync()} />
          <Button title="Move a number from another company" tone="quiet" className="mt-2" onPress={() => router.push('/settings/porting' as never)} />
          <Heading>Find a new number</Heading>
          <Field label="Area code" value={area} onChangeText={(text) => setArea(text.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" placeholder="404" />
          <Button title="Search" disabled={area.length !== 3} busy={busy && !open && !buying} onPress={() => void search()} />
          {found?.length === 0 && <Text className="mt-3 text-sm text-slate-600">Twilio has none in that area code right now. Try one nearby.</Text>}
          {found?.map((n) => (
            <Row key={n.e164} title={phoneLabel(n.e164)} detail={[n.locality, n.region].filter(Boolean).join(', ') || null} onPress={() => { clear(); setTyped(''); setBuying(n) }} />
          ))}
        </>
      )}

      <Sheet open={!!buying} title={phoneLabel(buying?.e164 ?? '')} onClose={() => setBuying(null)}>
        {buying && (
          <>
            <Text className="mb-3 text-sm text-slate-600">This buys the number. Twilio charges your Twilio account for it every month until you release it there.</Text>
            <TypeToConfirm words={`BUY ${buying.e164}`} typed={typed} onType={setTyped} />
            <Problem text={problem} />
            <Button
              title="Buy this number"
              busy={busy}
              disabled={typed.trim() !== `BUY ${buying.e164}`}
              onPress={() => void finish(() => api.change(loc, 'POST', 'phone-numbers/buy', { number: buying.e164, confirm: typed.trim() })).then((ok) => ok && setFound(null))}
            />
          </>
        )}
      </Sheet>

      <Sheet open={!!open} title={phoneLabel(open?.e164 ?? '')} onClose={() => setOpen(null)}>
        {open && (
          <>
            <Field label="Name" value={open.label ?? ''} onChangeText={(label) => setOpen({ ...open, label })} placeholder="Main line" maxLength={80} />
            <Pick
              label="Belongs to"
              options={[{ id: '', label: 'The whole team' }, ...(team.data ?? []).map((m) => ({ id: m.id, label: m.name || m.email }))]}
              value={open.operator_id ?? ''}
              onChange={(id) => setOpen({ ...open, operator_id: id || null })}
            />
            <Problem text={problem} />
            <Button title="Save" busy={busy} onPress={() => void finish(() => api.change(loc, 'PATCH', `phone-numbers/${open.id}`, { label: open.label?.trim() || null, operatorId: open.operator_id }))} />
            <Heading>Connect to OpenLevel</Heading>
            <Text className="mb-3 text-sm text-slate-600">Calls and texts to this number will come to OpenLevel instead of wherever they go today.</Text>
            <TypeToConfirm words={`CONNECT ${open.e164}`} typed={typed} onType={setTyped} />
            <Button
              title="Connect"
              tone="quiet"
              disabled={busy || typed.trim() !== `CONNECT ${open.e164}`}
              onPress={() => void finish(() => api.change(loc, 'POST', `phone-numbers/${open.id}/connect`, { confirm: typed.trim() }))}
            />
          </>
        )}
      </Sheet>
    </Screen>
  )
}
