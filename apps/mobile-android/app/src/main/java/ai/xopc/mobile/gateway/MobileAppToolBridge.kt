package ai.xopc.mobile.gateway

import ai.xopc.mobile.theme.AppearancePreference
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationManagerCompat
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

internal data class MobileAppUIStateSnapshot(
  val activeTab: String,
  val visibleTabs: List<String>,
  val appearance: String,
  val colorPreset: String,
  val language: String,
)

internal data class MobileScanResult(
  val mode: String,
  val text: String,
  val pageCount: Int,
)

internal object MobileAppToolBridge {
  internal interface Hooks {
    fun readUIState(): MobileAppUIStateSnapshot
    fun openUI(target: String, tab: String?, spaceId: String?): Boolean
    fun setAppearance(appearance: String?, colorPreset: String?): Pair<String, String>
    fun startQrScan(invocationId: String, onComplete: (Result<String>) -> Unit): Boolean
    fun cancelScan(invocationId: String)
  }

  private val writeTools = setOf(
    "provider_mobile_app.open_ui",
    "provider_mobile_app.set_appearance",
    "provider_mobile_app.clipboard_write",
    "provider_mobile_app.share_content",
    "provider_mobile_app.schedule_reminder",
  )

  private val mainHandler = Handler(Looper.getMainLooper())
  @Volatile private var hooks: Hooks? = null
  private val activeScans = ConcurrentHashMap<String, (String, JSONObject) -> Unit>()

  fun register(hooks: Hooks?) {
    this.hooks = hooks
  }

  fun cancel(invocationId: String) {
    val send = activeScans.remove(invocationId) ?: return
    mainHandler.post { hooks?.cancelScan(invocationId) }
    send("tool.cancelled", JSONObject().put("invocationId", invocationId))
  }

