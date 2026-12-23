import * as Crypto from 'expo-crypto'
import * as WebBrowser from 'expo-web-browser'
import { BASE_URL, saveTokens } from './api'

const REDIRECT = 'openlevel://auth'

const base64Url = (value: string) => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const randomHex = () =>
  Array.from(Crypto.getRandomBytes(32), (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * Opens Google in the phone's browser. The link back holds only a one-time code, which
 * works together with the verifier kept here. Returns null when the person closes the page.
 */
export async function signInWithGoogle(): Promise<{ token: string; operator: any } | null> {
  const verifier = randomHex()
  const state = randomHex()
  const challenge = base64Url(
    await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
      encoding: Crypto.CryptoEncoding.BASE64,
    }),
  )
  const result = await WebBrowser.openAuthSessionAsync(
    `${BASE_URL}/api/auth/mobile/google?code_challenge=${challenge}&state=${state}`,
    REDIRECT,
  )
  if (result.type !== 'success') return null

  const params = new URLSearchParams(result.url.split('?')[1]?.split('#')[0] ?? '')
  if (params.get('state') !== state) throw new Error('Sign-in did not finish. Try again.')
  const error = params.get('error')
  if (error === 'cancelled') return null
  if (error) throw new Error('This Google account does not have OpenLevel access.')

  const response = await fetch(`${BASE_URL}/api/auth/mobile/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: params.get('code'), code_verifier: verifier }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Sign-in did not finish. Try again.')
  await saveTokens(data)
  return data
}
