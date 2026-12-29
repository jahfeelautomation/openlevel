import { useRouter } from 'expo-router'
import { api } from '@/lib/api'
import { dayLabel } from '@/lib/format'
import { exact, methodName } from '@/lib/payments'
import { icons } from '../icons'
import { Text } from '../text'
import { Empty, Heading, Row, Screen, useLoad } from '../ui'
import { names, type TabProps, Totals } from './parts'

interface Data {
  transactions: { invoice_id: string; invoice_number: string; contact_id: string | null; amount_cents: number; method: string; paid_at: string }[]
  summary: { count: number; grossCents: number; thisMonthCents: number; byMethod: { method: string; count: number; cents: number }[] }
  people: Record<string, string>
}

/** Money that came in. Nothing here can be changed. */
export function Transactions({ loc, tabs }: TabProps) {
  const router = useRouter()
  const on = useLoad<Data>(async () => {
    const [data, people] = await Promise.all([api.get(loc, 'transactions'), names(loc)])
    return { ...data, people }
  }, [loc])
  const data = on.data
  return (
    <Screen top title="Payments" on={on}>
      {tabs}
      {data && <Totals list={[['Collected', exact(data.summary.grossCents)], ['This month', exact(data.summary.thisMonthCents)], ...data.summary.byMethod.map((m): [string, string] => [methodName(m.method), exact(m.cents)])]} />}
      {data?.transactions.length === 0 && <Empty icon={icons.money} text="No payments recorded yet." />}
      {!!data?.transactions.length && <Heading>{`${data.summary.count} ${data.summary.count === 1 ? 'payment' : 'payments'}`}</Heading>}
      {data?.transactions.map((t) => (
        <Row
          key={t.invoice_id}
          title={(t.contact_id && data.people[t.contact_id]) || 'No contact'}
          detail={`${t.invoice_number}, ${methodName(t.method)}, ${dayLabel(t.paid_at)}`}
          right={<Text className="text-sm font-bold text-emerald-700">{exact(t.amount_cents)}</Text>}
          onPress={() => router.push(`/payments/${t.invoice_id}`)}
        />
      ))}
    </Screen>
  )
}
