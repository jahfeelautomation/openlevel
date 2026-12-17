import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { ApiError, api } from '../../lib/api'
import { useAuth } from '../../state/auth'

type GsiWindow = Window & {
  google?: {
    accounts: {
      id: {
        initialize: (o: { client_id: string; callback: (r: { credential: string }) => void }) => void
        renderButton: (el: HTMLElement, o: Record<string, unknown>) => void
      }
    }
  }
}

/** Loads Google's sign-in script once and renders the official button into `el`.
 *  Hidden entirely when the server has no Google client id configured. */
function useGoogleButton(onCredential: (credential: string) => void) {
  const ref = useRef<HTMLDivElement>(null)
  const [enabled, setEnabled] = useState(false)
  const cb = useRef(onCredential)
  cb.current = onCredential

  useEffect(() => {
    let active = true
    api
      .googleConfig()
      .then(({ clientId }) => {
        if (!active || !clientId) return
        setEnabled(true)
        const render = () => {
          const g = (window as GsiWindow).google
          if (!active || !g || !ref.current) return
          g.accounts.id.initialize({ client_id: clientId, callback: (r) => cb.current(r.credential) })
          g.accounts.id.renderButton(ref.current, { theme: 'outline', size: 'large', text: 'signin_with', width: 336 })
        }
        const existing = document.getElementById('gsi-client') as HTMLScriptElement | null
        if ((window as GsiWindow).google) render()
        else if (existing) existing.addEventListener('load', render)
        else {
          const s = document.createElement('script')
          s.id = 'gsi-client'
          s.src = 'https://accounts.google.com/gsi/client'
          s.async = true
          s.onload = render
          document.head.appendChild(s)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  return { ref, enabled }
}

export function LoginPage() {
  const { login, loginWithGoogle } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const google = useGoogleButton(async (credential) => {
    setError(null)
    setBusy(true)
    try {
      await loginWithGoogle(credential)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  })

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await login(email.trim(), password)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-900 to-brand-900 px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-600 text-lg font-bold text-white shadow-lg">
            OL
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-white">OpenLevel</h1>
          <p className="mt-1 text-sm text-slate-400">Sign in to your operator workspace</p>
        </div>

        <form
          onSubmit={onSubmit}
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
        >
          {google.enabled ? (
            <>
              <div ref={google.ref} className="flex min-h-[44px] justify-center" />
              <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
                <span className="h-px flex-1 bg-slate-200" />
                or use email
                <span className="h-px flex-1 bg-slate-200" />
              </div>
            </>
          ) : null}

          <div className="mb-4">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="username"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="mb-1">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {error ? (
            <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>
          ) : null}

          <Button type="submit" size="lg" className="mt-5 w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>

        <p className="mt-6 text-center text-xs text-slate-500">
          OpenLevel · operator workspace
        </p>
      </div>
    </div>
  )
}
