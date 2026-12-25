package ai.xopc.mobile.gateway

import ai.xopc.mobile.MainActivity
import ai.xopc.mobile.R
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

internal class LocalReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val title = intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: return
    val body = intent.getStringExtra(EXTRA_BODY).orEmpty()
    val reminderId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: title
    ensureReminderChannel(context)
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
    val launch = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val pending = PendingIntent.getActivity(
      context,
      reminderId.hashCode(),
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val notification = NotificationCompat.Builder(context, REMINDER_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_launcher_foreground)
      .setContentTitle(title)
      .apply { if (body.isNotBlank()) setContentText(body) }
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setContentIntent(pending)
      .build()
    try {
      NotificationManagerCompat.from(context).notify(reminderId.hashCode(), notification)
    } catch (_: SecurityException) {
      // Notification permission revoked after scheduling.
    }
  }

  companion object {
    const val REMINDER_CHANNEL_ID = "xopc_local_reminders"
    const val EXTRA_TITLE = "xopc.reminder.title"
    const val EXTRA_BODY = "xopc.reminder.body"
    const val EXTRA_REMINDER_ID = "xopc.reminder.id"

    fun ensureReminderChannel(context: Context) {
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      manager.createNotificationChannel(
        NotificationChannel(
          REMINDER_CHANNEL_ID,
          "Local reminders",
          NotificationManager.IMPORTANCE_DEFAULT,
        ),
      )
    }
  }
}
