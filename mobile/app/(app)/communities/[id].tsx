import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { View } from 'react-native'
import { useSession } from '@/app/ctx'
import { popUp } from '@/components/ask'
import { LiveCard } from '@/components/live-card'
import { Pick } from '@/components/pick'
import { PickContact } from '@/components/pick-contact'
import { ShareLink } from '@/components/share-link'
import { Text } from '@/components/text'
import { Button, Choices, Field, Problem, Row, Screen, Sheet, useLoad } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { api, BASE_URL } from '@/lib/api'
import { ago } from '@/lib/format'
import { inChannel, ROLES } from '@/lib/groups'
import { personName } from '@/lib/people'

interface Channel { id: string; name: string; postCount: number }
interface Member { id: string; name: string; email: string | null; role: string; contact_id: string | null }
export interface Post {
  id: string; channel_id: string; title: string | null; body: string; pinned: boolean; created_at: string
  channelName: string | null; authorName: string | null; likes: number; comments: number
  commentThread: { id: string; body: string; authorName: string | null; created_at: string }[]
}
export interface Detail { community: { name: string; description: string | null; status: string }; channels: Channel[]; members: Member[]; posts: Post[]; publicUrl: string }
interface MemberDraft { id: string | null; contact: string | null; name: string; email: string; role: string }
interface PostDraft { channel: string; author: string; title: string; body: string }

const TABS = [{ id: 'posts', label: 'Posts' }, { id: 'channels', label: 'Channels' }, { id: 'members', label: 'Members' }]

