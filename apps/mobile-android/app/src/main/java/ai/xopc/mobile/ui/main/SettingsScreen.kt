package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AppUpdateStatus
import ai.xopc.mobile.gateway.AppUpdateUiState
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.MobileCacheUsageSnapshot
import ai.xopc.mobile.gateway.formatCacheBytes
import ai.xopc.mobile.theme.AppearancePreference
import ai.xopc.mobile.theme.LocalChatDisplayPreferences
import ai.xopc.mobile.theme.xopcPalette
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** Settings content is state-driven; the Activity owns the durable appearance preference. */
@Composable
internal fun SettingsScreen(profile: GatewayProfile?, appearanceMode: String, colorScheme: String,
  language: String, section: String, insets: PaddingValues, onBack: () -> Unit,
  cloudProfile: GatewayProfile? = profile?.takeIf { it.isCloud },
  fallbackSelfHostedName: String? = null,
  onOpenCloudAccount: () -> Unit = {},
  onOpenCloudSignIn: () -> Unit = {},
  onOpenGateways: () -> Unit = {},
  onOpenSharing: () -> Unit = {},
  onOpenStorage: () -> Unit = {},
  cacheManager: MobileCacheManager? = null,
  onOpenModelSettings: (() -> Unit)? = null,
  onOpenBrowserVault: (() -> Unit)? = null,
  onOpenAppAbout: () -> Unit = {}, onOpenAbout: () -> Unit = {},
  assistantSettings: @Composable () -> Unit = {},
  notifications: @Composable () -> Unit = {},
  onOpenNotifications: (() -> Unit)? = null,
  compliance: @Composable () -> Unit = {},
  onOpenCompliance: (() -> Unit)? = null,
  onOpenAppearance: () -> Unit, onOpenLanguage: () -> Unit = {},
  onAppearanceModeChange: (String) -> Unit,
  onColorSchemeChange: (String) -> Unit, onLanguageChange: (String) -> Unit = {},
  appUpdateState: AppUpdateUiState = AppUpdateUiState(),
  appUpdateActions: AppUpdateActions = AppUpdateActions()) {
  val chatDisplay = LocalChatDisplayPreferences.current
  val context = LocalContext.current
  @Suppress("DEPRECATION")
  val version = remember(context) {
    runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty() }.getOrDefault("")
  }
  val motionAllowed = rememberMotionAllowed()
  var storageSnapshot by remember(cacheManager) { mutableStateOf<MobileCacheUsageSnapshot?>(null) }
  var storageScanning by remember(cacheManager) { mutableStateOf(cacheManager != null) }
  LaunchedEffect(cacheManager, section) {
    if (cacheManager == null) {
      storageScanning = false
      return@LaunchedEffect
    }
    if (section == "root" || storageSnapshot == null) {
      if (storageSnapshot == null) storageScanning = true
      runCatching { cacheManager.scanUsage() }
        .onSuccess { storageSnapshot = it }
      storageScanning = false
    }
  }
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]?.language == "zh"
  val headerTitle = when (section) {
    "account" -> stringResource(R.string.cloud_account_section)
    "notifications" -> stringResource(R.string.push_title)
    "compliance" -> if (isZh) "内容标识与合规" else "Content Compliance"
    "storage" -> stringResource(R.string.settings_storage_cache)
    "appearance" -> stringResource(R.string.settings_appearance)
    "language" -> stringResource(R.string.settings_language)
    "about" -> stringResource(R.string.settings_about_xopc)
    else -> stringResource(R.string.settings_title)
  }
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("settings-screen"),
    header = {
      XopcPageHeader("settings-back", onBack, title = headerTitle)
    },
  ) { headerTopPadding ->
    AnimatedContent(targetState = section, modifier = Modifier.fillMaxSize(),
      transitionSpec = { xopcScreenTransition(motionAllowed) },
      label = "settings-section") { currentSection ->
      Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())
        .padding(start = 20.dp, end = 20.dp, top = headerTopPadding + 8.dp, bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (currentSection == "appearance") {
          SettingsSectionLabel(R.string.settings_display_mode)
          val modes = listOf("system" to R.string.settings_system, "light" to R.string.settings_light,
            "dark" to R.string.settings_dark)
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(themedCorners(16))
              .background(MaterialTheme.colorScheme.surfaceContainerLow),
          ) {
            modes.forEachIndexed { idx, (mode, label) ->
              Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
                .background(if (appearanceMode == mode) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                  else androidx.compose.ui.graphics.Color.Transparent)
                .clickable { onAppearanceModeChange(mode) }
                .padding(horizontal = 16.dp).testTag("appearance-$mode"),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(label), modifier = Modifier.weight(1f),
                  style = MaterialTheme.typography.bodyLarge)
                if (appearanceMode == mode) ActionIcon(
                  R.drawable.action_check_circle,
                  size = 18.dp,
                  color = MaterialTheme.colorScheme.primary,
                )
              }
              if (idx < modes.lastIndex) {
                androidx.compose.material3.HorizontalDivider(
                  modifier = Modifier.padding(horizontal = 16.dp),
                  color = MaterialTheme.colorScheme.outlineVariant,
                )
              }
            }
          }
          SettingsSectionLabel(R.string.settings_color_scheme)
          AppearancePreference.schemes.chunked(2).forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              row.forEach { scheme ->
                val selected = colorScheme == scheme
                Column(Modifier.weight(1f).heightIn(min = 96.dp).clip(themedCorners(14))
                  .background(if (selected) MaterialTheme.colorScheme.primaryContainer
                    else MaterialTheme.colorScheme.surfaceContainerLow)
                  .clickable { onColorSchemeChange(scheme) }
                  .padding(8.dp).testTag("scheme-$scheme"),
                  verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Row(Modifier.fillMaxWidth().height(44.dp)) {
                    SchemePreview(scheme, false, Modifier.weight(1f))
                    SchemePreview(scheme, true, Modifier.weight(1f))
                  }
                  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(schemeLabel(scheme)), modifier = Modifier.weight(1f),
                      style = MaterialTheme.typography.labelMedium,
                      color = if (selected) MaterialTheme.colorScheme.primary
                        else MaterialTheme.colorScheme.onSurfaceVariant)
                    if (selected) ActionIcon(
                      R.drawable.action_check_circle,
                      size = 16.dp,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                }
              }
              if (row.size == 1) Box(Modifier.weight(1f))
            }
          }
        } else if (currentSection == "language") {
          val langOptions = listOf("system" to R.string.settings_system,
            "zh-CN" to R.string.settings_language_zh,
            "en-US" to R.string.settings_language_en)
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(themedCorners(16))
              .background(MaterialTheme.colorScheme.surfaceContainerLow),
          ) {
            langOptions.forEachIndexed { idx, (option, label) ->
              Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
                .background(if (language == option) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                  else androidx.compose.ui.graphics.Color.Transparent)
                .clickable { onLanguageChange(option) }
                .padding(horizontal = 16.dp).testTag("language-$option"),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(label), modifier = Modifier.weight(1f),
                  style = MaterialTheme.typography.bodyLarge)
                if (language == option) ActionIcon(
                  R.drawable.action_check_circle,
                  size = 18.dp,
                  color = MaterialTheme.colorScheme.primary,
                )
              }
              if (idx < langOptions.lastIndex) {
                androidx.compose.material3.HorizontalDivider(
                  modifier = Modifier.padding(horizontal = 16.dp),
                  color = MaterialTheme.colorScheme.outlineVariant,
                )
              }
            }
          }
        } else if (currentSection == "notifications") {
          notifications()
        } else if (currentSection == "compliance") {
          compliance()
        } else if (currentSection == "storage") {
          StorageSettingsSection(
            cacheManager = cacheManager,
            initialSnapshot = storageSnapshot,
            onSnapshotUpdated = { storageSnapshot = it },
          )
        } else if (currentSection == "account") {
          if (cloudProfile != null) {
            CloudAccountSettingsSection(
              profile = cloudProfile,
              actions = LocalCloudAuthActions.current,
              fallbackHostName = fallbackSelfHostedName,
            )
          } else {
            SettingsAccountHeaderCard(
              cloudProfile = null,
              onClick = onOpenCloudSignIn,
            )
          }
        } else if (currentSection == "about") {
          AboutAppContent(version, appUpdateState, appUpdateActions)
        } else {
          if (LocalCloudAuthActions.current.enabled || cloudProfile != null) {
            SettingsAccountHeaderCard(
              cloudProfile = cloudProfile,
              onClick = { if (cloudProfile != null) onOpenCloudAccount() else onOpenCloudSignIn() },
            )
          }
          if (profile != null) {
            SettingsSectionLabel(R.string.settings_personalization)
            assistantSettings()
            SettingsRow(stringResource(R.string.settings_privacy_memory), "", true, onOpenAbout,
              "settings-privacy-memory")
          }
          SettingsSectionLabel(R.string.settings_connection_notifications)
          SettingsRow(
            stringResource(R.string.connections_title),
            profile?.name ?: "",
            true,
            onOpenGateways,
            "settings-gateways",
          )
          if (profile != null && onOpenModelSettings != null) {
            SettingsRow(stringResource(R.string.ms_title), "", true, onOpenModelSettings, "settings-models")
          }
          if (profile != null && onOpenBrowserVault != null) {
            SettingsRow("密码本", "", true, onOpenBrowserVault, "settings-browser-vault")
          }
          onOpenNotifications?.let {
            SettingsRow(stringResource(R.string.push_title), "", true, it, "settings-notifications")
          }
          onOpenCompliance?.let {
            val complianceState by ai.xopc.mobile.gateway.ComplianceStore.state.collectAsState()
            SettingsRow(
              if (isZh) "内容标识与合规" else "Content Compliance",
              complianceState.effective.profile,
              true,
              it,
              "settings-compliance",
            )
          }
          SettingsSectionLabel(R.string.settings_data_sharing)
          SettingsRow(stringResource(R.string.share_center),
            stringResource(R.string.share_center_help), true, onOpenSharing)
          val loadingLabel = stringResource(R.string.brand_loading)
          SettingsRow(
            title = stringResource(R.string.settings_storage_cache),
            summary = "",
            navigable = true,
            onClick = onOpenStorage,
            tag = "settings-storage",
            trailing = {
              if (storageScanning && storageSnapshot == null) {
                val storageSkeletonAlpha = rememberSkeletonAlpha()
                Box(
                  modifier = Modifier
                    .width(52.dp)
                    .height(14.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                    .alpha(storageSkeletonAlpha)
                    .semantics { contentDescription = loadingLabel },
                )
              } else {
                Text(
                  text = formatCacheBytes(storageSnapshot?.totalBytes ?: 0L),
                  style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            },
          )
          SettingsSectionLabel(R.string.settings_preferences)
          SettingsRow(stringResource(R.string.settings_language),
            stringResource(when (language) {
              "zh-CN" -> R.string.settings_language_zh
              "en-US" -> R.string.settings_language_en
              else -> R.string.settings_system
            }), true, onOpenLanguage)
          SettingsRow(stringResource(R.string.settings_appearance),
            stringResource(when (appearanceMode) {
              "dark" -> R.string.settings_dark
              "light" -> R.string.settings_light
              else -> R.string.settings_system
            }), true, onOpenAppearance)
          SettingsToggleRow(
            title = stringResource(R.string.settings_collapse_long_messages),
            summary = stringResource(R.string.settings_collapse_long_messages_summary),
            checked = chatDisplay.collapseLongMessages,
            onCheckedChange = chatDisplay.onCollapseLongMessagesChange,
            tag = "settings-collapse-long-messages",
          )
          SettingsSectionLabel(R.string.settings_about)
          val hasUpdateBadge = appUpdateState.enabled &&
            (appUpdateState.status is AppUpdateStatus.Available || appUpdateState.status is AppUpdateStatus.ReadyToInstall)
          SettingsRow(
            title = stringResource(R.string.settings_about_xopc),
            summary = version,
            navigable = true,
            onClick = onOpenAppAbout,
            tag = "settings-about",
            trailing = if (hasUpdateBadge) {
              {
                Text(
                  text = stringResource(R.string.update_badge_available),
                  style = MaterialTheme.typography.labelMedium,
                  color = MaterialTheme.colorScheme.primary,
                  maxLines = 1,
                )
              }
            } else null,
          )
        }
      }
    }
  }
}

