package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AppUpdateErrorKind
import ai.xopc.mobile.gateway.AppUpdateManager
import ai.xopc.mobile.gateway.AppUpdateMetadata
import ai.xopc.mobile.gateway.AppUpdateStatus
import ai.xopc.mobile.gateway.AppUpdateUiState
import ai.xopc.mobile.gateway.formatCacheBytes
import ai.xopc.mobile.theme.themedCorners
import android.app.Application
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.StateFlow

internal class AppUpdateViewModel(application: Application) : AndroidViewModel(application) {
  private val manager = AppUpdateManager.create(viewModelScope, application)
  val state: StateFlow<AppUpdateUiState> = manager.state

  fun start(localeTag: String) = manager.start(localeTag)
  fun onForeground(localeTag: String) = manager.onForeground(localeTag)
  fun checkForUpdates(manual: Boolean, localeTag: String) = manager.checkForUpdates(manual, localeTag)
  fun startDownload(update: AppUpdateMetadata? = null) = manager.startDownload(update)
  fun cancelDownload() = manager.cancelDownload()
  fun installReadyApk() = manager.installReadyApk()
  fun dismissBanner() = manager.dismissBanner()

  override fun onCleared() {
    manager.shutdown()
    super.onCleared()
  }
}

internal data class AppUpdateActions(
  val onCheck: () -> Unit = {},
  val onDownload: () -> Unit = {},
  val onCancelDownload: () -> Unit = {},
  val onInstall: () -> Unit = {},
  val onDismissBanner: () -> Unit = {},
)

