import { createContext, useContext } from 'react'
import { Text as PlainText, type TextProps } from 'react-native'
import { withWeight } from '@/lib/text-weight'

const Inside = createContext(false)

/**
 * Text for every screen. With Android's Bold text on, words with no weight of their own are measured
 * thin and drawn bold, so the last word of a line drops off. Saying the weight keeps the two the same.
 */
export function Text({ className, ...rest }: TextProps) {
  const inside = useContext(Inside)
  return (
    <Inside.Provider value={true}>
      <PlainText className={withWeight(className, inside)} {...rest} />
    </Inside.Provider>
  )
}