  fun invoke(
    context: Context,
    request: JSONObject,
    appProviderReady: Boolean,
    send: (String, JSONObject) -> Unit,
  ) {
    val id = request.getString("invocationId")
    fun fail(code: String, message: String = "Mobile app tool unavailable: $code") {
      send("tool.error", JSONObject().put("invocationId", id).put("code", code).put("message", message))
    }
    val toolName = request.optString("toolName")
    val expectedRevision = DeviceToolCatalog.appToolRevisions[toolName]
    if (expectedRevision == null) {
      fail("TOOL_NOT_FOUND")
      return
    }
    if (!appProviderReady) {
      fail("ENDPOINT_NOT_FOREGROUND")
      return
    }
    if (request.optString("descriptorRevision") != expectedRevision) {
      fail("TOOL_REVISION_MISMATCH")
      return
    }
    val expectedConfirm = toolName in writeTools
    val args = request.optJSONObject("arguments")
    if (request.optBoolean("confirmationRequired") != expectedConfirm || args == null) {
      fail("INVALID_ARGUMENTS")
      return
    }
    val deadlineAt = request.optLong("deadlineAt")
    if (deadlineAt <= System.currentTimeMillis()) {
      fail("TOOL_TIMEOUT")
      return
    }

    send("tool.received", JSONObject().put("invocationId", id))

    if (toolName == "provider_mobile_app.scan_document") {
      handleScanDocument(id, args, deadlineAt, send, ::fail)
      return
    }

    try {
      val value = when (toolName) {
        "provider_mobile_app.check_interactive" -> {
          if (args.length() != 0) {
            fail("INVALID_ARGUMENTS")
            return
          }
          JSONObject().put("active", true)
        }

        "provider_mobile_app.get_ui_state" -> {
          if (args.length() != 0) {
            fail("INVALID_ARGUMENTS")
            return
          }
          val state = runOnMainBlocking {
            hooks?.readUIState() ?: MobileAppUIStateSnapshot(
              activeTab = "ada",
              visibleTabs = listOf("ada", "conversations", "workbench", "notes", "library"),
              appearance = AppearancePreference.read(context),
              colorPreset = AppearancePreference.readScheme(context),
              language = Locale.getDefault().toLanguageTag(),
            )
          }
          JSONObject()
            .put("activeTab", state.activeTab)
            .put("visibleTabs", JSONArray(state.visibleTabs))
            .put("appearance", state.appearance)
            .put("colorPreset", state.colorPreset)
            .put("language", state.language)
        }

        "provider_mobile_app.open_ui" -> {
          val target = args.optString("target")
          if (target !in setOf("tab", "space", "spaces_hub", "bottom_tab_editor", "settings", "search")) {
            fail("INVALID_ARGUMENTS")
            return
          }
          val tab = args.optString("tab").takeIf { args.has("tab") && it.isNotEmpty() }
          val spaceId = args.optString("spaceId").takeIf { args.has("spaceId") && it.isNotEmpty() }
          if (target == "tab" && (tab == null || tab !in setOf("ada", "conversations", "workbench", "notes", "library"))) {
            fail("INVALID_ARGUMENTS")
            return
          }
          if (target == "space" && spaceId.isNullOrBlank()) {
            fail("INVALID_ARGUMENTS")
            return
          }
          val opened = runOnMainBlocking { hooks?.openUI(target, tab, spaceId) ?: false }
          JSONObject().put("opened", opened).put("target", target)
        }

        "provider_mobile_app.set_appearance" -> {
          val appearance = args.optString("appearance").takeIf { args.has("appearance") && it.isNotEmpty() }
          val colorPreset = args.optString("colorPreset").takeIf { args.has("colorPreset") && it.isNotEmpty() }
          if (appearance != null && appearance !in setOf("system", "light", "dark")) {
            fail("INVALID_ARGUMENTS")
            return
          }
          if (colorPreset != null && colorPreset !in AppearancePreference.schemes) {
            fail("INVALID_ARGUMENTS")
            return
          }
          val (nextAppearance, nextPreset) = runOnMainBlocking {
            hooks?.setAppearance(appearance, colorPreset) ?: run {
              if (appearance != null) AppearancePreference.write(context, appearance)
              if (colorPreset != null) AppearancePreference.writeScheme(context, colorPreset)
              AppearancePreference.read(context) to AppearancePreference.readScheme(context)
            }
          }
          JSONObject().put("appearance", nextAppearance).put("colorPreset", nextPreset)
        }

        "provider_mobile_app.clipboard_write" -> {
          val text = args.optString("text")
          if (text.isEmpty() || text.length > 20_000) {
            fail("INVALID_ARGUMENTS")
            return
          }
          runOnMainBlocking {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("xopc", text))
          }
          JSONObject().put("copied", true).put("length", text.length)
        }

        "provider_mobile_app.share_content" -> {
          val text = args.optString("text")
          if (text.isEmpty() || text.length > 20_000) {
            fail("INVALID_ARGUMENTS")
            return
          }
          val title = args.optString("title").takeIf { it.isNotBlank() }
          runOnMainBlocking {
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
              type = "text/plain"
              putExtra(Intent.EXTRA_TEXT, text)
              if (title != null) putExtra(Intent.EXTRA_SUBJECT, title)
            }
            val chooser = Intent.createChooser(shareIntent, title ?: "Share").apply {
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
          }
          JSONObject().put("presented", true)
        }

        "provider_mobile_app.schedule_reminder" -> {
          val title = args.optString("title").trim()
          val body = args.optString("body").take(500)
          val afterSeconds = args.optInt("afterSeconds", -1)
          if (title.isEmpty() || title.length > 200 || afterSeconds < 5 || afterSeconds > 604_800) {
            fail("INVALID_ARGUMENTS")
            return
          }
          if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            fail("PERMISSION_DENIED", "Notifications are disabled for xopc on this device")
            return
          }
          scheduleLocalReminder(context, title, body, afterSeconds)
        }

        else -> {
          fail("TOOL_NOT_FOUND")
          return
        }
      }