@Composable
private fun AboutAppContent(
  version: String,
  appUpdateState: AppUpdateUiState = AppUpdateUiState(),
  appUpdateActions: AppUpdateActions = AppUpdateActions(),
) {
  val uriHandler = LocalUriHandler.current
  val context = LocalContext.current
  val language = if (LocalConfiguration.current.locales[0].language == "zh") "zh" else "en"
  Column(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 20.dp), horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Image(painterResource(R.drawable.brand_mark), contentDescription = null, modifier = Modifier.size(64.dp))
    Text("xopc", style = MaterialTheme.typography.headlineSmall)
    Text(version, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.testTag("settings-about-version"))
  }
  AppUpdateAboutSection(appUpdateState, appUpdateActions)
  listOf(
    Triple(R.string.settings_website, "", "website"),
    Triple(R.string.settings_support, "/support", "support"),
    Triple(R.string.settings_privacy_policy, "/privacy", "privacy"),
    Triple(R.string.settings_terms, "/terms", "terms"),
  ).forEach { (label, path, id) ->
    SettingsRow(stringResource(label), "", true, {
      try { uriHandler.openUri("https://xopc.ai/$language$path") }
      catch (_: Exception) {
        xopcShowToast(context, R.string.settings_link_error)
      }
    }, "settings-about-$id")
  }
}

