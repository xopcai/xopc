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

/** Keeps long-form note recording alive in background / lock screen via a microphone foreground service. */
internal object NoteRecordingForegroundController {
  private val tokenGenerator = AtomicLong(0L)
  @Volatile private var desiredToken: Long = 0L
  @Volatile private var activeToken: Long = 0L

  val running: Boolean
    get() = synchronized(this) { activeToken != 0L && activeToken == desiredToken }

  fun start(context: Context): Boolean {
    if (running) return true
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
    val intent = Intent(app, NoteRecordingForegroundService::class.java)
      .putExtra(NoteRecordingForegroundService.EXTRA_START_TOKEN, token)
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

  fun updateState(context: Context, paused: Boolean) {
    if (!running) return
    val app = context.applicationContext
    val manager = app.getSystemService(NotificationManager::class.java) ?: return
    NoteRecordingForegroundService.ensureChannel(app, manager)
    val notification = NoteRecordingForegroundService.buildNotification(app, paused = paused)
    runCatching { manager.notify(NoteRecordingForegroundService.NOTIFICATION_ID, notification) }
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
    runCatching { app.stopService(Intent(app, NoteRecordingForegroundService::class.java)) }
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
}

class NoteRecordingForegroundService : Service() {
  private var currentToken: Long = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    getSystemService(NotificationManager::class.java)?.let { ensureChannel(this, it) }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val token = intent?.getLongExtra(EXTRA_START_TOKEN, 0L) ?: 0L
    currentToken = token
    val notification = buildNotification(this, paused = false)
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
      runCatching { startForeground(NOTIFICATION_ID, notification) }
      runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
      NoteRecordingForegroundController.markStopped(token)
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (!NoteRecordingForegroundController.markStarted(token)) {
      runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
      stopSelf(startId)
      return START_NOT_STICKY
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    NoteRecordingForegroundController.markStopped(currentToken)
    stopSelf(startId)
  }

  override fun onDestroy() {
    NoteRecordingForegroundController.markStopped(currentToken)
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL_ID = "xopc_note_recording"
    internal const val NOTIFICATION_ID = 4104
    internal const val EXTRA_START_TOKEN = "xopc_note_recording_start_token"

    internal fun ensureChannel(context: Context, manager: NotificationManager) {
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return
      val channel = NotificationChannel(
        CHANNEL_ID,
        context.getString(R.string.note_recording_notification_channel),
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        setShowBadge(false)
      }
      manager.createNotificationChannel(channel)
    }

    internal fun buildNotification(context: Context, paused: Boolean): Notification {
      val openIntent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pending = PendingIntent.getActivity(
        context,
        NOTIFICATION_ID,
        openIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val title = context.getString(
        if (paused) R.string.note_recording_notification_paused_title
        else R.string.note_recording_notification_title,
      )
      val text = context.getString(R.string.note_recording_notification_text)
      return NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.brand_mark_monochrome)
        .setContentTitle(title)
        .setContentText(text)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setOngoing(true)
        .setSilent(true)
        .setUsesChronometer(!paused)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setContentIntent(pending)
        .build()
    }
  }
}
