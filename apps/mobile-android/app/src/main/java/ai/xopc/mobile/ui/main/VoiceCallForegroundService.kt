package ai.xopc.mobile.ui.main

import ai.xopc.mobile.MainActivity
import ai.xopc.mobile.R
import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicLong

internal object VoiceCallForegroundController {
  private val tokenGenerator = AtomicLong(0L)
  @Volatile private var desiredToken: Long = 0L
  @Volatile private var activeToken: Long = 0L

  val running: Boolean
    get() = synchronized(this) { activeToken != 0L && activeToken == desiredToken }

  fun start(context: Context, isForeground: Boolean = true): Boolean {
    if (running) return true
    if (!isForeground) return false
    val app = context.applicationContext
    if (ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) !=
      PackageManager.PERMISSION_GRANTED) {
      return false
    }
    val token = synchronized(this) {
      if (activeToken != 0L && activeToken == desiredToken) return true
      val next = tokenGenerator.incrementAndGet()
      desiredToken = next
      next
    }
    val intent = Intent(app, VoiceCallForegroundService::class.java)
      .putExtra(VoiceCallForegroundService.EXTRA_START_TOKEN, token)
    val started = runCatching {
      ContextCompat.startForegroundService(app, intent)
      true
    }.getOrDefault(false)
    if (!started) {
      synchronized(this) {
        if (desiredToken == token) desiredToken = 0L
      }
    }
    return started
  }

  fun stop(context: Context) {
    val hadSession = synchronized(this) {
      val active = desiredToken != 0L || activeToken != 0L
      desiredToken = 0L
      activeToken = 0L
      active
    }
    if (!hadSession) return
    val app = context.applicationContext
    runCatching { app.stopService(Intent(app, VoiceCallForegroundService::class.java)) }
  }

  /**
   * Updates the ongoing foreground notification (when active) to reflect hold/mute state
   * directly through [NotificationManager.notify] (never via `startService`, which throws
   * `BackgroundServiceStartNotAllowedException` in background on Android 12+).
   */
  fun updateCallState(context: Context, held: Boolean, muted: Boolean) {
    if (!running) return
    val app = context.applicationContext
    val manager = app.getSystemService(NotificationManager::class.java) ?: return
    VoiceCallForegroundService.ensureChannel(app, manager)
    val notification = VoiceCallForegroundService.buildNotification(app, held = held, muted = muted)
    runCatching { manager.notify(VoiceCallForegroundService.NOTIFICATION_ID, notification) }
  }

  internal fun beginPendingTokenForTest(): Long = synchronized(this) {
    val next = tokenGenerator.incrementAndGet()
    desiredToken = next
    next
  }

  internal fun markStarted(token: Long): Boolean = synchronized(this) {
    if (token != 0L && token == desiredToken) {
      activeToken = token
      true
    } else {
      false
    }
  }

  internal fun markStopped(token: Long) {
    synchronized(this) {
      if (token == 0L) return
      if (activeToken == token) activeToken = 0L
      if (desiredToken == token) desiredToken = 0L
    }
  }

  internal fun resetForTest() {
    synchronized(this) {
      desiredToken = 0L
      activeToken = 0L
    }
  }
}

class VoiceCallForegroundService : Service() {
  private var currentToken: Long = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    getSystemService(NotificationManager::class.java)?.let { ensureChannel(this, it) }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val token = intent?.getLongExtra(EXTRA_START_TOKEN, 0L) ?: 0L
    currentToken = token
    val notification = buildNotification(this)
    val hasMicPermission = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED
    val typedStarted = if (hasMicPermission) {
      val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      } else {
        0
      }
      runCatching {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
        true
      }.getOrDefault(false)
    } else {
      false
    }
    if (!typedStarted) {
      // Fulfill any pending startForegroundService() contract with a non-typed notification before
      // stopping so Android 12+ does not crash with ForegroundServiceDidNotStartInTimeException.
      runCatching { startForeground(NOTIFICATION_ID, notification) }
      runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
      VoiceCallForegroundController.markStopped(token)
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (!VoiceCallForegroundController.markStarted(token)) {
      runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
      stopSelf(startId)
      return START_NOT_STICKY
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    VoiceCallForegroundController.markStopped(currentToken)
    stopSelf(startId)
  }

  override fun onDestroy() {
    VoiceCallForegroundController.markStopped(currentToken)
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL_ID = "xopc_voice_call"
    internal const val NOTIFICATION_ID = 4103
    internal const val EXTRA_START_TOKEN = "xopc_voice_call_start_token"

    internal fun ensureChannel(context: Context, manager: NotificationManager) {
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return
      val channel = NotificationChannel(
        CHANNEL_ID,
        context.getString(R.string.voice_call_notification_channel),
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        setShowBadge(false)
      }
      manager.createNotificationChannel(channel)
    }

    internal fun buildNotification(
      context: Context,
      held: Boolean = false,
      muted: Boolean = false,
    ): Notification {
      val openIntent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pending = PendingIntent.getActivity(
        context,
        NOTIFICATION_ID,
        openIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val contentTitle = when {
        held -> context.getString(R.string.voice_on_hold)
        else -> context.getString(R.string.voice_call_notification_title)
      }
      val contentText = when {
        held -> context.getString(R.string.voice_call_notification_text)
        muted -> context.getString(R.string.voice_muted_status)
        else -> context.getString(R.string.voice_call_notification_text)
      }
      return NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.brand_mark_monochrome)
        .setContentTitle(contentTitle)
        .setContentText(contentText)
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setOngoing(true)
        .setSilent(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setContentIntent(pending)
        .build()
    }
  }
}
