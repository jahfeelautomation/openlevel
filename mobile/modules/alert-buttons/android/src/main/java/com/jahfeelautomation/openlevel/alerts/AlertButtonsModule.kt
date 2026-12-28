package com.jahfeelautomation.openlevel.alerts

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Long enough for the alerts drawer to show the refreshed alert. */
private const val REFRESH_MS = 1_000L

class AlertButtonsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AlertButtons")

    /**
     * Takes away an alert that was just answered. Android keeps such an alert in the drawer, even after
     * the app removes it, until the app has refreshed it once.
     */
    AsyncFunction("takeAwayAnswered") { tag: String ->
      val context = appContext.reactContext ?: return@AsyncFunction
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val answered = manager.activeNotifications.filter { it.tag == tag }
      for (alert in answered) {
        val same = Notification.Builder.recoverBuilder(context, alert.notification).setOnlyAlertOnce(true).build()
        manager.notify(alert.tag, alert.id, same)
      }
      if (answered.isNotEmpty()) Thread.sleep(REFRESH_MS)
      for (alert in answered) manager.cancel(alert.tag, alert.id)
    }
  }
}
