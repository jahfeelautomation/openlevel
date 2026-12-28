import type { TodayCard } from './today'

export interface WidgetProps {
  business: string
  rows: { title: string; value: string; detail: string; late: boolean }[]
  /** Said in place of the numbers when there are none to show. */
  note: string
}

interface Shown {
  business: string
  cards: TodayCard[]
  /** App lock is on, so anyone holding the phone must not see names or money. */
  locked: boolean
  now?: Date
}

/** What the home screen shows and when. Null is signed out. Yesterday's numbers never pass for today's. */
export function widgetTimeline(shown: Shown | null): { date: Date; props: WidgetProps }[] {
  if (!shown) return [{ date: new Date(), props: { business: 'OpenLevel', rows: [], note: 'Sign in to see today' } }]
  const { business, cards, locked, now = new Date() } = shown

  const rows = cards
    .filter((card) => !locked || card.id !== 'deals')
    .map(({ title, value, detail, late }) => ({ title, value, detail: locked ? '' : detail, late }))

  return [
    { date: now, props: { business, rows, note: '' } },
    {
      date: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1),
      props: { business, rows: [], note: 'Open the app to see today' },
    },
  ]
}
