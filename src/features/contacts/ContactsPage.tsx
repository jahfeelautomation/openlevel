import { CheckSquare, ListPlus, RotateCcw, Search, Trash2, Upload, UserPlus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Avatar } from '../../components/ui/avatar'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { PageSpinner } from '../../components/ui/spinner'
import { type Contact, type ContactList, api } from '../../lib/api'
import { cn, formatPhone } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { AddContactDialog } from './AddContactDialog'
import { BulkBar } from './BulkBar'
import { toggleShown } from './bulk-contacts'
import { ImportContactsDialog } from './ImportContactsDialog'
import { ContactListDialog } from './ContactListDialog'
import { Duplicates } from './Duplicates'

export function ContactsPage() {
  const { current } = useTenant()
  const navigate = useNavigate()
  const [contacts, setContacts] = useState<Contact[]>([])
  const [status, setStatus] = useState<'loading' | 'ready'>('loading')
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  // Goes up after an import, so the contacts and any open list are read again.
  const [imports, setImports] = useState(0)
  // The list pane shows either the live book or the Archived (soft-deleted)
  // contacts. Archived rows are loaded lazily the first time the tab is opened.
  const [view, setView] = useState<'active' | 'duplicates' | 'archived'>('active')
  const [archived, setArchived] = useState<Contact[]>([])
  const [archivedStatus, setArchivedStatus] = useState<'idle' | 'loading' | 'ready'>('idle')

  const loc = current?.id

  // Saved lists (workflows/contact-lists/CONTEXT.md). Who is in a list is worked out on the server,
  // the same way campaigns and automations see it; this page only shows the ids it sends back.
  const [lists, setLists] = useState<ContactList[]>([])
  const [listId, setListId] = useState('')
  const [members, setMembers] = useState<{ ids: Set<string>; count: number } | { error: string } | 'loading' | null>(null)
  const [building, setBuilding] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  // Who is ticked while picking several at once; null when not picking.
  const [picked, setPicked] = useState<Set<string> | null>(null)

  useEffect(() => setPicked(null), [loc, view])

  useEffect(() => {
    if (!loc) return
    let active = true
    setListId('')
    api
      .contactLists(loc)
      .then((r) => active && setLists(r.lists))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [loc])

  useEffect(() => {
    if (!loc || !listId) {
      setMembers(null)
      return
    }
    let active = true
    setMembers('loading')
    api
      .contactListMembers(loc, listId)
      .then((r) => active && setMembers({ ids: new Set(r.contactIds), count: r.count }))
      .catch((e) => active && setMembers({ error: e instanceof Error && e.message ? e.message : 'This list could not be read.' }))
    return () => {
      active = false
    }
  }, [loc, listId, imports])

  const knownTags = useMemo(() => {
    const seen = new Set<string>()
    for (const c of contacts) for (const t of c.tags) seen.add(t)
    return Array.from(seen).sort((a, b) => a.localeCompare(b))
  }, [contacts])

  async function deleteList() {
    if (!loc || !listId) return
    setListError(null)
    try {
      await api.deleteContactList(loc, listId)
      setLists((prev) => prev.filter((l) => l.id !== listId))
      setListId('')
    } catch (e) {
      setListError(e instanceof Error && e.message ? e.message : 'The list was not deleted.')
    }
  }

  // Save a hand-entered contact, then open its record. A phone or email that matched someone already here comes back
  // as that contact, and their page says so.
  async function handleCreate(input: { name?: string; phone?: string; email?: string }) {
    if (!loc) return
    const { contact, created } = await api.createContact(loc, input)
    setAdding(false)
    navigate(`/contacts/${contact.id}`, { state: created ? undefined : { already: true } })
  }

  // Restore an archived contact: pull it from the Archived list and put it back
  // at the top of the live book so it's visible immediately.
  async function handleRestore(contact: Contact) {
    if (!loc) return
    const { contact: restored } = await api.restoreContact(loc, contact.id)
    setArchived((prev) => prev.filter((c) => c.id !== restored.id))
    setContacts((prev) => (prev.some((c) => c.id === restored.id) ? prev : [restored, ...prev]))
  }

  useEffect(() => {
    if (!loc) return
    let active = true
    setStatus('loading')
    api
      .contacts(loc)
      .then((r) => {
        if (!active) return
        setContacts(r.contacts)
        setStatus('ready')
      })
      .catch(() => active && setStatus('ready'))
    return () => {
      active = false
    }
  }, [loc, imports])

  // Load the Archived list lazily — only when the operator opens that tab, and
  // only if it hasn't loaded yet (status 'idle'). The active→archived view change
  // drives it; archiving happens on the contact's own page, and coming back
  // mounts this page fresh at 'idle', so the next open re-fetches. archivedStatus is read here but deliberately NOT a dep:
  // the effect sets it to 'loading' itself, so listing it would re-trigger the
  // effect, whose cleanup flips active=false and discards our own in-flight
  // fetch — wedging the tab on a spinner forever.
  useEffect(() => {
    if (!loc || view !== 'archived' || archivedStatus !== 'idle') return
    let active = true
    setArchivedStatus('loading')
    api
      .archivedContacts(loc)
      .then((r) => {
        if (!active) return
        setArchived(r.contacts)
        setArchivedStatus('ready')
      })
      .catch(() => active && setArchivedStatus('ready'))
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc, view])

  const filtered = useMemo(() => {
    // With a list picked, show only its members, and nobody while they load or if it can't be read.
    const inList = listId
      ? members && members !== 'loading' && 'ids' in members
        ? contacts.filter((c) => members.ids.has(c.id))
        : []
      : contacts
    const term = q.trim().toLowerCase()
    if (!term) return inList
    return inList.filter((c) =>
      [c.name ?? '', ...c.phones, ...c.emails].join(' ').toLowerCase().includes(term),
    )
  }, [contacts, q, listId, members])

  if (!loc) {
    return <EmptyShell message="Select a sub-account to view contacts." />
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-surface px-6 py-3.5">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Contacts</h1>
          <p className="text-xs text-slate-500">
            {listId && members && members !== 'loading' && 'count' in members
              ? `${members.count} in this list · ${contacts.length} total`
              : `${contacts.length} total`}
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
            <Upload className="h-4 w-4" />
            Import
          </Button>
          <Button size="sm" onClick={() => setAdding(true)}>
            <UserPlus className="h-4 w-4" />
            Add contact
          </Button>
        </div>
      </header>

      {importing && loc && (
        <ImportContactsDialog
          loc={loc}
          onClose={(saved) => {
            setImporting(false)
            if (saved) setImports((n) => n + 1)
          }}
        />
      )}
      {adding && <AddContactDialog onCancel={() => setAdding(false)} onCreate={handleCreate} />}
      {building && loc && (
        <ContactListDialog
          loc={loc}
          tags={knownTags}
          onCancel={() => setBuilding(false)}
          onSaved={(list) => {
            setBuilding(false)
            setLists((prev) => [...prev, list].sort((a, b) => a.name.localeCompare(b.name)))
            setListId(list.id)
          }}
        />
      )}

      <div className="flex min-h-0 flex-1">
        {/* Contact list. Opening a contact goes to its own page (ContactWorkspace). */}
        <div className="flex w-full flex-col border-r border-slate-200 bg-surface lg:w-80 lg:shrink-0">
          {/* Active / Archived toggle. Archived is the soft-delete bin — where a
              "Deleted" contact goes, and where it's restored from. */}
          <div className="flex gap-1 border-b border-slate-100 p-2">
            <TabButton active={view === 'active'} onClick={() => setView('active')}>
              Contacts
            </TabButton>
            <TabButton active={view === 'duplicates'} onClick={() => setView('duplicates')}>
              Duplicates
            </TabButton>
            <TabButton active={view === 'archived'} onClick={() => setView('archived')}>
              Archived
            </TabButton>
          </div>

          {view === 'active' && (
            <div className="border-b border-slate-100 p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search contacts"
                  className="pl-9"
                />
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <select
                  data-testid="list-picker"
                  aria-label="Saved list"
                  value={listId}
                  onChange={(e) => {
                    setListError(null)
                    setListId(e.target.value)
                  }}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                >
                  <option value="">All contacts</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                {listId && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label="Delete this list"
                    title="Delete this list"
                    onClick={() => void deleteList()}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => setBuilding(true)}>
                  <ListPlus className="h-4 w-4" />
                  New list
                </Button>
              </div>
              <div className="mt-2 flex items-center justify-between text-sm">
                {picked ? (
                  <>
                    <label className="flex items-center gap-2 text-slate-600">
                      <input
                        type="checkbox"
                        checked={filtered.length > 0 && filtered.every((c) => picked.has(c.id))}
                        disabled={filtered.length === 0}
                        onChange={() => setPicked(toggleShown(picked, filtered.map((c) => c.id)))}
                      />
                      Everyone shown ({filtered.length.toLocaleString('en-US')})
                    </label>
                    <button type="button" className="font-medium text-brand-700" onClick={() => setPicked(null)}>
                      Done
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="flex items-center gap-1.5 font-medium text-brand-700"
                    onClick={() => setPicked(new Set())}
                  >
                    <CheckSquare className="h-4 w-4" />
                    Select several
                  </button>
                )}
              </div>
              {listId && members && members !== 'loading' && 'error' in members && (
                <p className="mt-2 text-xs text-red-600">{members.error}</p>
              )}
              {listError && <p className="mt-2 text-xs text-red-600">{listError}</p>}
            </div>
          )}

          <div className="ol-scroll min-h-0 flex-1 overflow-y-auto">
            {view === 'active' ? (
              status === 'loading' ? (
                <PageSpinner />
              ) : filtered.length === 0 ? (
                <p className="p-4 text-sm text-slate-400">No contacts found.</p>
              ) : (
                filtered.map((c) => {
                  const name = c.name ?? formatPhone(c.phones[0]) ?? 'Unknown'
                  return (
                    <button
                      type="button"
                      key={c.id}
                      aria-pressed={picked ? picked.has(c.id) : undefined}
                      onClick={() => (picked ? setPicked(toggleShown(picked, [c.id])) : navigate(`/contacts/${c.id}`))}
                      className="flex w-full items-center gap-3 border-b border-slate-50 px-3 py-2.5 text-left transition-colors hover:bg-slate-50"
                    >
                      {picked && (
                        <input
                          type="checkbox"
                          tabIndex={-1}
                          aria-hidden
                          readOnly
                          checked={picked.has(c.id)}
                          className="pointer-events-none"
                        />
                      )}
                      <Avatar name={name} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900">{name}</p>
                        <p className="truncate text-xs text-slate-500">
                          {formatPhone(c.phones[0]) || c.emails[0] || '—'}
                        </p>
                      </div>
                    </button>
                  )
                })
              )
            ) : view === 'duplicates' ? (
              <Duplicates
                locationId={loc}
                onMerged={(kept, goneId) =>
                  setContacts((prev) => prev.filter((c) => c.id !== goneId).map((c) => (c.id === kept.id ? kept : c)))
                }
              />
            ) : archivedStatus === 'loading' ? (
              <PageSpinner />
            ) : archived.length === 0 ? (
              <p className="p-4 text-sm text-slate-400">
                No archived contacts. Deleting a contact moves it here, where you can restore it.
              </p>
            ) : (
              archived.map((c) => {
                const name = c.name ?? formatPhone(c.phones[0]) ?? 'Unknown'
                return (
                  <div
                    key={c.id}
                    className="flex items-center gap-3 border-b border-slate-50 px-3 py-2.5"
                  >
                    <Avatar name={name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-500">{name}</p>
                      <p className="truncate text-xs text-slate-400">
                        {formatPhone(c.phones[0]) || c.emails[0] || '—'}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleRestore(c)}
                    >
                      <RotateCcw className="h-4 w-4" />
                      Restore
                    </Button>
                  </div>
                )
              })
            )}
          </div>
          {view === 'active' && picked && (
            <BulkBar
              loc={loc}
              picked={picked}
              tags={knownTags}
              onDone={(left) => {
                setPicked(new Set(left))
                setImports((n) => n + 1)
                setArchivedStatus('idle')
              }}
            />
          )}
        </div>

        <div className="hidden min-w-0 flex-1 flex-col bg-canvas lg:flex">
          <EmptyShell message="Select a contact to open their page." />
        </div>
      </div>
    </div>
  )
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex-1 rounded-md px-2 py-1.5 text-sm font-medium transition-colors',
        active ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:bg-slate-50',
      )}
    >
      {children}
    </button>
  )
}

function EmptyShell({ message }: { message: string }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <p className="max-w-xs text-sm text-slate-400">{message}</p>
    </div>
  )
}