private fun schemeLabel(scheme: String): Int = when (scheme) {
  "porcelain" -> R.string.settings_scheme_porcelain
  "emerald" -> R.string.settings_scheme_emerald
  "clay" -> R.string.settings_scheme_clay
  else -> R.string.settings_scheme_default
}

@Composable
private fun SchemePreview(scheme: String, dark: Boolean, modifier: Modifier = Modifier) {
  val palette = xopcPalette(scheme, dark)
  Box(modifier.background(palette.surface).padding(4.dp)) {
    Column(Modifier.fillMaxWidth().background(palette.panel, RoundedCornerShape(5.dp)).padding(4.dp),
      verticalArrangement = Arrangement.spacedBy(5.dp)) {
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.height(7.dp).weight(0.15f)
          .background(palette.accent, RoundedCornerShape(4.dp)))
        Box(Modifier.height(7.dp).weight(0.85f)
          .background(palette.foreground, RoundedCornerShape(4.dp)))
      }
      Box(Modifier.fillMaxWidth(0.72f).height(5.dp)
        .background(palette.input, RoundedCornerShape(3.dp)))
    }
  }
}

@Composable
internal fun SettingsSectionLabel(label: Int) {
  Text(stringResource(label), style = MaterialTheme.typography.labelMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(top = 16.dp, bottom = 4.dp))
}

