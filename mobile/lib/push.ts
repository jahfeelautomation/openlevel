import { requireOptionalNativeModule } from 'expo'
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import * as TaskManager from 'expo-task-manager'
import { Platform } from 'react-native'
import { ALERT_BUTTONS, buttonRequest, opensApp, snoozeCopy } from './alert-buttons'
import { canGetAlerts } from './alert-check'
import { silentPush, type AlertData, type Cleared } from './alert-route'
import { api, loadOutbox, saveOutbox } from './api'
import { createOutbox } from './outbox'

const ALERT_TASK = 'openlevel-alerts'
const HOUR = 60 * 60
const onPhone = Platform.OS !== 'web'
/** Android only, from modules/alert-buttons. */
const androidAlerts = requireOptionalNativeModule<{ takeAwayAnswered: (id: string) => Promise<void> }>('AlertButtons')

let openConversation: string | null = null
/** No banner for a message in the conversation already on screen. */
export const setOpenConversation = (id: string | null) => {
  openConversation = id
}

Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => {
    const data = request.content.data as AlertData & Partial<Cleared>
    const show = !data?.gone && !(data?.screen === 'conversation' && data.id === openConversation)
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: true }
  },
})

/** Takes alerts off this phone that were read or cleared somewhere else. */
async function takeOff({ gone, unread }: Cleared) {
  if (gone === 'all') await Notifications.dismissAllNotificationsAsync()
  else {
    const shown = await Notifications.getPresentedNotificationsAsync()
    await Promise.all(
      shown
        .filter(({ request }) => gone.includes((request.content.data as AlertData)?.notificationId ?? ''))
        .map(({ request }) => Notifications.dismissNotificationAsync(request.identifier)),
    )
  }
  await Notifications.setBadgeCountAsync(unread)
}

const outbox = createOutbox({
  load: loadOutbox,
  save: saveOutbox,
  send: api.send,
  failed: async ({ request }, reason) => {
    const conversationId = request.path.match(/^\/api\/loc\/([^/]+)\/conversations\/([^/]+)\//)
    await Notifications.scheduleNotificationAsync({
      content: {
        title: request.path.endsWith('/messages') ? 'Your reply did not send' : 'That did not go through',
        body: `${reason} Tap to open it.`,
        data: conversationId
          ? {
              screen: 'conversation',
              locationId: decodeURIComponent(conversationId[1]),
              id: decodeURIComponent(conversationId[2]),
            }
          : { screen: 'notifications' },
      },
      trigger: Platform.OS === 'android' ? { channelId: 'message' } : null,
    })
  },
})

/** Runs a button that works without opening the app. */
async function press(response: Notifications.NotificationResponse) {
  const { actionIdentifier, notification, userText } = response
  if (opensApp(actionIdentifier)) return
  const { content, identifier } = notification.request
  const data = content.data as AlertData
  if (actionIdentifier === 'snooze') {
    await Notifications.scheduleNotificationAsync({
      identifier: `snooze-${data.notificationId ?? identifier}`,
      content: snoozeCopy(content) as Notifications.NotificationContentInput,
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: HOUR,
        channelId: data.kind ?? 'message',
      },
    })
  }
  const request = buttonRequest(actionIdentifier, data, userText)
  const sent = request && outbox.add(`${actionIdentifier}-${data.notificationId ?? identifier}`, request)
  // Android leaves the alert up after a button. An iPhone takes it away by itself.
  if (userText) await androidAlerts?.takeAwayAnswered(identifier).catch(() => {})
  await Notifications.dismissNotificationAsync(identifier).catch(() => {})
  await sent
}

if (onPhone) {
  // Must be defined as the app loads: the phone may start the app just to run this.
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(ALERT_TASK, async ({ data, error }) => {
    if (error) return Notifications.BackgroundNotificationTaskResult.Failed
    if (data && 'actionIdentifier' in data) await press(data)
    else {
      const cleared = silentPush(data)
      if (!cleared) return Notifications.BackgroundNotificationTaskResult.NoData
      await takeOff(cleared)
    }
    return Notifications.BackgroundNotificationTaskResult.NewData
  })

  Notifications.addNotificationResponseReceivedListener((response) => void press(response).catch(() => {}))
  // A button pressed while the app was closed is what started it.
  const first = Notifications.getLastNotificationResponse()
  if (first && !opensApp(first.actionIdentifier)) {
    Notifications.clearLastNotificationResponse()
    void press(first).catch(() => {})
  }
  Notifications.registerTaskAsync(ALERT_TASK).catch(() => {})
}

/** Finishes anything a button started that the phone cut off. */
export const finishButtons = () => outbox.flush().catch(() => {})

async function setUpButtons() {
  await Promise.all(
    Object.entries(ALERT_BUTTONS).map(([name, buttons]) =>
      Notifications.setNotificationCategoryAsync(
        name,
        buttons.map((button) => ({
          identifier: button.id,
          buttonTitle: button.title,
          ...(button.reply ? { textInput: { submitButtonTitle: 'Send', placeholder: 'Type a reply' } } : {}),
          options: { opensAppToForeground: Boolean(button.opens) },
        })),
      ),
    ),
  )
}

type Kind = { kind: string; label: string; group: string; sound: string }

/** One Android channel per kind of alert, so each can be silenced in the phone's own settings. */
async function setUpChannels() {
  const { kinds } = (await api.getAlertSettings()) as { kinds: Kind[] }
  for (const group of new Set(kinds.map((kind) => kind.group))) {
    await Notifications.setNotificationChannelGroupAsync(group, { name: group })
  }
  for (const { kind, label, group, sound } of kinds) {
    await Notifications.setNotificationChannelAsync(kind, {
      name: label,
      groupId: group,
      importance: Notifications.AndroidImportance.HIGH,
      sound,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#d5eca2',
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    })
  }
}

/** Asks to send alerts and gives this phone's address for them, or null when it has none. */
export async function registerForPushNotificationsAsync(): Promise<string | null> {
  if (!onPhone) return null
  await setUpButtons()
  if (Platform.OS === 'android') await setUpChannels()
  if (!canGetAlerts(Platform.OS, Device.isDevice)) return null
  let { granted, canAskAgain } = await Notifications.getPermissionsAsync()
  if (!granted && canAskAgain) ({ granted } = await Notifications.requestPermissionsAsync())
  if (!granted) return null
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data
}

/** Leaves nothing of this person's on the phone. */
export async function forgetAlerts() {
  if (!onPhone) return
  await Notifications.cancelAllScheduledNotificationsAsync()
  await Notifications.dismissAllNotificationsAsync()
  await Notifications.setBadgeCountAsync(0)
}
