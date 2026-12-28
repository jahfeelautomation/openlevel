import { HStack, Spacer, Text, VStack } from '@expo/ui/swift-ui'
import {
  containerBackground, font, foregroundStyle, lineLimit, minimumScaleFactor, widgetURL,
} from '@expo/ui/swift-ui/modifiers'
import { createWidget, type WidgetEnvironment } from 'expo-widgets'
import { type WidgetProps, widgetTimeline } from './widget'

// The phone draws this outside the app, so everything it uses has to be inside the function.
function Today(props: Partial<WidgetProps>, environment: WidgetEnvironment) {
  'widget'
  const rows = props.rows ?? []
  const lockScreen = environment.widgetFamily === 'accessoryRectangular'
  const wide = environment.widgetFamily === 'systemMedium'
  const shown = lockScreen ? rows.slice(0, 3) : rows
  const white = foregroundStyle('#ffffff')
  const grey = foregroundStyle('#94a399')

  return (
    <VStack
      alignment="leading"
      spacing={lockScreen ? 1 : 6}
      modifiers={[containerBackground(lockScreen ? '#00000000' : '#1a2f26', 'widget'), widgetURL('openlevel://')]}
    >
      {!lockScreen && (
        <Text modifiers={[font({ size: 13, weight: 'semibold' }), foregroundStyle('#d5eca2'), lineLimit(1)]}>
          {props.business || 'OpenLevel'}
        </Text>
      )}
      {shown.length === 0 && (
        <Text modifiers={[font({ size: 14 }), white, lineLimit(3)]}>{props.note || 'Open the app to see today'}</Text>
      )}
      {shown.map((row) => (
        <HStack key={row.title} spacing={6}>
          <Text modifiers={[font({ size: 13 }), grey, lineLimit(1), minimumScaleFactor(0.7)]}>{row.title}</Text>
          {wide && row.detail !== '' && (
            <Text modifiers={[font({ size: 12 }), row.late ? foregroundStyle('#fca5a5') : grey, lineLimit(1)]}>
              {row.detail}
            </Text>
          )}
          <Spacer />
          <Text modifiers={[font({ size: 15, weight: 'bold' }), row.late ? foregroundStyle('#fca5a5') : white, lineLimit(1)]}>
            {row.value}
          </Text>
        </HStack>
      ))}
    </VStack>
  )
}

const today = createWidget('Today', Today)

export function showOnHomeScreen(shown: Parameters<typeof widgetTimeline>[0]) {
  try {
    today.updateTimeline(widgetTimeline(shown))
  } catch {
    // The numbers are in the app too. A widget that would not update must not stop it.
  }
}