@Composable
private fun SettingsRow(
  title: String,
  summary: String,
  navigable: Boolean,
  onClick: () -> Unit,
  tag: String = "",
  trailing: (@Composable () -> Unit)? = null,
) {
  Row(Modifier.fillMaxWidth().heightIn(min = 58.dp)
    .then(if (tag.isEmpty()) Modifier else Modifier.testTag(tag))
    .clip(themedCorners(16)).background(MaterialTheme.colorScheme.surfaceContainerLow)
    .then(if (navigable) Modifier.clickable(onClick = onClick) else Modifier)
    .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 1,
        overflow = TextOverflow.Ellipsis)
      if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
        overflow = TextOverflow.Ellipsis)
    }
    trailing?.invoke()
    if (navigable) ActionIcon(R.drawable.action_chevron_right, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 16.dp)
  }
}

@Composable
private fun SettingsToggleRow(
  title: String,
  summary: String,
  checked: Boolean,
  onCheckedChange: (Boolean) -> Unit,
  tag: String = "",
) {
  Row(
    Modifier.fillMaxWidth().heightIn(min = 58.dp)
      .clip(themedCorners(16)).background(MaterialTheme.colorScheme.surfaceContainerLow)
      .clickable { onCheckedChange(!checked) }
      .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 1,
        overflow = TextOverflow.Ellipsis)
      if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2,
        overflow = TextOverflow.Ellipsis)
    }
    XopcSwitch(
      checked = checked,
      onCheckedChange = onCheckedChange,
      modifier = (if (tag.isEmpty()) Modifier else Modifier.testTag(tag))
        .semantics { contentDescription = title },
    )
  }
}
