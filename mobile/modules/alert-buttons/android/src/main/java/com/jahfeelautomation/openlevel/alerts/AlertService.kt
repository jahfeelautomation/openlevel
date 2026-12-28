package com.jahfeelautomation.openlevel.alerts

import android.content.Intent
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.delegates.ExpoHandlingDelegate

/**
 * Keeps the buttons on an alert that arrives while the app is closed or behind another app.
 *
 * Google's library draws such an alert itself and knows nothing about our buttons (Reply, Mark read).
 * Handing over the same words as plain data makes expo-notifications draw it.
 * With the app in front this must stay out of the way: expo-notifications draws the alert, buttons
 * and all, but takes plain data for a silent push and shows nothing.
 */
class AlertService : ExpoFirebaseMessagingService() {
  override fun handleIntent(intent: Intent) {
    val extras = intent.extras
    if (extras != null && !ExpoHandlingDelegate(this).isAppInForeground() && DRAW_IT_YOURSELF.any { extras.getString(it) == "1" }) {
      for ((from, to) in WORDS) {
        val value = extras.getString(from)
        if (value != null && !intent.hasExtra(to)) intent.putExtra(to, value)
      }
      DRAW_IT_YOURSELF.forEach(intent::removeExtra)
    }
    super.handleIntent(intent)
  }

  private companion object {
    /** Google's mark for "draw this one yourself", in its new and old spelling. */
    val DRAW_IT_YOURSELF = listOf("gcm.n.e", "gcm.notification.e")

    /** Google's name for each part of an alert, and the name expo-notifications reads. */
    val WORDS = mapOf(
      "gcm.n.title" to "title",
      "gcm.n.body" to "message",
      "gcm.n.sound" to "sound",
      "gcm.n.tag" to "tag",
      "gcm.n.android_channel_id" to "channelId",
    )
  }
}
