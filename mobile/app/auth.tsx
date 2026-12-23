import { Redirect } from 'expo-router'

// Android can also open the openlevel://auth link as a screen. lib/google.ts finishes the sign-in.
export default function AuthReturn() {
  return <Redirect href="/login" />
}
