import { useRouter } from 'expo-router'
import { useState } from 'react'
import type { Contact } from '@/components/contact-form'
import { icons } from '@/components/icons'
import { PickContact } from '@/components/pick-contact'
import { Text } from '@/components/text'
import { Button, Empty, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { slugify } from '@/lib/capture'
import { money } from '@/lib/format'
import { personName } from '@/lib/people'
import { type ProposalContent, proposalStatus, total } from '@/lib/selling'

interface Proposal { id: string; title: string; status: string; contact_id: string | null; content: ProposalContent }

/** Every proposal and where it stands (src/features/proposals/ProposalsPage.tsx). */
export default function ProposalsScreen() {
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const on = useLoad(async () => {
    const [{ proposals }, { contacts }] = await Promise.all([api.get(loc, 'proposals'), api.getContacts(loc)])
    return { proposals: proposals as Proposal[], names: new Map((contacts as Contact[]).map((c) => [c.id, personName(c)])) }
  }, [loc])
  const [title, setTitle] = useState<string | null>(null)
  const [who, setWho] = useState<Contact | null>(null)
  const [picking, setPicking] = useState(false)
  const { busy, problem, act, clear } = useAct()
  const create = () =>
    act(async () => {
      const name = title?.trim() ?? ''
      // The end keeps two proposals with the same title from sharing a web address.
      const slug = `${slugify(name) || 'proposal'}-${Date.now().toString(36)}`
      const { proposal } = await api.change(loc, 'POST', 'proposals', { title: name, slug, contactId: who?.id ?? null })
      setTitle(null)
      void on.reload()
      router.push(`/proposals/${proposal.id}`)
    })
  return (
    <Screen top title="Proposals" on={on}>
      <Button title="New proposal" className="mb-4" onPress={() => { clear(); setWho(null); setTitle('') }} />
      {on.data?.proposals.length === 0 && <Empty icon={icons.note} text="No proposals yet. Create one to quote a contact." />}
      {on.data?.proposals.map((p) => (
        <Row
          key={p.id}
          title={p.title}
          detail={[money(total(p.content)), p.contact_id ? on.data?.names.get(p.contact_id) : 'No contact'].filter(Boolean).join(' · ')}
          right={<Text className={`text-xs font-bold ${p.status === 'signed' ? 'text-emerald-700' : p.status === 'declined' ? 'text-rose-600' : 'text-slate-500'}`}>{proposalStatus(p.status)}</Text>}
          onPress={() => router.push(`/proposals/${p.id}`)}
        />
      ))}
      <Sheet open={title !== null && !picking} title="New proposal" onClose={() => setTitle(null)}>
        <Field label="Title" value={title ?? ''} onChangeText={setTitle} placeholder="Roof repair for Sam" />
        <Row title={who ? personName(who) : 'Choose who it is for'} detail={who ? 'Tap to change' : 'You can leave this empty'} onPress={() => setPicking(true)} />
        <Problem text={problem} />
        <Button title="Create draft" busy={busy} disabled={!title?.trim()} onPress={() => void create()} />
      </Sheet>
      <PickContact open={picking} locationId={loc} onClose={() => setPicking(false)} onPick={(c) => { setWho(c); setPicking(false) }} />
    </Screen>
  )
}
