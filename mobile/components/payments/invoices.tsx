import { useRouter } from 'expo-router'
import { View } from 'react-native'
import { api } from '@/lib/api'
import { bandTotals, dueText, exact, type Invoice, invoiceStatus, type Review, reviewText } from '@/lib/payments'
import { addUp } from '@/lib/selling'
import { icons } from '../icons'
import { Text } from '../text'
import { Button, Card, Empty, Problem, Row, Screen, useLoad } from '../ui'
import { useAct } from '../use-act'
import { names, Status, sure, type TabProps, Totals } from './parts'

/** Every invoice, what is owed, and payments that need a look. */
export function Invoices({ loc, tabs }: TabProps) {
  const router = useRouter()
  const on = useLoad(async () => {
    const [{ invoices, paymentReviews }, people] = await Promise.all([api.get(loc, 'invoices'), names(loc)])
    return { invoices: invoices as Invoice[], reviews: paymentReviews as Review[], people }
  }, [loc])
  const { busy, problem, act } = useAct()
  const sums = bandTotals(on.data?.invoices ?? [])
  const create = () =>
    act(async () => {
      const { invoice } = await sure('the invoice was created', api.change(loc, 'POST', 'invoices', {}))
      router.push(`/payments/${invoice.id}`)
    })
  return (
    <Screen top title="Payments" on={on}>
      {tabs}
      <Totals list={[['Waiting to be paid', exact(sums.owed)], ['Paid', exact(sums.paid)], ['Sent', sums.sent], ['Drafts', sums.drafts]]} />
      {on.data?.reviews.map((review) => (
        <Card key={review.id} className="bg-amber-50">
          <Text className="mb-3 text-sm text-ink">{reviewText(review)}</Text>
          <Button title="Open the invoice" tone="quiet" onPress={() => router.push(`/payments/${review.invoice_id}`)} />
        </Card>
      ))}
      <Button title="New invoice" className="mb-4" busy={busy} onPress={() => void create()} />
      <Problem text={problem} />
      {on.data?.invoices.length === 0 && <Empty icon={icons.money} text="No invoices yet. Create one to bill a customer." />}
      {on.data?.invoices.map((invoice) => {
        const due = invoice.status === 'sent' ? dueText(invoice.due_at) : null
        return (
          <Row
            key={invoice.id}
            title={(invoice.contact_id && on.data?.people[invoice.contact_id]) || 'No contact'}
            detail={[invoice.number, due?.text].filter(Boolean).join(', ')}
            right={
              <View className="items-end">
                <Text className="text-sm font-bold text-ink">{exact(addUp(invoice.items))}</Text>
                <Status text={due?.late ? 'Overdue' : invoiceStatus(invoice.status)} />
              </View>
            }
            onPress={() => router.push(`/payments/${invoice.id}`)}
          />
        )
      })}
    </Screen>
  )
}