@Composable
internal fun AppUpdateBanner(
  state: AppUpdateUiState,
  actions: AppUpdateActions,
  visible: Boolean,
  modifier: Modifier = Modifier,
) {
  val show = visible && state.bannerVisible
  AnimatedVisibility(
    visible = show,
    enter = fadeIn() + slideInVertically { -it / 2 },
    exit = fadeOut() + slideOutVertically { -it / 2 },
    modifier = modifier
      .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
      .padding(top = XOPC_PAGE_HEADER_HEIGHT + 4.dp, start = 16.dp, end = 16.dp),
  ) {
    val status = state.status
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .clip(themedCorners(16))
        .background(MaterialTheme.colorScheme.surfaceContainerHigh)
        .padding(horizontal = 14.dp, vertical = 10.dp)
        .testTag("app-update-banner"),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      when (status) {
        is AppUpdateStatus.Available -> {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            ActionIcon(
              R.drawable.material_download,
              size = 20.dp,
              color = MaterialTheme.colorScheme.primary,
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = stringResource(R.string.update_banner_available, status.update.versionName),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Text(
                text = stringResource(R.string.update_banner_size_hint, formatCacheBytes(status.update.sizeBytes)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            TextButton(
              onClick = actions.onDownload,
              modifier = Modifier.testTag("app-update-banner-download"),
            ) {
              Text(stringResource(R.string.update_action_download), maxLines = 1)
            }
            DismissBannerIconButton(actions.onDismissBanner)
          }
        }
        is AppUpdateStatus.Downloading -> {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            ActionIcon(
              R.drawable.material_download,
              size = 20.dp,
              color = MaterialTheme.colorScheme.primary,
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = stringResource(R.string.update_downloading_percent, status.percent),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
              )
              Text(
                text = "${formatCacheBytes(status.downloadedBytes)} / ${formatCacheBytes(status.totalBytes)}",
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
              )
            }
            TextButton(
              onClick = actions.onCancelDownload,
              modifier = Modifier.testTag("app-update-banner-cancel"),
            ) {
              Text(stringResource(R.string.update_action_cancel), maxLines = 1)
            }
          }
          LinearProgressIndicator(
            progress = { (status.percent / 100f).coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth().height(4.dp).clip(CircleShape),
          )
        }
        is AppUpdateStatus.ReadyToInstall -> {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            ActionIcon(
              R.drawable.action_check_circle,
              size = 20.dp,
              color = MaterialTheme.colorScheme.primary,
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = if (state.needsUnknownSourcesPermission) {
                  stringResource(R.string.update_permission_needed_title)
                } else {
                  stringResource(R.string.update_ready_title, status.update.versionName)
                },
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (state.needsUnknownSourcesPermission) {
                Text(
                  text = stringResource(R.string.update_permission_needed_summary),
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            TextButton(
              onClick = actions.onInstall,
              modifier = Modifier.testTag("app-update-banner-install"),
            ) {
              Text(
                text = stringResource(
                  if (state.needsUnknownSourcesPermission) R.string.update_action_allow_install
                  else R.string.update_action_install,
                ),
                maxLines = 1,
              )
            }
            DismissBannerIconButton(actions.onDismissBanner)
          }
        }
        is AppUpdateStatus.Error -> {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Text(
              text = stringResource(errorMessageRes(status.kind)),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.weight(1f),
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
            TextButton(
              onClick = if (status.update != null) actions.onDownload else actions.onCheck,
              modifier = Modifier.testTag("app-update-banner-retry"),
            ) {
              Text(stringResource(R.string.update_action_retry), maxLines = 1)
            }
            DismissBannerIconButton(actions.onDismissBanner)
          }
        }
        else -> Unit
      }
    }
  }
}

@Composable
private fun DismissBannerIconButton(onDismiss: () -> Unit) {
  val label = stringResource(R.string.update_action_dismiss)
  IconButton(
    onClick = onDismiss,
    modifier = Modifier
      .size(32.dp)
      .testTag("app-update-banner-dismiss")
      .semantics { contentDescription = label },
  ) {
    ActionIcon(R.drawable.action_close, size = 16.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

@Composable
internal fun AppUpdateAboutSection(
  state: AppUpdateUiState,
  actions: AppUpdateActions,
) {
  if (!state.enabled) return
  val uriHandler = LocalUriHandler.current
  val context = LocalContext.current

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surfaceContainerLow)
      .padding(16.dp)
      .testTag("settings-about-update-card"),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    when (val status = state.status) {
      is AppUpdateStatus.Idle, is AppUpdateStatus.UpToDate -> {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 36.dp)
            .clip(themedCorners(10))
            .clickable(onClick = actions.onCheck)
            .testTag("settings-about-check-update"),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(R.string.update_check_title),
              style = MaterialTheme.typography.bodyLarge,
            )
            Text(
              text = stringResource(
                if (status is AppUpdateStatus.UpToDate) R.string.update_up_to_date
                else R.string.update_check_subtitle,
              ),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          ActionIcon(R.drawable.action_refresh, size = 18.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      is AppUpdateStatus.Checking -> {
        Row(
          modifier = Modifier.fillMaxWidth().heightIn(min = 36.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Text(
            text = stringResource(R.string.update_checking),
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier.weight(1f),
          )
          CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        }
      }
      is AppUpdateStatus.Available -> {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(
            text = stringResource(R.string.update_banner_available, status.update.versionName),
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.Medium,
          )
          Text(
            text = stringResource(R.string.update_banner_size_hint, formatCacheBytes(status.update.sizeBytes)),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Button(
            onClick = actions.onDownload,
            shape = themedCorners(12),
            modifier = Modifier.testTag("settings-about-download-update"),
          ) {
            Text(stringResource(R.string.update_action_download))
          }
          if (status.update.releaseNotesUrl.isNotBlank()) {
            TextButton(
              onClick = {
                try {
                  uriHandler.openUri(status.update.releaseNotesUrl)
                } catch (_: Exception) {
                  xopcShowToast(context, R.string.settings_link_error)
                }
              },
              modifier = Modifier.testTag("settings-about-release-notes"),
            ) {
              Text(stringResource(R.string.update_release_notes))
            }
          }
        }
      }
      is AppUpdateStatus.Downloading -> {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(R.string.update_downloading_percent, status.percent),
              style = MaterialTheme.typography.bodyLarge,
              fontWeight = FontWeight.Medium,
            )
            Text(
              text = "${formatCacheBytes(status.downloadedBytes)} / ${formatCacheBytes(status.totalBytes)}",
              style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          TextButton(
            onClick = actions.onCancelDownload,
            modifier = Modifier.testTag("settings-about-cancel-download"),
          ) {
            Text(stringResource(R.string.update_action_cancel))
          }
        }
        LinearProgressIndicator(
          progress = { (status.percent / 100f).coerceIn(0f, 1f) },
          modifier = Modifier.fillMaxWidth().height(5.dp).clip(CircleShape),
        )
      }
      is AppUpdateStatus.ReadyToInstall -> {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(
            text = stringResource(R.string.update_ready_title, status.update.versionName),
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.Medium,
          )
          Text(
            text = stringResource(
              if (state.needsUnknownSourcesPermission) R.string.update_permission_needed_summary
              else R.string.update_ready_verified_summary,
            ),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Button(
            onClick = actions.onInstall,
            shape = themedCorners(12),
            modifier = Modifier.testTag("settings-about-install-update"),
          ) {
            Text(
              stringResource(
                if (state.needsUnknownSourcesPermission) R.string.update_action_allow_install
                else R.string.update_action_install,
              ),
            )
          }
          if (status.update.releaseNotesUrl.isNotBlank()) {
            TextButton(
              onClick = {
                try {
                  uriHandler.openUri(status.update.releaseNotesUrl)
                } catch (_: Exception) {
                  xopcShowToast(context, R.string.settings_link_error)
                }
              },
            ) {
              Text(stringResource(R.string.update_release_notes))
            }
          }
        }
      }
      is AppUpdateStatus.Error -> {
        Text(
          text = stringResource(errorMessageRes(status.kind)),
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.error,
        )
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Button(
            onClick = if (status.update != null) actions.onDownload else actions.onCheck,
            shape = themedCorners(12),
            modifier = Modifier.testTag("settings-about-retry-update"),
          ) {
            Text(stringResource(R.string.update_action_retry))
          }
        }
      }
    }
  }
  Spacer(Modifier.height(4.dp))
}

internal fun errorMessageRes(kind: AppUpdateErrorKind): Int = when (kind) {
  AppUpdateErrorKind.CHECK_FAILED -> R.string.update_error_check_failed
  AppUpdateErrorKind.DOWNLOAD_FAILED -> R.string.update_error_download_failed
  AppUpdateErrorKind.VERIFICATION_FAILED -> R.string.update_error_verification_failed
  AppUpdateErrorKind.INSTALL_FAILED -> R.string.update_error_install_failed
  AppUpdateErrorKind.UNAVAILABLE -> R.string.update_error_unavailable
}