/** One community (CommunityBuilder.tsx). */
export default function CommunityScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const loc = useSession().location?.id ?? ''
  const path = `communities/${id}`
  const on = useLoad<Detail>(() => api.get(loc, path), [loc, path])
  const [tab, setTab] = useState('posts')
  const [only, setOnly] = useState('')
  const [about, setAbout] = useState<{ name: string; description: string } | null>(null)
  const [channel, setChannel] = useState<{ id: string | null; name: string } | null>(null)
  const [member, setMember] = useState<MemberDraft | null>(null)
  const [post, setPost] = useState<PostDraft | null>(null)
  const [picking, setPicking] = useState(false)
  const { busy, problem, act, clear } = useAct()
  const data = on.data
  const live = data?.community.status === 'published'
  const shown = inChannel(data?.posts ?? [], only)

  const run = async (work: () => Promise<unknown>) => {
    const ok = await act(work)
    await on.reload()
    if (ok) { setAbout(null); setChannel(null); setMember(null); setPost(null) }
  }
  const drop = (title: string, text: string, where: string, after?: () => void) =>
    popUp(title, text, [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void run(() => api.change(loc, 'DELETE', where).then(after)) },
    ])
  const dropAll = () =>
    popUp('Delete this community?', 'Its channels, members, posts and comments are gone for good.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void act(() => api.change(loc, 'DELETE', path)).then((ok) => ok && router.back()) },
    ])
  const saveMember = () => {
    if (!member) return
    const body = { name: member.name.trim(), email: member.email.trim() || null, role: member.role }
    void run(() => (member.id ? api.change(loc, 'PATCH', `${path}/members/${member.id}`, body) : api.change(loc, 'POST', `${path}/members`, { ...body, contactId: member.contact })))
  }
  const savePost = () =>
    post && void run(() => api.change(loc, 'POST', `${path}/posts`, { channelId: post.channel, memberId: post.author || null, title: post.title.trim() || null, body: post.body.trim() }))
  const closed = !about && !channel && !member && !post

  return (
    <Screen title={data?.community.name ?? 'Community'} on={on}>
      {data && (
        <>
          <LiveCard
            live={live} busy={busy} on="Anyone with the link can read it." off="Nobody can open it until you put it live."
            ask="Anyone with the link can read every post and comment, with names." warn="The link stops working until you put it live again. Nothing is deleted."
            onChange={(next) => void run(() => api.change(loc, 'PATCH', path, { status: next ? 'published' : 'draft' }))}
          >
            {live && <View className="mt-3"><ShareLink url={`${BASE_URL}${data.publicUrl}`} /></View>}
          </LiveCard>
          <Row title="Community details" detail={data.community.description || 'Name and description'} onPress={() => { clear(); setAbout({ name: data.community.name, description: data.community.description ?? '' }) }} />
          {closed && <Problem text={problem} />}
          <Choices options={TABS} value={tab} onChange={setTab} />

          {tab === 'posts' && (
            <>
              {data.channels.length > 1 && <Choices options={[{ id: '', label: 'All' }, ...data.channels.map((c) => ({ id: c.id, label: c.name }))]} value={only} onChange={setOnly} />}
              {data.channels.length === 0 ? (
                <Text className="mb-3 text-sm text-slate-500">Add a channel first, on the Channels tab.</Text>
              ) : (
                <Button title="Write a post" className="mb-4" onPress={() => { clear(); setPost({ channel: only || data.channels[0]!.id, author: '', title: '', body: '' }) }} />
              )}
              {data.channels.length > 0 && shown.length === 0 && <Text className="mb-3 text-sm text-slate-500">No posts yet.</Text>}
              {shown.map((p) => (
                <Row
                  key={p.id}
                  title={p.title || p.body}
                  detail={[p.pinned && 'Pinned', p.authorName ?? 'No author', p.channelName, `${p.likes} likes`, `${p.comments} comments`].filter(Boolean).join(', ')}
                  right={<Text className="text-xs text-slate-500">{ago(p.created_at)}</Text>}
                  onPress={() => router.push(`/communities/post?community=${id}&id=${p.id}`)}
                />
              ))}
            </>
          )}
          {tab === 'channels' && (
            <>
              {data.channels.length === 0 && <Text className="mb-3 text-sm text-slate-500">No channels yet.</Text>}
              {data.channels.map((c) => <Row key={c.id} title={c.name} detail={`${c.postCount} ${c.postCount === 1 ? 'post' : 'posts'}`} onPress={() => { clear(); setChannel({ id: c.id, name: c.name }) }} />)}
              <Button title="Add a channel" tone="quiet" onPress={() => { clear(); setChannel({ id: null, name: '' }) }} />
            </>
          )}
          {tab === 'members' && (
            <>
              {data.members.length === 0 && <Text className="mb-3 text-sm text-slate-500">No members yet.</Text>}
              {data.members.map((m) => (
                <Row key={m.id} title={m.name} detail={m.email} right={<Text className="text-xs font-bold text-slate-500">{ROLES.find((r) => r.id === m.role)?.label ?? 'Member'}</Text>}
                  onPress={() => { clear(); setMember({ id: m.id, contact: m.contact_id, name: m.name, email: m.email ?? '', role: m.role }) }} />
              ))}
              <Button title="Add a member" tone="quiet" onPress={() => { clear(); setMember({ id: null, contact: null, name: '', email: '', role: 'member' }) }} />
            </>
          )}
          <Button className="mt-8" title="Delete community" tone="danger" busy={busy} onPress={dropAll} />

          <Sheet open={!!about} title="Community details" onClose={() => setAbout(null)}>
            <Field label="Name" value={about?.name ?? ''} onChangeText={(name) => setAbout((a) => a && { ...a, name })} />
            <Field label="Description" value={about?.description ?? ''} onChangeText={(description) => setAbout((a) => a && { ...a, description })} multiline placeholder="A short summary people see at the top." />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!about?.name.trim()} onPress={() => void run(() => api.change(loc, 'PATCH', path, { name: about?.name.trim(), description: about?.description.trim() || null }))} />
          </Sheet>
          <Sheet open={!!channel} title={channel?.id ? 'Edit channel' : 'New channel'} onClose={() => setChannel(null)}>
            <Field label="Channel name" value={channel?.name ?? ''} onChangeText={(name) => setChannel((c) => c && { ...c, name })} placeholder="Wins" />
            <Problem text={problem} />
            <Button title="Save" busy={busy} disabled={!channel?.name.trim()}
              onPress={() => void run(() => (channel?.id ? api.change(loc, 'PATCH', `${path}/channels/${channel.id}`, { name: channel.name.trim() }) : api.change(loc, 'POST', `${path}/channels`, { name: channel?.name.trim() })))} />
            {!!channel?.id && (
              <Button className="mt-2" title="Delete channel" tone="danger" busy={busy}
                onPress={() => drop(`Delete ${channel.name}?`, 'Every post and comment in it is gone for good.', `${path}/channels/${channel.id}`, () => setOnly(''))} />
            )}
          </Sheet>
          <Sheet open={!!member && !picking} title={member?.id ? 'Edit member' : 'New member'} onClose={() => setMember(null)}>
            {member && (
              <>
                {!member.id && <Button className="mb-3" title={member.contact ? 'Choose another contact' : 'Choose a contact'} tone="quiet" onPress={() => setPicking(true)} />}
                <Field label="Name" value={member.name} onChangeText={(name) => setMember({ ...member, name })} />
                <Field label="Email (optional)" value={member.email} onChangeText={(email) => setMember({ ...member, email })} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" />
                <Choices options={ROLES} value={member.role} onChange={(role) => setMember({ ...member, role })} />
                <Problem text={problem} />
                <Button title="Save" busy={busy} disabled={!member.name.trim()} onPress={saveMember} />
                {!!member.id && !!member.contact && <Button className="mt-2" title="Open contact" tone="quiet" onPress={() => { setMember(null); router.push(`/contact/${member.contact}`) }} />}
                {!!member.id && <Button className="mt-2" title="Remove member" tone="danger" busy={busy} onPress={() => drop(`Remove ${member.name}?`, 'Their likes go too. Their posts and comments stay, without a name.', `${path}/members/${member.id}`)} />}
              </>
            )}
          </Sheet>
          <PickContact open={picking} locationId={loc} onClose={() => setPicking(false)} onPick={(c) => { setMember((m) => m && { ...m, contact: c.id, name: personName(c), email: c.emails?.[0] ?? '' }); setPicking(false) }} />
          <Sheet open={!!post} title="New post" onClose={() => setPost(null)}>
            {post && (
              <>
                <Pick label="Channel" options={data.channels.map((c) => ({ id: c.id, label: c.name }))} value={post.channel} onChange={(to) => setPost({ ...post, channel: to })} />
                <Pick label="Post as" options={[{ id: '', label: 'No name' }, ...data.members.map((m) => ({ id: m.id, label: m.name }))]} value={post.author} onChange={(author) => setPost({ ...post, author })} />
                <Field label="Title (optional)" value={post.title} onChangeText={(title) => setPost({ ...post, title })} />
                <Field label="Post" value={post.body} onChangeText={(body) => setPost({ ...post, body })} multiline />
                <Problem text={problem} />
                <Button title="Post it" busy={busy} disabled={!post.body.trim()} onPress={savePost} />
              </>
            )}
          </Sheet>
        </>
      )}
    </Screen>
  )
}
