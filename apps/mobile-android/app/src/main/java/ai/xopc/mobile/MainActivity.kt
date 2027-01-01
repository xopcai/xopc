package ai.xopc.mobile

import android.os.Bundle
import android.content.Intent
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import android.widget.Toast
import ai.xopc.mobile.gateway.ExternalFileIntake
import android.content.Context
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import ai.xopc.mobile.theme.AppearancePreference
import ai.xopc.mobile.theme.ChatDisplayPreferences
import ai.xopc.mobile.theme.LocalChatDisplayPreferences
import ai.xopc.mobile.theme.LanguagePreference
import ai.xopc.mobile.theme.XopcTheme

internal object XopcShortcutInbox {
  const val ACTION_SHORTCUT = "ai.xopc.mobile.action.SHORTCUT"
  const val EXTRA_TARGET = "xopc_shortcut_target"
  const val TARGET_ASK = "ask"
  const val TARGET_NEW_CHAT = "new_chat"

  private val pendingTarget = MutableStateFlow<String?>(null)
  val target = pendingTarget.asStateFlow()

  fun receive(value: String?) {
    if (!value.isNullOrBlank()) pendingTarget.value = value
  }

  fun consume(): String? {
    val current = pendingTarget.value
    pendingTarget.value = null
    return current
  }
}

internal object XopcSpaceRemixInbox {
  private val pendingUrl = MutableStateFlow<String?>(null)
  val url = pendingUrl.asStateFlow()

  fun receive(value: String) {
    pendingUrl.value = value
  }

  fun consume(): String? {
    val current = pendingUrl.value
    pendingUrl.value = null
    return current
  }
}

internal object XopcPairingLinkInbox {
  private val pendingLink = MutableStateFlow<String?>(null)
  val link = pendingLink.asStateFlow()

  fun receive(value: String) {
    if (value.isNotBlank()) pendingLink.value = value.trim()
  }

  fun consume(): String? {
    val current = pendingLink.value
    pendingLink.value = null
    return current
  }
}

