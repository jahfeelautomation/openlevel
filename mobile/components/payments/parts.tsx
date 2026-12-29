import type { ReactNode } from 'react'
import { View } from 'react-native'
import { api } from '@/lib/api'
import { failed } from '@/lib/payments'
import { personName } from '@/lib/people'
import type { Contact } from '../contact-form'
import { Text } from '../text'

/** What every Payments tab is given: the business, and the row of tabs to show first. */
export interface TabProps { loc: string; tabs: ReactNode }

export function Totals({ list }: { list: [label: string, value: string | number][] }) {
  return (
    <View className="mb-4 flex-row flex-wrap rounded-2xl border border-slate-200 bg-surface py-2">
      {list.map(([label, value]) => (
        <View key={label} className="w-1/2 px-4 py-2">
          <Text className="text-xs text-slate-500">{label}</Text>
          <Text className="text-lg font-bold text-ink">{value}</Text>
        </View>
      ))}
    </View>
  )
}

const TONE: Record<string, string> = {
  Paid: 'text-emerald-700', Active: 'text-emerald-700', Overdue: 'text-rose-600', Expired: 'text-rose-600',
  Sent: 'text-brand-600', Paused: 'text-amber-700', 'Limit reached': 'text-amber-700',
}
export const Status = ({ text }: { text: string }) => <Text className={`text-xs font-bold ${TONE[text] ?? 'text-slate-500'}`}>{text}</Text>

/** Names by contact id. A failed lookup leaves names out and never hides the money. */
export async function names(loc: string): Promise<Record<string, string>> {
  const { contacts } = await api.getContacts(loc).catch(() => ({ contacts: [] }))
  return Object.fromEntries(contacts.map((c: Contact) => [c.id, personName(c)]))
}

/** Runs a change and, when it fails, says what is known about the money. */
export async function sure<T>(what: string, work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (e) {
    throw new Error(failed(what, e))
  }
}