      if (deadlineAt <= System.currentTimeMillis()) {
        fail("TOOL_TIMEOUT")
        return
      }
      send(
        "tool.result",
        JSONObject()
          .put("invocationId", id)
          .put("content", JSONArray().put(JSONObject().put("type", "json").put("value", value))),
      )
    } catch (error: Exception) {
      fail("PERMISSION_DENIED", error.message ?: "Mobile app tool failed")
    }
  }

  private fun handleScanDocument(
    id: String,
    args: JSONObject,
    deadlineAt: Long,
    send: (String, JSONObject) -> Unit,
    fail: (String, String) -> Unit,
  ) {
    val mode = args.optString("mode")
    if (mode != "document" && mode != "qr") {
      fail("INVALID_ARGUMENTS", "Invalid scan mode")
      return
    }
    if (mode == "document") {
      fail(
        "CAPABILITY_UNSUPPORTED",
        "On-device document OCR is not bundled on this Android build; use mode='qr' or mobile.camera.capture",
      )
      return
    }
    val currentHooks = hooks
    if (currentHooks == null) {
      fail("ENDPOINT_NOT_FOREGROUND", "Foreground UI is unavailable")
      return
    }
    if (activeScans.putIfAbsent(id, send) != null) {
      fail("RESOURCE_BUSY", "Scan already in progress")
      return
    }
    mainHandler.post {
      val started = currentHooks.startQrScan(id) { result ->
        val activeSend = activeScans.remove(id) ?: return@startQrScan
        if (deadlineAt <= System.currentTimeMillis()) {
          activeSend(
            "tool.error",
            JSONObject().put("invocationId", id).put("code", "TOOL_TIMEOUT").put("message", "Scan timed out"),
          )
          return@startQrScan
        }
        result.fold(
          onSuccess = { code ->
            val value = JSONObject()
              .put("mode", "qr")
              .put("text", code.take(50_000))
              .put("pageCount", 1)
            activeSend(
              "tool.result",
              JSONObject()
                .put("invocationId", id)
                .put("content", JSONArray().put(JSONObject().put("type", "json").put("value", value))),
            )
          },
          onFailure = { err ->
            if (err is java.util.concurrent.CancellationException) {
              activeSend("tool.cancelled", JSONObject().put("invocationId", id))
            } else {
              activeSend(
                "tool.error",
                JSONObject()
                  .put("invocationId", id)
                  .put("code", "PERMISSION_DENIED")
                  .put("message", err.message ?: "QR scan failed"),
              )
            }
          },
        )
      }
      if (!started) {
        activeScans.remove(id)
        fail("RESOURCE_BUSY", "Another scanner is already open")
      }
    }
  }

  private fun scheduleLocalReminder(context: Context, title: String, body: String, afterSeconds: Int): JSONObject {
    LocalReminderReceiver.ensureReminderChannel(context)
    val reminderId = "xopc-reminder-${UUID.randomUUID()}"
    val fireAtMs = System.currentTimeMillis() + afterSeconds * 1000L
    val intent = Intent(context, LocalReminderReceiver::class.java).apply {
      putExtra(LocalReminderReceiver.EXTRA_TITLE, title)
      putExtra(LocalReminderReceiver.EXTRA_BODY, body)
      putExtra(LocalReminderReceiver.EXTRA_REMINDER_ID, reminderId)
    }
    val pending = PendingIntent.getBroadcast(
      context,
      reminderId.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAtMs, pending)
    return JSONObject()
      .put("scheduled", true)
      .put("reminderId", reminderId)
      .put("fireAtMs", fireAtMs)
  }

  private fun <T> runOnMainBlocking(block: () -> T): T {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return block()
    }
    var result: Result<T>? = null
    val latch = CountDownLatch(1)
    mainHandler.post {
      result = runCatching(block)
      latch.countDown()
    }
    if (!latch.await(5, TimeUnit.SECONDS)) {
      throw IllegalStateException("Main thread timed out")
    }
    return result!!.getOrThrow()
  }
}
