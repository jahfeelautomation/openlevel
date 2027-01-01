import { ArrowLeft, MessageSquare, Phone, UserRound } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Avatar } from '../../components/ui/avatar'
import { Badge } from '../../components/ui/badge'
import { Input } from '../../components/ui/input'
import { NextStepCard } from '../../components/ui/next-step-card'
import { PageSpinner } from '../../components/ui/spinner'
import { type Contact, type Conversation, type FoundMessage, type Message, type ReplyDraft, type SocialInboxStatus, type TeamMember, type Unanswered, api } from '../../lib/api'
import { cn, formatPhone, relativeTime, sinceText } from '../../lib/utils'
import { useAuth } from '../../state/auth'
import { useTenant } from '../../state/location'
import { ConversationControls } from './ConversationControls'
import { type InboxFilter, conversationsWithDrafts, countText, filterConversations, longestWaiting, shortQuote } from './inbox-view'
import { Composer } from './Composer'
import { foundRow, wordsToFind } from './message-search'
import { ReviewPanel } from './ReviewPanel'
import { inboxWarning, isSocial, isTextCopy, replyWindow, socialChannel, socialName } from './social-view'
import { Thread } from './Thread'

interface LoadedThread {
  key: string
  messages: Message[]
  drafts: ReplyDraft[]
  /** The customer texted STOP: no reply box, a notice instead. */
  textOptedOut: boolean
}

