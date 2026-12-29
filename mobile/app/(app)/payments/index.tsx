import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { Coupons } from '@/components/payments/coupons'
import { Invoices } from '@/components/payments/invoices'
import { Products } from '@/components/payments/products'
import { Subscriptions } from '@/components/payments/subscriptions'
import { Transactions } from '@/components/payments/transactions'
import { Choices } from '@/components/ui'

const TABS = [
  { id: 'Invoices', label: 'Invoices', Tab: Invoices },
  { id: 'Products', label: 'Products', Tab: Products },
  { id: 'Subscriptions', label: 'Subscriptions', Tab: Subscriptions },
  { id: 'Coupons', label: 'Coupons', Tab: Coupons },
  { id: 'Transactions', label: 'Transactions', Tab: Transactions },
]

/** Bill people and keep track of what came in (src/features/payments). OpenLevel never charges a card itself. */
export default function PaymentsScreen() {
  const loc = useSession().location?.id ?? ''
  const [tab, setTab] = useState('Invoices')
  const { Tab } = TABS.find((t) => t.id === tab)!
  return <Tab loc={loc} tabs={<Choices options={TABS} value={tab} onChange={setTab} />} />
}
