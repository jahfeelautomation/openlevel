import { useState } from 'react'
import { useSession } from '@/app/ctx'
import { api } from '@/lib/api'
import { askForMicrophone, ringing } from '@/lib/this-phone'
import { SwitchRow } from './business-settings'
import { Card, Heading, Problem, useLoad } from './ui'
import { useAct } from './use-act'

/** Which businesses ring this person's app when a customer calls. Each person chooses for themselves. */
export function RingHere() {
  const { locations } = useSession()
  const { act, busy, problem } = useAct()
  const [waiting, setWaiting] = useState<string | null>(null)
  const on = useLoad<Record<string, boolean>>(async () => {
    const answers = await Promise.all(locations.map(async ({ id }) => [id, (await api.get(id, 'dialer/ringing')).on] as const))
    return Object.fromEntries(answers)
  }, [locations])

  const turn = (id: string, next: boolean) =>
    act(async () => {
      setWaiting(null)
      if (next && !(await askForMicrophone())) throw new Error('Allow the microphone for OpenLevel in your phone settings, then try again.')
      const ready = await ringing.turn(id, next)
      on.setData({ ...on.data, [id]: next })
      if (next && !ready) setWaiting('Saved. This phone cannot ring yet because the phone line is not finished. An owner can finish it under Settings, Phone & texting.')
    })

  if (!locations.length) return null
  return (
    <>
      <Heading>Customer calls</Heading>
      <Problem text={problem ?? on.error} />
      <Problem text={waiting} />
      {on.data && (
        <Card>
          {locations.map(({ id, name }) => (
            <SwitchRow
              key={id}
              title={locations.length > 1 ? `Ring this app for ${name}` : 'Ring this app'}
              detail="When a customer calls the business number"
              value={!!on.data?.[id]} disabled={busy} onChange={(next) => void turn(id, next)}
            />
          ))}
        </Card>
      )}
    </>
  )
}
