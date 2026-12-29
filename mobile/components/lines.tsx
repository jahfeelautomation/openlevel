import { View } from 'react-native'
import { exact } from '@/lib/payments'
import type { LineDraft } from '@/lib/selling'
import { Text } from './text'
import { Button, Card, Field } from './ui'

/** What is being sold, line by line. Proposals and invoices share it. */
export function Lines({ list, onChange, whole = false }: { list: LineDraft[]; onChange: (list: LineDraft[]) => void; whole?: boolean }) {
  const set = (at: number, change: Partial<LineDraft>) => onChange(list.map((line, i) => (i === at ? { ...line, ...change } : line)))
  return (
    <>
      {list.map((line, at) => (
        <Card key={at}>
          <Field label={`Line ${at + 1}`} value={line.description} onChangeText={(description) => set(at, { description })} />
          <View className="flex-row gap-3">
            <View className="w-24"><Field label="How many" value={line.quantity} onChangeText={(quantity) => set(at, { quantity })} keyboardType={whole ? 'number-pad' : 'decimal-pad'} /></View>
            <View className="flex-1"><Field label="Price each ($)" value={line.price} onChangeText={(price) => set(at, { price })} keyboardType="decimal-pad" placeholder="0" /></View>
          </View>
          <Button title="Remove line" tone="quiet" onPress={() => onChange(list.filter((_, i) => i !== at))} />
        </Card>
      ))}
      <Button title="Add a line" tone="quiet" onPress={() => onChange([...list, { description: '', quantity: '1', price: '' }])} />
    </>
  )
}

/** The total, or a nudge while a line cannot be read. */
export function Total({ cents, wrong = 'Check the prices' }: { cents: number | null; wrong?: string }) {
  return (
    <View className="my-4 flex-row items-center justify-between border-t border-slate-200 pt-3">
      <Text className="text-sm font-bold text-ink">Total</Text>
      <Text className={cents === null ? 'text-sm text-rose-600' : 'text-lg font-bold text-ink'}>{cents === null ? wrong : exact(cents)}</Text>
    </View>
  )
}
