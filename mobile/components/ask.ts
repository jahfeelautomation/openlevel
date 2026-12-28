import { Alert } from 'react-native'
import { type PopUpButton, PopUps } from '@/lib/ask'

/** The one place that opens the phone's own pop-ups; the app lock tells it when to hold back. */
export const popUps = new PopUps(({ title, message, buttons }) => Alert.alert(title, message, buttons))

export function popUp(title: string, message?: string, buttons?: PopUpButton[]) {
  popUps.open({ title, message, buttons })
}
