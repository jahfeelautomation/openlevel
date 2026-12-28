import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type PopUp, PopUps } from './ask'

const root = join(__dirname, '..')

describe('pop-up buttons and the app lock', () => {
  function phone() {
    const shown: PopUp[] = []
    return { shown, popUps: new PopUps((popUp) => shown.push(popUp)) }
  }

  it('runs a button while the app is open', () => {
    const { shown, popUps } = phone()
    const pressed: string[] = []
    popUps.open({ title: 'Delete it?', buttons: [{ text: 'Delete', onPress: () => pressed.push('delete') }] })
    shown[0]?.buttons?.[0]?.onPress?.()
    expect(pressed).toEqual(['delete'])
  })

  it('does nothing when the app locked after the pop-up opened', () => {
    const { shown, popUps } = phone()
    const pressed: string[] = []
    popUps.open({ title: 'Delete it?', buttons: [{ text: 'Delete', onPress: () => pressed.push('delete') }] })
    popUps.setLocked(true)
    shown[0]?.buttons?.[0]?.onPress?.()
    expect(pressed).toEqual([])
  })

  it('leaves a button that only closes the pop-up, and one with no buttons, as they were', () => {
    const { shown, popUps } = phone()
    popUps.open({ title: 'Sure?', buttons: [{ text: 'Close', style: 'cancel' }] })
    popUps.open({ title: 'Could not save', message: 'Try again.' })
    expect(shown).toEqual([
      { title: 'Sure?', buttons: [{ text: 'Close', style: 'cancel' }] },
      { title: 'Could not save', message: 'Try again.' },
    ])
  })

  it('keeps a new pop-up back until the app is unlocked', () => {
    const { shown, popUps } = phone()
    popUps.setLocked(true)
    popUps.open({ title: 'Could not save' })
    expect(shown).toEqual([])
    popUps.setLocked(false)
    expect(shown).toEqual([{ title: 'Could not save' }])
    popUps.setLocked(false)
    expect(shown).toHaveLength(1)
  })

  it('drops what it kept back when the person signs out', () => {
    const { shown, popUps } = phone()
    popUps.setLocked(true)
    popUps.open({ title: 'Could not save' })
    popUps.forget()
    popUps.setLocked(false)
    expect(shown).toEqual([])
  })

  it('is used by every pop-up in the app', () => {
    const screens = ['app', 'components'].flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.tsx') || file.endsWith('.ts'))
        .map((file) => join(folder, file)),
    )
    const direct = screens.filter((file) => /\bAlert\.alert\(/.test(readFileSync(join(root, file), 'utf8')))
    expect(direct).toEqual([join('components', 'ask.ts')])
  })
})