class MainActivity : ComponentActivity() {
  private val locationPermissions = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) {
    ai.xopc.mobile.gateway.DeviceLocation.permissionsChanged()
  }
  private val deviceDataPicker = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { ai.xopc.mobile.gateway.DeviceDataTools.result(it.resultCode, it.data) }
  private val deviceDataPermission = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { ai.xopc.mobile.gateway.DeviceDataTools.permissionResult() }
  override fun onResume() { super.onResume(); ai.xopc.mobile.gateway.DeviceLocation.attach(this, locationPermissions); ai.xopc.mobile.gateway.DeviceDataTools.attach(this, deviceDataPicker, deviceDataPermission) }
  override fun onStop() { ai.xopc.mobile.gateway.DeviceLocation.detach(this); ai.xopc.mobile.gateway.DeviceDataTools.detach(this); super.onStop() }
  override fun onActionModeStarted(mode: android.view.ActionMode?) {
    super.onActionModeStarted(mode)
    ai.xopc.mobile.ui.main.XopcActionModeTracker.onStarted(mode)
  }
  override fun onActionModeFinished(mode: android.view.ActionMode?) {
    ai.xopc.mobile.ui.main.XopcActionModeTracker.onFinished(mode)
    super.onActionModeFinished(mode)
  }
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    if (captureCloudOAuthCallback(intent)) return
    if (capturePairingDeepLink(intent)) return
    if (captureSpaceRemixDeepLink(intent)) return
    if (captureShortcut(intent)) return
    capturePush(intent)
    captureExternalIntent(intent)
  }

  private fun capturePairingDeepLink(intent: Intent?): Boolean {
    if (intent?.action != Intent.ACTION_VIEW) return false
    val uriString = intent.dataString ?: return false
    if (ai.xopc.mobile.gateway.PairingProtocol.isPairingLink(uriString)) {
      XopcPairingLinkInbox.receive(uriString)
      return true
    }
    return false
  }

  private fun captureSpaceRemixDeepLink(intent: Intent?): Boolean {
    if (intent?.action != Intent.ACTION_VIEW) return false
    val uri = intent.data ?: return false
    if (uri.scheme == "xopc" && uri.host == "spaces" && uri.path?.startsWith("/import") == true) {
      val blueprintUrl = (uri.getQueryParameter("url") ?: uri.getQueryParameter("blueprintUrl")).orEmpty().trim()
      XopcSpaceRemixInbox.receive(blueprintUrl)
      return true
    }
    return false
  }

  private fun captureCloudOAuthCallback(intent: Intent?): Boolean {
    if (intent?.action != Intent.ACTION_VIEW) return false
    val uri = intent.data ?: return false
    if ((uri.scheme == BuildConfig.AUTH_CALLBACK_SCHEME || uri.scheme == "xopc") && uri.host == "auth") {
      ai.xopc.mobile.gateway.CloudSocialAuthInbox.deliver(uri.toString())
      return true
    }
    return false
  }

  private fun captureShortcut(intent: Intent?): Boolean {
    if (intent?.action != XopcShortcutInbox.ACTION_SHORTCUT) return false
    val target = runCatching { intent.getStringExtra(XopcShortcutInbox.EXTRA_TARGET) }.getOrNull() ?: return false
    intent.removeExtra(XopcShortcutInbox.EXTRA_TARGET)
    XopcShortcutInbox.receive(target)
    return true
  }
  private fun capturePush(intent: Intent?) {
    val route = runCatching { intent?.getStringExtra(ai.xopc.mobile.gateway.pushRouteExtra) }.getOrNull() ?: return
    intent?.removeExtra(ai.xopc.mobile.gateway.pushRouteExtra)
    ai.xopc.mobile.gateway.MobilePushInbox.receive(applicationContext, route)
  }

  private fun captureExternalIntent(shared: Intent?) {
    lifecycleScope.launch {
      try {
        withContext(Dispatchers.IO) {
          val intake = ExternalFileIntake.get(applicationContext)
          intake.refresh()
          if (shared != null) intake.capture(shared)
        }
      } catch (_: Exception) {
        Toast.makeText(this@MainActivity, R.string.intake_capture_failed, Toast.LENGTH_LONG).show()
      }
    }
  }
  override fun attachBaseContext(newBase: Context) {
    super.attachBaseContext(LanguagePreference.localizedContext(newBase))
  }

  private fun publishLauncherShortcuts() {
    runCatching {
      val askShortcut = ShortcutInfoCompat.Builder(this, "xopc_shortcut_ask")
        .setShortLabel(getString(R.string.shortcut_ask_assistant_short))
        .setLongLabel(getString(R.string.shortcut_ask_assistant_long))
        .setIcon(IconCompat.createWithResource(this, R.drawable.brand_mark))
        .setIntent(
          Intent(this, MainActivity::class.java)
            .setAction(XopcShortcutInbox.ACTION_SHORTCUT)
            .putExtra(XopcShortcutInbox.EXTRA_TARGET, XopcShortcutInbox.TARGET_ASK),
        )
        .build()
      val newChatShortcut = ShortcutInfoCompat.Builder(this, "xopc_shortcut_new_chat")
        .setShortLabel(getString(R.string.shortcut_new_chat_short))
        .setLongLabel(getString(R.string.shortcut_new_chat_long))
        .setIcon(IconCompat.createWithResource(this, R.drawable.brand_mark))
        .setIntent(
          Intent(this, MainActivity::class.java)
            .setAction(XopcShortcutInbox.ACTION_SHORTCUT)
            .putExtra(XopcShortcutInbox.EXTRA_TARGET, XopcShortcutInbox.TARGET_NEW_CHAT),
        )
        .build()
      ShortcutManagerCompat.setDynamicShortcuts(this, listOf(askShortcut, newChatShortcut))
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.Theme_Xopc)
    super.onCreate(savedInstanceState)

    ai.xopc.mobile.gateway.createPushChannel(this)
    publishLauncherShortcuts()
    val handledOAuth = savedInstanceState == null && captureCloudOAuthCallback(intent)
    val handledPairingLink = !handledOAuth && capturePairingDeepLink(intent)
    val handledSpaceRemix = !handledOAuth && !handledPairingLink && captureSpaceRemixDeepLink(intent)
    val handledShortcut = !handledOAuth && !handledPairingLink && !handledSpaceRemix && captureShortcut(intent)
    capturePush(intent)
    captureExternalIntent(if (savedInstanceState == null && !handledOAuth && !handledPairingLink && !handledSpaceRemix && !handledShortcut) intent else null)
    enableEdgeToEdge()
    setContent {
      var appearanceMode by remember { mutableStateOf(AppearancePreference.read(this)) }
      var colorScheme by remember { mutableStateOf(AppearancePreference.readScheme(this)) }
      var collapseLongMessages by remember { mutableStateOf(AppearancePreference.readCollapseLongMessages(this)) }
      val systemDark = isSystemInDarkTheme()
      val darkTheme = when (appearanceMode) {
        "dark" -> true
        "light" -> false
        else -> systemDark
      }
      SideEffect {
        enableEdgeToEdge(
          statusBarStyle = SystemBarStyle.auto(
            android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT,
          ) { darkTheme },
          navigationBarStyle = SystemBarStyle.auto(
            android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT,
          ) { darkTheme },
        )
      }
      XopcTheme(darkTheme = darkTheme, scheme = colorScheme) {
        androidx.compose.runtime.CompositionLocalProvider(
          LocalChatDisplayPreferences provides ChatDisplayPreferences(
            collapseLongMessages = collapseLongMessages,
            onCollapseLongMessagesChange = { collapse ->
              AppearancePreference.writeCollapseLongMessages(this, collapse)
              collapseLongMessages = collapse
            },
          ),
        ) {
          Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            MainNavigation(appearanceMode, { mode ->
              AppearancePreference.write(this, mode); appearanceMode = mode
            }, colorScheme, { scheme ->
              AppearancePreference.writeScheme(this, scheme); colorScheme = scheme
            }, LanguagePreference.read(this), { language ->
              if (language != LanguagePreference.read(this)) {
                LanguagePreference.write(this, language)
                recreate()
              }
            })
          }
        }
      }
    }
  }
}
