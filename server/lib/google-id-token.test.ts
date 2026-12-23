import { createSign, generateKeyPairSync } from 'node:crypto'
import { createGoogleIdTokenVerifier } from './google-id-token'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' }
const NOW = 1_800_000_000_000
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

function token(claims: Record<string, unknown>, kid = 'k1') {
  const head = b64({ alg: 'RS256', kid, typ: 'JWT' })
  const body = b64({ iss: 'https://accounts.google.com', aud: 'cid', exp: NOW / 1000 + 600, email: 'Nico@Gmail.com', email_verified: true, ...claims })
  const s = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey).toString('base64url')
  return `${head}.${body}.${s}`
}
const verify = createGoogleIdTokenVerifier({ clientId: 'cid', fetchKeys: async () => [jwk], now: () => NOW })

test('a valid Google token returns the lowercased verified email', async () => {
  expect(await verify(token({}))).toBe('nico@gmail.com')
})
test('wrong audience is rejected', async () => {
  expect(await verify(token({ aud: 'someone-else' }))).toBeNull()
})
test('wrong issuer is rejected', async () => {
  expect(await verify(token({ iss: 'evil.example' }))).toBeNull()
})
test('expired token is rejected', async () => {
  expect(await verify(token({ exp: NOW / 1000 - 3600 }))).toBeNull()
})
test('unverified email is rejected', async () => {
  expect(await verify(token({ email_verified: false }))).toBeNull()
})
test('tampered body is rejected', async () => {
  const [h, , s] = token({}).split('.')
  expect(await verify(`${h}.${b64({ iss: 'accounts.google.com', aud: 'cid', exp: NOW / 1000 + 600, email: 'boss@x.com', email_verified: true })}.${s}`)).toBeNull()
})
test('unknown key id and junk are rejected', async () => {
  expect(await verify(token({}, 'nope'))).toBeNull()
  expect(await verify('junk')).toBeNull()
})

test('a nonce, when asked for, must match', async () => {
  const t = token({ nonce: 'n1' })
  expect(await verify(t, { nonce: 'n1' })).toBe('nico@gmail.com')
  expect(await verify(t, { nonce: 'n2' })).toBeNull()
  expect(await verify(token({}), { nonce: 'n1' })).toBeNull()
})