export function InboxPage() {
  const { current } = useTenant()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const loc = current?.id

  const [conversations, setConversations] = useState<Conversation[]>([])
  const [contactsById, setContactsById] = useState<Record<string, Contact>>({})
  const [listStatus, setListStatus] = useState<'loading' | 'ready'>('loading')
  const [loaded, setLoaded] = useState<LoadedThread | null>(null)
  const [threadError, setThreadError] = useState(false)
  const [filter, setFilter] = useState<InboxFilter>('open')
  const [team, setTeam] = useState<TeamMember[] | null>(null)
  // For the next step and the AI-reply markers (design/CONTEXT.md). Null until loaded or if they fail.
  const [unanswered, setUnanswered] = useState<Unanswered[] | null>(null)
  const [draftIds, setDraftIds] = useState<Set<string>>(new Set())
  const [social, setSocial] = useState<SocialInboxStatus | null>(null)
  // The time left to reply on Instagram and Messenger counts down while the page is open.
  const [now, setNow] = useState(() => new Date())
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<{ words: string; found: FoundMessage[] | null } | null>(null)
  const words = wordsToFind(search)
  const me = useAuth().operator?.id ?? null

  // A late response for another conversation, or an older reload, is ignored.
  const key = loc && id ? `${loc}/${id}` : ''
  const openKey = useRef(key)
  const lastRequest = useRef(0)
  const thread = loaded?.key === key ? loaded : null

  const loadConversations = useCallback(async (locId: string) => {
    const [convs, contacts] = await Promise.all([api.conversations(locId), api.contacts(locId)])
    setConversations(convs.conversations)
    setContactsById(Object.fromEntries(contacts.contacts.map((c) => [c.id, c])))
    setListStatus('ready')
    // Only read. If these fail the inbox still works, just without the next step and markers.
    api
      .unanswered(locId)
      .then((r) => setUnanswered(r.conversations))
      .catch(() => setUnanswered(null))
    api
      .waitingDrafts(locId)
      .then((r) => setDraftIds(conversationsWithDrafts(r.drafts)))
      .catch(() => setDraftIds(new Set()))
  }, [])

  const loadThread = useCallback(async (locId: string, convId: string) => {
    const requestKey = `${locId}/${convId}`
    if (openKey.current !== requestKey) return
    const request = ++lastRequest.current
    try {
      const [t, d] = await Promise.all([api.thread(locId, convId), api.replyDrafts(locId, convId)])
      if (request !== lastRequest.current) return
      setLoaded({ key: requestKey, messages: t.messages, drafts: d.drafts, textOptedOut: t.textOptedOut === true })
      setThreadError(false)
    } catch {
      if (request === lastRequest.current) setThreadError(true)
    }
  }, [])

  useEffect(() => {
    if (!loc) return
    let live = true
    setTeam(null)
    setSocial(null)
    api
      .socialInbox(loc)
      .then((s) => live && setSocial(s))
      .catch(() => undefined)
    api
      .team(loc)
      .then((r) => live && setTeam(r.team))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [loc])

  useEffect(() => {
    if (!loc) return
    setListStatus('loading')
    // Another location's waiting list or markers must never show here, even for a moment.
    setUnanswered(null)
    setDraftIds(new Set())
    void loadConversations(loc).catch(() => setListStatus('ready'))
  }, [loc, loadConversations])

  // Another location's search must never show here.
  useEffect(() => {
    setSearch('')
    setResults(null)
  }, [loc])

  // Look a moment after the typing stops. An answer for older words is ignored.
  useEffect(() => {
    if (!loc || !words) return
    let live = true
    const timer = setTimeout(() => {
      api
        .searchMessages(loc, words)
        .then((r) => live && setResults({ words, found: r.found }))
        .catch(() => live && setResults({ words, found: null }))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [loc, words])

  useEffect(() => {
    openKey.current = key
    lastRequest.current++
    setThreadError(false)
    if (!loc || !id) return
    void loadThread(loc, id)
    api.seenConversation(loc, id).catch(() => undefined)
  }, [loc, id, key, loadThread])

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(timer)
  }, [])

  // Keep checking while a message is being sent, and more slowly while an Instagram reply waits for the relay,
  // so its result shows without a reload. This only reads.
  useEffect(() => {
    if (!loc || !id || !thread) return
    const sending = thread.messages.some((m) => m.status === 'sending' && !m.needs_check)
    if (!sending && !thread.messages.some((m) => m.status === 'queued')) return
    const timer = setTimeout(() => void loadThread(loc, id), sending ? 5000 : 30_000)
    return () => clearTimeout(timer)
  }, [loc, id, thread, loadThread])

  const nameFor = useCallback(
    (conv: Conversation): string => {
      if (isSocial(conv)) return socialName(conv)
      const c = conv.contact_id ? contactsById[conv.contact_id] : undefined
      return c?.name ?? formatPhone(c?.phones[0]) ?? 'Unknown contact'
    },
    [contactsById],
  )

  const selected = useMemo(() => conversations.find((c) => c.id === id), [conversations, id])
  const selectedContact = selected?.contact_id ? contactsById[selected.contact_id] : undefined

  const selectedWindow = selected ? replyWindow(selected.reply_window_ends_at, now) : null
  const socialWarning = inboxWarning(social)

  const reload = useCallback(() => {
    if (loc && id) void loadThread(loc, id)
    if (loc) void loadConversations(loc).catch(() => {})
  }, [loc, id, loadThread, loadConversations])

  // The one next step: the customer who has waited longest for a reply, the same list Today shows.
  const waitingLongest = unanswered ? longestWaiting(unanswered) : null
  const nextCard =
    unanswered === null || listStatus === 'loading' ? null : (
      <NextStepCard
        testId="inbox-next-step"
        label={waitingLongest ? `Next step · Wrote ${sinceText(waitingLongest.last_message_at, new Date())}` : 'Next step'}
        title={
          waitingLongest
            ? `${waitingLongest.contact_name ?? 'A customer'} is waiting for a reply`
            : 'Every customer has had a reply'
        }
        detail={
          waitingLongest
            ? waitingLongest.last_message
              ? `“${shortQuote(waitingLongest.last_message)}”`
              : undefined
            : 'The customer who has waited longest for a reply shows up here first.'
        }
        action={waitingLongest ? { text: 'Open conversation', to: `/conversations/${waitingLongest.id}` } : undefined}
      />
    )

  if (!loc) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-400">
        Select a sub-account to view conversations.
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-surface px-6 py-3.5">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Conversations</h1>
          <p className="text-xs text-slate-500">{countText(conversations, filter, me)}</p>
        </div>
        <div role="tablist" aria-label="Show" className="flex gap-1 rounded-lg bg-slate-100 p-1 text-xs">
          {(
            [
              ['open', 'Open'],
              ['mine', 'Mine'],
              ['closed', 'Closed'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                'rounded-md px-2.5 py-1 font-medium',
                filter === value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {socialWarning ? (
        <p role="alert" data-testid="social-inbox-warning" className="bg-rose-50 px-6 py-2 text-sm text-rose-700">
          {socialWarning}{' '}
          <Link to="/settings/social-inbox" className="font-semibold underline">
            Open settings
          </Link>
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* Conversation list. On phones the list and the thread share the same
            screen: the URL decides which one is visible (no id = list, id =
            thread); from lg up both panes render side by side as before. */}
        <div
          data-testid="conversation-list"
          className={cn(
            'ol-scroll w-full flex-col overflow-y-auto border-r border-slate-200 bg-surface lg:flex lg:w-80 lg:shrink-0',
            id ? 'hidden' : 'flex',
          )}
        >
          {nextCard && !id ? <div className="border-b border-slate-200 p-3 lg:hidden">{nextCard}</div> : null}
          <div className="sticky top-0 z-10 border-b border-slate-200 bg-surface p-3">
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search messages"
              aria-label="Search messages"
              maxLength={200}
            />
          </div>
          {words ? (
            results?.words !== words ? (
              <PageSpinner />
            ) : results.found === null ? (
              <p role="alert" className="p-4 text-sm text-rose-700">
                Could not search messages. Try again.
              </p>
            ) : results.found.length === 0 ? (
              <p className="p-4 text-sm text-slate-400">No message has “{words}” in it.</p>
            ) : (
              results.found.map((found) => {
                const row = foundRow(found, words)
                return (
                  <button
                    type="button"
                    key={row.id}
                    onClick={() => navigate(row.path)}
                    className={cn(
                      'flex w-full items-start gap-3 border-b border-slate-50 px-3 py-3 text-left transition-colors',
                      found.conversation_id === id ? 'bg-brand-50' : 'hover:bg-slate-50',
                    )}
                  >
                    <Avatar name={row.who} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-slate-900">{row.who}</p>
                        <span className="shrink-0 text-[11px] text-slate-400">{relativeTime(found.created_at)}</span>
                      </div>
                      <p className="line-clamp-2 text-xs text-slate-500">{row.what}</p>
                    </div>
                  </button>
                )
              })
            )
          ) : listStatus === 'loading' ? (
            <PageSpinner />
          ) : conversations.length === 0 ? (
            <p className="p-4 text-sm text-slate-400">No conversations yet.</p>
          ) : filterConversations(conversations, filter, me).length === 0 ? (
            <p className="p-4 text-sm text-slate-400">
              {filter === 'closed' ? 'No closed conversations.' : filter === 'mine' ? 'Nothing open is assigned to you.' : 'Nothing open.'}
            </p>
          ) : (
            filterConversations(conversations, filter, me).map((conv) => {
              const active = conv.id === id
              const name = nameFor(conv)
              const contact = conv.contact_id ? contactsById[conv.contact_id] : undefined
              const windowLeft = replyWindow(conv.reply_window_ends_at, now)
              return (
                <button
                  type="button"
                  key={conv.id}
                  onClick={() => navigate(`/conversations/${conv.id}`)}
                  className={cn(
                    'flex w-full items-start gap-3 border-b border-slate-50 px-3 py-3 text-left transition-colors',
                    active ? 'bg-brand-50' : 'hover:bg-slate-50',
                  )}
                >
                  <Avatar name={name} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-slate-900">{name}</p>
                      <span className="shrink-0 text-[11px] text-slate-400">
                        {relativeTime(conv.last_message_at)}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-500">
                      {(isSocial(conv) && conv.handle ? `@${conv.handle}` : formatPhone(contact?.phones[0])) || 'Contact'}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="capitalize">
                        {conv.channel ?? 'chat'}
                      </Badge>
                      {windowLeft ? <Badge variant={windowLeft.open ? 'amber' : 'slate'}>{windowLeft.text}</Badge> : null}
                      {draftIds.has(conv.id) ? (
                        <span
                          data-testid="ai-reply-waiting"
                          className="rounded-full border border-suggest-line bg-suggest px-2 py-0.5 text-[11px] font-medium text-suggest-ink"
                        >
                          AI reply waiting
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              )
            })
          )}
        </div>

        {/* Thread + composer */}
        <div
          className={cn(
            'min-w-0 flex-1 flex-col bg-canvas lg:flex',
            id ? 'flex' : 'hidden',
          )}
        >
          {!selected ? (
            <div className="ol-scroll flex h-full flex-col gap-6 overflow-y-auto p-5 sm:p-8">
              {nextCard ? <div className="mx-auto w-full max-w-2xl">{nextCard}</div> : null}
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-slate-400">
                <MessageSquare className="h-8 w-8" />
                <p className="text-sm">Select a conversation to open it.</p>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-surface px-4 py-3 lg:px-5">
                <button
                  type="button"
                  onClick={() => navigate('/conversations')}
                  aria-label="Back to conversations"
                  className="-ml-1 shrink-0 rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 lg:hidden"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <Avatar name={nameFor(selected)} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{nameFor(selected)}</p>
                  <p className="truncate text-xs text-slate-500">
                    {isSocial(selected)
                      ? [selected.handle ? `@${selected.handle}` : null, socialChannel(selected), selectedWindow?.text].filter(Boolean).join(' · ')
                      : formatPhone(selectedContact?.phones[0]) || selected.channel || 'Conversation'}
                    {selected.status === 'closed' ? ' · Closed' : ''}
                  </p>
                </div>
                <ConversationControls
                  key={`controls ${key}`}
                  locationId={loc}
                  conversation={selected}
                  team={team}
                  me={me}
                  onChanged={reload}
                />
              </div>

              {threadError ? (
                <p className="flex items-center justify-between gap-2 bg-rose-50 px-4 py-2 text-xs text-rose-700">
                  Could not load the latest messages. What you see may be out of date.
                  <button type="button" className="font-semibold underline" onClick={reload}>
                    Try again
                  </button>
                </p>
              ) : null}
              {thread ? (
                <>
                  <Thread
                    key={`thread ${key}`}
                    locationId={loc}
                    conversationId={selected.id}
                    messages={thread.messages}
                    onChanged={reload}
                  />
                  {isSocial(selected) ? null : (
                    <ReviewPanel
                      key={`review ${key}`}
                      locationId={loc}
                      conversationId={selected.id}
                      drafts={thread.drafts}
                      onChanged={reload}
                    />
                  )}
                </>
              ) : threadError ? (
                <div className="flex-1" />
              ) : (
                <PageSpinner />
              )}

              {isSocial(selected) && selected.relay_reply ? (
                <Composer
                  key={`composer ${key}`}
                  locationId={loc}
                  conversationId={selected.id}
                  onChanged={reload}
                  relay
                />
              ) : isTextCopy(selected) ? (
                <div role="status" data-testid="text-copy-note" className="border-t border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                  Google Voice text. Reply from Beeper for now. OpenLevel only keeps a copy here.
                </div>
              ) : isSocial(selected) ? (
                <div role="status" data-testid="social-reply-note" className="border-t border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                  {selectedWindow ? `${selectedWindow.text}. ` : ''}Reply in the {socialChannel(selected)} app. OpenLevel cannot send this yet.
                </div>
              ) : thread?.textOptedOut ? (
                <div role="status" data-testid="texts-blocked" className="border-t border-slate-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  This person texted STOP, so nothing can be texted to them. Only they can opt back in, by texting START.
                </div>
              ) : (
                <Composer
                  key={`composer ${key}`}
                  locationId={loc}
                  conversationId={selected.id}
                  onChanged={reload}
                />
              )}
            </>
          )}
        </div>

        {/* Contact side panel */}
        {selected ? (
          <aside className="ol-scroll hidden w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-surface p-5 lg:block">
            <div className="flex flex-col items-center text-center">
              <Avatar name={nameFor(selected)} size="lg" />
              <p className="mt-3 text-sm font-semibold text-slate-900">{nameFor(selected)}</p>
              <p className="text-xs text-slate-500">
                {selectedContact?.source ? `via ${selectedContact.source}` : 'Contact'}
              </p>
            </div>

            <div className="mt-5 space-y-2">
              <SideRow icon={<Phone className="h-4 w-4" />} label="Phone">
                {formatPhone(selectedContact?.phones[0]) || '—'}
              </SideRow>
              {selected.handle ? (
                <SideRow icon={<UserRound className="h-4 w-4" />} label="Handle">
                  @{selected.handle}
                </SideRow>
              ) : null}
              <SideRow icon={<MessageSquare className="h-4 w-4" />} label="Channel">
                <span className="capitalize">{selected.channel ?? '—'}</span>
              </SideRow>
            </div>

            {selectedContact ? (
              <Link
                to={`/contacts/${selectedContact.id}`}
                className="mt-5 flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                <UserRound className="h-4 w-4" />
                View full profile
              </Link>
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  )
}

function SideRow({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
      <div className="mb-0.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">
        {icon}
        {label}
      </div>
      <div className="text-sm text-slate-700">{children}</div>
    </div>
  )
}
