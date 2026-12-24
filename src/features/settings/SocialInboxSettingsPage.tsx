import { MessageCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { PageSpinner } from '../../components/ui/spinner'
import { ApiError, type SocialInboxStatus, api } from '../../lib/api'
import { relativeTime } from '../../lib/utils'
import { useTenant } from '../../state/location'
import { inboxWarning } from '../conversations/social-view'

/** What the Facebook sign-in came back with. */
const RESULTS: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Facebook is connected. Turn the inbox on below when you are ready.' },
  choose: { ok: true, text: 'Facebook sent back more than one Page. Pick the one to connect.' },
  cancelled: { ok: false, text: 'The Facebook sign-in was cancelled. Nothing changed.' },
  permissions: { ok: false, text: 'A permission was left out, so nothing was connected. Connect again and allow everything Facebook asks for.' },
  no_pages: { ok: false, text: 'Facebook did not share any Page. Connect again and pick the business Page.' },
  taken: { ok: false, text: 'That Page or Instagram account is already connected to another location. Nothing was connected.' },
  failed: { ok: false, text: 'The Facebook sign-in did not finish. Nothing was connected. Try again.' },
}

/** Connect a Facebook Page and its Instagram account, and switch the inbox on (workflows/social-inbox/CONTEXT.md). */
export function SocialInboxSettingsPage() {
  const { current } = useTenant()
  const loc = current?.id
  const [params, setParams] = useSearchParams()
  const result = RESULTS[params.get('result') ?? '']
  const [status, setStatus] = useState<SocialInboxStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!loc) return
    let live = true
    setStatus(null)
    setError(null)
    api
      .socialInbox(loc)
      .then((s) => live && setStatus(s))
      .catch(() => live && setError('Could not load this page. Refresh to try again.'))
    return () => {
      live = false
    }
  }, [loc])

  async function run(action: () => Promise<SocialInboxStatus | void>) {
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      if (next) {
        setStatus(next)
        setParams({}, { replace: true }) // the sign-in notice is out of date now
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  if (!loc || (!status && !error)) return <PageSpinner label="Loading Instagram and Messenger" />

  const connection = status?.connection
  const warning = inboxWarning(status)
  const connect = () =>
    run(async () => {
      const { url } = await api.connectSocialInbox(loc)
      window.location.assign(url)
    })

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-slate-200 bg-white px-5 py-3">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Instagram & Messenger</h1>
        <p className="text-xs text-slate-500">
          See Instagram and Messenger messages in Conversations. Replies are still sent from the Instagram or Messenger app.
        </p>
      </header>

      <div className="ol-scroll min-h-0 flex-1 overflow-y-auto bg-slate-50 px-5 py-5">
        <div className="mx-auto max-w-2xl space-y-4">
          {result ? (
            <p role="status" className={`rounded-lg px-3 py-2 text-sm ${result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>
              {result.text}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm font-medium text-rose-600">
              {error}
            </p>
          ) : null}
          {warning ? (
            <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {warning}
            </p>
          ) : null}

          {status ? (
            <>
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <MessageCircle className="h-[18px] w-[18px] text-slate-400" />
                    <h2 className="text-sm font-semibold text-slate-900">Facebook connection</h2>
                  </div>
                  <Badge variant={!connection ? 'slate' : connection.state === 'ok' ? 'green' : 'rose'}>
                    {!connection ? 'Not connected' : connection.state === 'ok' ? 'Connected' : 'Broken'}
                  </Badge>
                </div>

                {connection ? (
                  <dl className="mb-4 space-y-1 text-sm text-slate-700">
                    <div>Page: {connection.page_name ?? 'Unnamed Page'}</div>
                    <div>Instagram: {connection.ig_username ? `@${connection.ig_username}` : 'No Instagram account is linked to this Page'}</div>
                    <div className="text-xs text-slate-500">
                      Last message received: {connection.last_event_at ? relativeTime(connection.last_event_at) : 'none yet'}
                    </div>
                  </dl>
                ) : null}

                {status.choices.length ? (
                  <div className="mb-4 space-y-2">
                    <p className="text-sm font-medium text-slate-900">Which Page?</p>
                    {status.choices.map((p) => (
                      <div key={p.page_id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2">
                        <span className="min-w-0 truncate text-sm text-slate-700">
                          {p.page_name ?? 'Unnamed Page'}
                          {p.ig_username ? ` (@${p.ig_username})` : ' (no Instagram)'}
                        </span>
                        <Button size="sm" disabled={busy} onClick={() => void run(() => api.chooseSocialInboxPage(loc, p.page_id))}>
                          Use this Page
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}

                {status.configured ? null : (
                  <p className="mb-3 text-xs text-slate-500">
                    Facebook is not set up on this server yet, so there is nothing to connect to.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy || !status.configured} onClick={() => void connect()}>
                    {connection ? 'Connect Facebook again' : 'Connect Facebook'}
                  </Button>
                  {connection ? (
                    <>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.checkSocialInbox(loc))}>
                        Check now
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm('Disconnect Facebook? New messages stop coming in. Saved messages stay.')) {
                            void run(() => api.disconnectSocialInbox(loc))
                          }
                        }}
                      >
                        Disconnect
                      </Button>
                    </>
                  ) : null}
                </div>
              </section>

              <section className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Show these messages in Conversations</h2>
                  <p className="text-xs text-slate-500">
                    {status.on ? 'On. New messages are saved here.' : 'Off. Nothing is received or saved.'}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={status.on ? 'outline' : undefined}
                  disabled={busy || (!status.on && !connection)}
                  onClick={() => void run(() => api.setSocialInbox(loc, !status.on))}
                >
                  {status.on ? 'Turn off' : 'Turn on'}
                </Button>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
