package ai.xopc.mobile.gateway

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ai.xopc.mobile.MainActivity
import ai.xopc.mobile.R
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

internal const val pushRouteExtra = "xopc_route"
private const val channelId = "xopc_updates"
internal const val browserTakeoverChannelId = "xopc_browser_takeover"
private val notificationTargetId = Regex("[A-Za-z0-9_.:-]{1,160}")

internal fun JSONObject.isBrowserTakeoverTarget(): Boolean = when (optString("kind")) {
  "browser_takeover" -> true
  "chat" -> (opt("browserWaitId") as? String)?.matches(notificationTargetId) == true
  "task" -> (opt("browserWaitId") as? String)?.matches(notificationTargetId) == true
    && (opt("conversationId") as? String)?.matches(notificationTargetId) == true
  else -> false
}

internal data class MobilePushAckResult(
  val target: JSONObject?,
  val browserTakeover: JSONObject? = null,
)

internal fun isBrowserTakeoverPush(data: Map<String, String>, route: String): Boolean {
  if (data["kind"] == "browser_takeover" || data["category"] == "browser_takeover") return true
  if (data["channel"] == browserTakeoverChannelId) return true
  if (data["browserWaitId"]?.matches(notificationTargetId) == true) return true
  val decodedRoute = runCatching {
    if (route.length > 6_000) return@runCatching null
    JSONObject(String(Base64.decode(route, Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8))
  }.getOrNull() ?: return false
  if (decodedRoute.isBrowserTakeoverTarget()) return true
  return decodedRoute.optJSONObject("target")?.isBrowserTakeoverTarget() == true
}

internal object MobilePushForegroundTracker {
  private data class ActiveChat(val ownerToken: String, val gatewayId: String, val conversationId: String)

  @Volatile private var activeChat: ActiveChat? = null

  fun setActiveChat(ownerToken: String, gatewayId: String?, conversationId: String?) {
    val gw = gatewayId?.takeIf(String::isNotBlank)
    val conv = conversationId?.takeIf(String::isNotBlank)
    if (gw != null && conv != null) {
      activeChat = ActiveChat(ownerToken, gw, conv)
    } else {
      clearForOwner(ownerToken)
    }
  }

  fun clearForOwner(ownerToken: String) {
    val current = activeChat
    if (current != null && current.ownerToken == ownerToken) {
      activeChat = null
    }
  }

  fun extractConversationId(data: Map<String, String>, route: String): String? {
    data["conversationId"]?.takeIf(String::isNotBlank)?.let { return it }
    val decoded = runCatching {
      if (route.length > 6_000) return@runCatching null
      JSONObject(String(Base64.decode(route, Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8))
    }.getOrNull() ?: return null
    (decoded.opt("conversationId") as? String)?.takeIf(String::isNotBlank)?.let { return it }
    return (decoded.optJSONObject("target")?.opt("conversationId") as? String)?.takeIf(String::isNotBlank)
  }

  fun shouldSuppress(gatewayId: String, data: Map<String, String>, route: String, isTakeover: Boolean): Boolean {
    if (isTakeover) return false
    val current = activeChat ?: return false
    if (current.gatewayId != gatewayId) return false
    val targetConversation = extractConversationId(data, route) ?: return false
    return targetConversation == current.conversationId
  }
}

internal data class MobilePushClick(val gatewayId: String, val eventId: String) {
  companion object {
    fun decode(value: String): MobilePushClick? = runCatching {
      require(value.length <= 6_000)
      val route = JSONObject(String(Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8))
      val gateway = route.getString("gatewayId")
      val event = route.getString("eventId")
      require(notificationTargetId.matches(gateway) && notificationTargetId.matches(event))
      MobilePushClick(gateway, event)
    }.getOrNull()
  }
}

internal object MobilePushInbox {
  private const val key = "pending_clicks"
  private fun preferences(context: Context) = context.getSharedPreferences("mobile_push", Context.MODE_PRIVATE)
  private val changes = MutableStateFlow(0)
  val revision = changes.asStateFlow()
  private val tokenChanges = MutableStateFlow(0)
  val tokenRevision = tokenChanges.asStateFlow()

  @Synchronized fun pending(context: Context): List<String> {
    val saved = preferences(context).getString(key, null) ?: return emptyList()
    return runCatching {
      val items = JSONArray(saved)
      List(items.length()) { items.getString(it) }
    }.getOrDefault(emptyList())
  }

  @Synchronized fun receive(context: Context, route: String) {
    if (MobilePushClick.decode(route) == null) return
    val old = pending(context)
    if (route !in old) write(context, (old + route).takeLast(32))
  }

  @Synchronized fun forget(context: Context, route: String) = write(context, pending(context) - route)

  private fun write(context: Context, pending: List<String>) {
    preferences(context).edit().putString(key, JSONArray(pending).toString()).apply()
    changes.value++
  }

  @Synchronized fun tokenChanged() { tokenChanges.value++ }
}

internal class MobilePushClient(private val context: Context, private val session: GatewaySession) {
  private val preferences = context.getSharedPreferences("mobile_push", Context.MODE_PRIVATE)
  private val operations = Mutex()
  private val mutableEnabled = MutableStateFlow<Set<String>>(emptySet())
  val enabled = mutableEnabled.asStateFlow()
  private val mutableRestoreFailures = MutableStateFlow<Map<String, Exception>>(emptyMap())
  val restoreFailures = mutableRestoreFailures.asStateFlow()
  private val recent = mutableMapOf<String, Pair<Int, Long>>()

  private fun key(profile: GatewayProfile) = "enabled.${profile.gatewayId}.${profile.deviceId}"
  fun scope(profile: GatewayProfile) = key(profile)

  suspend fun restore(profile: GatewayProfile, revision: Int) {
    operations.withLock {
      if (!preferences.getBoolean(key(profile), false)) return
      val prior = recent[key(profile)]
      if (prior != null && prior.first == revision && System.currentTimeMillis() - prior.second < 3_600_000 &&
        NotificationManagerCompat.from(context).areNotificationsEnabled()) return
      try {
        sync(profile, revision)
        mutableRestoreFailures.value -= key(profile)
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        mutableRestoreFailures.value += key(profile) to error
      }
    }
  }

  suspend fun setEnabled(profile: GatewayProfile, enabled: Boolean, revision: Int) {
    operations.withLock {
      if (enabled) {
        check(NotificationManagerCompat.from(context).areNotificationsEnabled()) { "PUSH_PERMISSION_DENIED" }
        sync(profile, revision)
        preferences.edit().putBoolean(key(profile), true).apply()
      } else {
        remove(profile)
        preferences.edit().remove(key(profile)).apply()
      }
      mutableRestoreFailures.value -= key(profile)
    }
  }

  private suspend fun sync(profile: GatewayProfile, revision: Int) {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      remove(profile)
      return
    }
    withContext(Dispatchers.IO) {
      check(FirebaseApp.getApps(context).isNotEmpty()) { "PUSH_NOT_CONFIGURED" }
      val messaging = FirebaseMessaging.getInstance()
      val token = Tasks.await(messaging.token, 12, TimeUnit.SECONDS)
      val body = JSONObject().put("platform", "android").put("pushToken", token).put("permissions", "granted")
        .put("locale", if (ai.xopc.mobile.theme.LanguagePreference.read(context).startsWith("zh") ||
          ai.xopc.mobile.theme.LanguagePreference.read(context) == "system" &&
          context.resources.configuration.locales[0].language == "zh") "zh" else "en")
      val raw = session.request("/api/devices/me/push", "PUT", body.toString(), expectedGatewayId = profile.gatewayId)
      if (profile.isCloud) {
        val returnedGatewayId = runCatching { JSONObject(raw).optString("gatewayId") }.getOrNull()
        if (!returnedGatewayId.isNullOrBlank()) {
          preferences.edit().putString("cloud_cell_gw.${profile.gatewayId}", returnedGatewayId).apply()
        }
      }
      messaging.isAutoInitEnabled = true
    }
    recent[key(profile)] = revision to System.currentTimeMillis()
    mutableEnabled.value += key(profile)
  }

  private suspend fun remove(profile: GatewayProfile) {
    withContext(Dispatchers.IO) {
      session.request("/api/devices/me/push", "DELETE", expectedGatewayId = profile.gatewayId)
    }
    recent.remove(key(profile))
    mutableEnabled.value -= key(profile)
  }

  fun resolveTargetProfileGatewayId(incomingGatewayId: String, profiles: List<GatewayProfile>): String? {
    if (profiles.any { it.gatewayId == incomingGatewayId }) return incomingGatewayId
    for (candidate in profiles) {
      if (candidate.isCloud && preferences.getString("cloud_cell_gw.${candidate.gatewayId}", null) == incomingGatewayId) {
        return candidate.gatewayId
      }
    }
    val cloudProfiles = profiles.filter { it.isCloud }
    if (cloudProfiles.size == 1) return cloudProfiles.first().gatewayId
    return null
  }

  suspend fun acknowledge(click: MobilePushClick, expectedProfileGatewayId: String = click.gatewayId): MobilePushAckResult =
    withContext(Dispatchers.IO) {
      val parsed = JSONObject(session.request("/api/notifications/${click.eventId}/ack", "POST",
        """{"surface":"mobile"}""", expectedGatewayId = expectedProfileGatewayId))
      MobilePushAckResult(
        target = parsed.optJSONObject("target"),
        browserTakeover = parsed.optJSONObject("browserTakeover"),
      )
    }
}

internal fun createPushChannel(context: Context) {
  val manager = context.getSystemService(NotificationManager::class.java)
  manager.createNotificationChannel(
    NotificationChannel(
      channelId,
      context.getString(R.string.push_title),
      NotificationManager.IMPORTANCE_DEFAULT,
    ),
  )
  manager.createNotificationChannel(
    NotificationChannel(
      browserTakeoverChannelId,
      context.getString(R.string.push_browser_takeover_channel_name),
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      enableVibration(true)
    },
  )
}

class XopcFirebaseMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    MobilePushInbox.tokenChanged()
  }

  override fun onMessageReceived(message: RemoteMessage) {
    val route = message.data[pushRouteExtra] ?: return
    val click = MobilePushClick.decode(route) ?: return
    if (message.data["xopc_action"] == "dismiss") {
      val manager = NotificationManagerCompat.from(this)
      val tag = message.data["tag"]?.takeIf(String::isNotBlank)
        ?: message.data["browserWaitId"]?.takeIf(String::isNotBlank)?.let { "bw:$it" }
      if (tag != null) {
        // Cancel both FCM background system-tray notifications (id=0) and app-posted notifications.
        manager.cancel(tag, 0)
        manager.cancel(tag, (click.gatewayId + ":" + tag).hashCode())
      }
      manager.cancel((click.gatewayId + ":" + click.eventId).hashCode())
      return
    }
    val title = message.notification?.title?.takeIf(String::isNotBlank)
      ?: message.data["title"]?.takeIf(String::isNotBlank)
    val body = message.notification?.body?.takeIf(String::isNotBlank)
      ?: message.data["body"]?.takeIf(String::isNotBlank)
    if (title == null && body == null) return
    createPushChannel(this)
    val manager = NotificationManagerCompat.from(this)
    if (!manager.areNotificationsEnabled()) return
    val isTakeover = isBrowserTakeoverPush(message.data, route)
    if (MobilePushForegroundTracker.shouldSuppress(click.gatewayId, message.data, route, isTakeover)) return
    val targetChannel = if (isTakeover) browserTakeoverChannelId else channelId
    val intent = Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN)
      .putExtra(pushRouteExtra, route)
    val tag = message.data["tag"]?.takeIf(String::isNotBlank)
      ?: message.data["browserWaitId"]?.takeIf(String::isNotBlank)?.let { "bw:$it" }
    val id = if (tag != null) (click.gatewayId + ":" + tag).hashCode() else (click.gatewayId + ":" + click.eventId).hashCode()
    val open = PendingIntent.getActivity(this, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val builder = NotificationCompat.Builder(this, targetChannel)
      .setSmallIcon(R.drawable.brand_mark_monochrome)
      .setContentTitle(title)
      .setContentText(body)
      .setAutoCancel(true)
      .setContentIntent(open)
    if (isTakeover) {
      builder.setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
    }
    try {
      if (tag != null) manager.notify(tag, id, builder.build())
      else manager.notify(id, builder.build())
    } catch (_: SecurityException) { }
  }
}
