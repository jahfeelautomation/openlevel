import * as Clipboard from 'expo-clipboard'
import { useState } from 'react'
import { Linking, Share, View } from 'react-native'
import { Text } from './text'
import { Button } from './ui'

/** A public link with the ways to hand it on. */
export function ShareLink({ url, canOpen = true }: { url: string; canOpen?: boolean }) {
  const [copied, setCopied] = useState<string | null>(null)
  return (
    <View className="mb-4 gap-2">
      <Text selectable className="text-xs text-slate-600">{url}</Text>
      <Button title="Share the link" onPress={() => void Share.share({ message: url })} />
      <View className="flex-row gap-2">
        <Button className="flex-1" title={copied === url ? 'Copied' : 'Copy'} tone="quiet" onPress={() => void Clipboard.setStringAsync(url).then((ok) => ok && setCopied(url))} />
        {canOpen && <Button className="flex-1" title="Open it" tone="quiet" onPress={() => void Linking.openURL(url)} />}
      </View>
    </View>
  )
}
