import { useRef, useState } from 'react'
import { View, Image, TextInput, TouchableOpacity, ActivityIndicator, KeyboardAvoidingView, ScrollView } from 'react-native'
import { Text } from '@/components/text'
import { popUp } from '@/components/ask'
import { Redirect, useRouter } from 'expo-router'
import { useSession } from './ctx'
import { SafeAreaView } from 'react-native-safe-area-context'

// The same sign-in as the website (src/features/auth/LoginPage.tsx).
const input = 'bg-white border border-zinc-200 rounded-lg px-3 py-3 text-zinc-900 text-base'

export default function LoginScreen() {
  const { signIn, signInGoogle, session, isLoading } = useSession()
  const router = useRouter()
  
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const passwordBox = useRef<TextInput>(null)

  if (isLoading) {
    return (
      <View className="flex-1 items-center justify-center bg-zinc-950">
        <ActivityIndicator size="large" color="#d5eca2" />
      </View>
    )
  }

  if (session) {
    return <Redirect href="/(tabs)" />
  }

  const handleLogin = async () => {
    if (isSubmitting) return
    if (!email || !password) {
      popUp('Error', 'Please enter both email and password.')
      return
    }
    
    setIsSubmitting(true)
    try {
      await signIn(email, password)
      router.replace('/(tabs)')
    } catch (e: any) {
      popUp('Login Failed', e.message || 'Invalid credentials')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleGoogle = async () => {
    setIsSubmitting(true)
    try {
      if (await signInGoogle()) router.replace('/(tabs)')
    } catch (e: any) {
      popUp('Could not sign in', e.message || 'Try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <SafeAreaView
      className="flex-1 bg-zinc-900"
      style={{ experimental_backgroundImage: 'linear-gradient(to bottom right, #1a2f26, #1a2f26, #0b1b14)' }}
    >
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView contentContainerClassName="grow justify-center px-4 py-6" keyboardShouldPersistTaps="handled">
          <View className="w-full max-w-sm self-center">
            <View className="items-center mb-8">
              <View className="mb-3 h-12 w-12 items-center justify-center rounded-xl bg-[#18352a]">
                <Text className="text-lg font-bold text-white">OL</Text>
              </View>
              <Text className="text-2xl font-semibold text-white">OpenLevel</Text>
              <Text className="mt-1 text-sm text-zinc-400">Sign in to your operator workspace</Text>
            </View>

            <View className="rounded-2xl bg-white p-6">
              <TouchableOpacity
                className="h-12 flex-row items-center justify-center rounded-lg border border-zinc-200 bg-white"
                onPress={handleGoogle}
                disabled={isSubmitting}
                accessibilityRole="button"
              >
                <Image source={require('../assets/images/google-g.png')} style={{ width: 20, height: 20, marginRight: 10 }} />
                <Text className="text-base font-medium text-zinc-900">Sign in with Google</Text>
              </TouchableOpacity>

              <View className="my-5 flex-row items-center">
                <View className="h-px flex-1 bg-zinc-200" />
                <Text className="mx-3 text-xs text-zinc-600">or use email</Text>
                <View className="h-px flex-1 bg-zinc-200" />
              </View>

              <Text className="mb-1.5 text-sm font-medium text-zinc-700">Email</Text>
              <TextInput
                className={input}
                accessibilityLabel="Email"
                placeholder="you@company.com"
                placeholderTextColor="#66766d"
                autoCapitalize="none"
                keyboardType="email-address"
                autoComplete="email"
                textContentType="username"
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => passwordBox.current?.focus()}
                value={email}
                onChangeText={setEmail}
              />

              <Text className="mb-1.5 mt-4 text-sm font-medium text-zinc-700">Password</Text>
              <TextInput
                className={input}
                accessibilityLabel="Password"
                placeholder="••••••••"
                placeholderTextColor="#66766d"
                ref={passwordBox}
                secureTextEntry
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={handleLogin}
                value={password}
                onChangeText={setPassword}
              />

              <TouchableOpacity
                className="mt-6 h-12 flex-row items-center justify-center rounded-lg bg-[#18352a]"
                onPress={handleLogin}
                disabled={isSubmitting}
                accessibilityRole="button"
              >
                {isSubmitting ? <ActivityIndicator color="white" className="mr-2" /> : null}
                <Text className="text-base font-medium text-white">{isSubmitting ? 'Signing in...' : 'Sign in'}</Text>
              </TouchableOpacity>
            </View>

            <Text className="mt-6 text-center text-xs text-zinc-500">OpenLevel · operator workspace</Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
