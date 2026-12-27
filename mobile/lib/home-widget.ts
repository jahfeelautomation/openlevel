import type { widgetTimeline } from './widget'

/** Only iPhones have the home screen widget (home-widget.ios.tsx). Everywhere else this does nothing. */
export function showOnHomeScreen(_shown: Parameters<typeof widgetTimeline>[0]) {}
