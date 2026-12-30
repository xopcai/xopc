package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.MobileCacheCategory
import ai.xopc.mobile.gateway.MobileCacheClearResult
import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.MobileCacheUsageSnapshot
import ai.xopc.mobile.gateway.formatCacheBytes
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

private sealed interface StorageClearTarget {
  data object All : StorageClearTarget
  data class Single(val category: MobileCacheCategory) : StorageClearTarget
}

/** Storage & cache management sub-page inside Settings. Works offline and before pairing. */
@Composable
internal fun StorageSettingsSection(
  cacheManager: MobileCacheManager?,
  initialSnapshot: MobileCacheUsageSnapshot? = null,
  onSnapshotUpdated: (MobileCacheUsageSnapshot) -> Unit = {},
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val colors = MaterialTheme.colorScheme
  val skeletonAlpha = rememberSkeletonAlpha()
  val loadingLabel = stringResource(R.string.brand_loading)

  var snapshot by remember(cacheManager) { mutableStateOf(initialSnapshot) }
  var scanning by remember(cacheManager) { mutableStateOf(cacheManager != null && initialSnapshot == null) }
  var clearingTarget by remember { mutableStateOf<StorageClearTarget?>(null) }
  var pendingConfirm by remember { mutableStateOf<StorageClearTarget?>(null) }
  var errorMessage by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(cacheManager) {
    if (cacheManager == null) {
      scanning = false
      return@LaunchedEffect
    }
    scanning = snapshot == null
    errorMessage = null
    runCatching { cacheManager.scanUsage() }
      .onSuccess { fresh ->
        snapshot = fresh
        onSnapshotUpdated(fresh)
      }
      .onFailure {
        errorMessage = context.getString(R.string.storage_clear_failed)
      }
    scanning = false
  }

  fun performClear(target: StorageClearTarget) {
    val manager = cacheManager ?: return
    if (clearingTarget != null) return
    scope.launch {
      clearingTarget = target
      errorMessage = null
      val outcome = runCatching {
        when (target) {
          StorageClearTarget.All -> manager.clearAll()
          is StorageClearTarget.Single -> manager.clearCategory(target.category)
        }
      }
      val fresh = runCatching { manager.scanUsage() }.getOrNull()
      if (fresh != null) {
        snapshot = fresh
        onSnapshotUpdated(fresh)
      }
      clearingTarget = null

      outcome.onSuccess { result ->
        val toastText = buildClearResultMessage(context, result)
        xopcShowToast(context, toastText)
      }.onFailure {
        val msg = context.getString(R.string.storage_clear_failed)
        errorMessage = msg
        xopcShowToast(context, msg)
      }
    }
  }

  val totalBytes = snapshot?.totalBytes ?: 0L
  val isBusy = scanning || clearingTarget != null

  Column(
    modifier = Modifier.fillMaxWidth().testTag("storage-settings-section"),
    verticalArrangement = Arrangement.spacedBy(XopcDesignTokens.ItemGap),
  ) {
    errorMessage?.let { msg ->
      XopcInlineBanner(
        message = msg,
        tone = XopcBannerTone.Danger,
      )
    }

    // Overview summary card
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .clip(themedCorners(XopcDesignTokens.RadiusMd))
        .background(colors.surfaceContainerLow)
        .padding(XopcDesignTokens.CardPadding),
      verticalArrangement = Arrangement.spacedBy(XopcDesignTokens.GroupGap),
    ) {
      Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
          text = stringResource(R.string.storage_clearable_cache),
          style = MaterialTheme.typography.labelMedium,
          color = colors.onSurfaceVariant,
        )
        if (scanning) {
          Box(
            modifier = Modifier
              .width(136.dp)
              .height(34.dp)
              .clip(themedCorners(XopcDesignTokens.RadiusXs))
              .background(colors.surfaceContainerHigh)
              .alpha(skeletonAlpha)
              .semantics { contentDescription = loadingLabel },
          )
        } else {
          Text(
            text = formatCacheBytes(totalBytes),
            style = MaterialTheme.typography.headlineMedium.copy(
              fontWeight = FontWeight.SemiBold,
              fontFeatureSettings = "tnum",
            ),
            color = colors.onSurface,
            modifier = Modifier.testTag("storage-total-size"),
          )
        }
        Text(
          text = stringResource(R.string.storage_safe_hint),
          style = MaterialTheme.typography.bodySmall,
          color = colors.onSurfaceVariant,
        )
      }

      val clearAllEnabled = !isBusy && totalBytes > 0L && cacheManager != null
      val clearingAll = clearingTarget == StorageClearTarget.All
      Button(
        onClick = { pendingConfirm = StorageClearTarget.All },
        enabled = clearAllEnabled,
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = XopcDesignTokens.ButtonHeightLg)
          .testTag("storage-clear-all"),
        shape = themedCorners(XopcDesignTokens.RadiusSm),
        colors = ButtonDefaults.buttonColors(
          containerColor = colors.primary,
          contentColor = colors.onPrimary,
          disabledContainerColor = colors.primary.copy(alpha = XopcDesignTokens.DisabledAlpha),
          disabledContentColor = colors.onPrimary.copy(alpha = XopcDesignTokens.DisabledAlpha),
        ),
      ) {
        if (clearingAll) {
          CircularProgressIndicator(
            modifier = Modifier.size(18.dp),
            strokeWidth = 2.dp,
            color = colors.onPrimary,
          )
        } else {
          Text(
            text = stringResource(R.string.storage_clear_all),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
          )
        }
      }
    }

    // Category breakdown section
    Text(
      text = stringResource(R.string.storage_breakdown_title),
      style = MaterialTheme.typography.labelMedium,
      color = colors.onSurfaceVariant,
      modifier = Modifier.padding(top = 16.dp, bottom = 4.dp),
    )

    StorageCategoryRow(
      icon = R.drawable.material_photo_library,
      title = stringResource(R.string.storage_cat_media_title),
      description = stringResource(R.string.storage_cat_media_desc),
      bytes = snapshot?.usageFor(MobileCacheCategory.MEDIA_AND_TEMP)?.bytes ?: 0L,
      scanning = scanning,
      clearing = clearingTarget == StorageClearTarget.Single(MobileCacheCategory.MEDIA_AND_TEMP),
      enabled = !isBusy && cacheManager != null,
      skeletonAlpha = skeletonAlpha,
      clearTag = "storage-clear-media",
      onClearClick = { pendingConfirm = StorageClearTarget.Single(MobileCacheCategory.MEDIA_AND_TEMP) },
    )

    StorageCategoryRow(
      icon = R.drawable.tab_conversations,
      title = stringResource(R.string.storage_cat_chat_title),
      description = stringResource(R.string.storage_cat_chat_desc),
      bytes = snapshot?.usageFor(MobileCacheCategory.CHAT_AND_METADATA)?.bytes ?: 0L,
      scanning = scanning,
      clearing = clearingTarget == StorageClearTarget.Single(MobileCacheCategory.CHAT_AND_METADATA),
      enabled = !isBusy && cacheManager != null,
      skeletonAlpha = skeletonAlpha,
      clearTag = "storage-clear-chat",
      onClearClick = { pendingConfirm = StorageClearTarget.Single(MobileCacheCategory.CHAT_AND_METADATA) },
    )

    StorageCategoryRow(
      icon = R.drawable.more_workshop,
      title = stringResource(R.string.storage_cat_spaces_title),
      description = stringResource(R.string.storage_cat_spaces_desc),
      bytes = snapshot?.usageFor(MobileCacheCategory.SPACE_BUNDLES)?.bytes ?: 0L,
      scanning = scanning,
      clearing = clearingTarget == StorageClearTarget.Single(MobileCacheCategory.SPACE_BUNDLES),
      enabled = !isBusy && cacheManager != null,
      skeletonAlpha = skeletonAlpha,
      clearTag = "storage-clear-spaces",
      onClearClick = { pendingConfirm = StorageClearTarget.Single(MobileCacheCategory.SPACE_BUNDLES) },
    )

    // Protected data reassurance section
    Text(
      text = stringResource(R.string.storage_protected_title),
      style = MaterialTheme.typography.labelMedium,
      color = colors.onSurfaceVariant,
      modifier = Modifier.padding(top = 16.dp, bottom = 4.dp),
    )

    Column(
      modifier = Modifier
        .fillMaxWidth()
        .clip(themedCorners(XopcDesignTokens.RadiusMd))
        .background(colors.surfaceContainerLow)
        .padding(XopcDesignTokens.CardPadding),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      listOf(
        R.string.storage_protected_auth,
        R.string.storage_protected_prefs,
        R.string.storage_protected_drafts,
        R.string.storage_protected_spaces,
        R.string.storage_protected_transfers,
      ).forEach { itemRes ->
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.Top,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Box(
            modifier = Modifier
              .padding(top = 7.dp)
              .size(5.dp)
              .clip(CircleShape)
              .background(colors.onSurfaceVariant.copy(alpha = 0.55f)),
          )
          Text(
            text = stringResource(itemRes),
            style = MaterialTheme.typography.bodySmall,
            color = colors.onSurfaceVariant,
          )
        }
      }
    }
  }

  pendingConfirm?.let { target ->
    when (target) {
      StorageClearTarget.All -> {
        XopcConfirmDialog(
          onDismiss = { pendingConfirm = null },
          onConfirm = {
            pendingConfirm = null
            performClear(StorageClearTarget.All)
          },
          title = stringResource(R.string.storage_confirm_all_title),
          message = stringResource(R.string.storage_confirm_all_msg, formatCacheBytes(totalBytes)),
          confirmLabel = stringResource(R.string.storage_clear_action),
          destructive = true,
          confirmTag = "storage-confirm-clear-all",
        )
      }
      is StorageClearTarget.Single -> {
        val catTitle = stringResource(categoryTitleRes(target.category))
        val catBytes = snapshot?.usageFor(target.category)?.bytes ?: 0L
        val formattedSize = formatCacheBytes(catBytes)
        val confirmMessage = when (target.category) {
          MobileCacheCategory.MEDIA_AND_TEMP -> stringResource(R.string.storage_confirm_media_msg, formattedSize)
          MobileCacheCategory.CHAT_AND_METADATA -> stringResource(R.string.storage_confirm_chat_msg, formattedSize)
          MobileCacheCategory.SPACE_BUNDLES -> stringResource(R.string.storage_confirm_spaces_msg, formattedSize)
        }
        XopcConfirmDialog(
          onDismiss = { pendingConfirm = null },
          onConfirm = {
            pendingConfirm = null
            performClear(target)
          },
          title = stringResource(R.string.storage_confirm_category_title, catTitle),
          message = confirmMessage,
          confirmLabel = stringResource(R.string.storage_clear_action),
          destructive = true,
          confirmTag = "storage-confirm-clear-category",
        )
      }
    }
  }
}

@Composable
private fun StorageCategoryRow(
  @DrawableRes icon: Int,
  title: String,
  description: String,
  bytes: Long,
  scanning: Boolean,
  clearing: Boolean,
  enabled: Boolean,
  skeletonAlpha: Float,
  clearTag: String,
  onClearClick: () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val loadingLabel = stringResource(R.string.brand_loading)
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(XopcDesignTokens.RadiusMd))
      .background(colors.surfaceContainerLow)
      .padding(horizontal = XopcDesignTokens.CardPadding, vertical = XopcDesignTokens.CardPaddingCompact),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.GroupGap),
  ) {
    XopcListGlyph(icon)
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
      Text(
        text = title,
        style = MaterialTheme.typography.bodyLarge,
        color = colors.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      Text(
        text = description,
        style = MaterialTheme.typography.bodySmall,
        color = colors.onSurfaceVariant,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    }
    Column(
      horizontalAlignment = Alignment.End,
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (scanning) {
        Box(
          modifier = Modifier
            .width(48.dp)
            .height(14.dp)
            .clip(CircleShape)
            .background(colors.surfaceContainerHigh)
            .alpha(skeletonAlpha)
            .semantics { contentDescription = loadingLabel },
        )
      } else {
        Text(
          text = formatCacheBytes(bytes),
          style = MaterialTheme.typography.labelLarge.copy(
            fontWeight = FontWeight.Medium,
            fontFeatureSettings = "tnum",
          ),
          color = colors.onSurfaceVariant,
          maxLines = 1,
        )
      }
      val buttonEnabled = enabled && bytes > 0L
      FilledTonalButton(
        onClick = onClearClick,
        enabled = buttonEnabled,
        modifier = Modifier
          .heightIn(min = XopcDesignTokens.ButtonHeightSm)
          .testTag(clearTag),
        shape = themedCorners(XopcDesignTokens.RadiusXs),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
        colors = ButtonDefaults.filledTonalButtonColors(
          containerColor = colors.surfaceContainer,
          contentColor = colors.onSurface,
          disabledContainerColor = colors.surfaceContainer.copy(alpha = XopcDesignTokens.DisabledAlpha),
          disabledContentColor = colors.onSurfaceVariant.copy(alpha = XopcDesignTokens.DisabledAlpha),
        ),
      ) {
        if (clearing) {
          CircularProgressIndicator(
            modifier = Modifier.size(14.dp),
            strokeWidth = 2.dp,
            color = colors.primary,
          )
        } else {
          Text(
            text = stringResource(R.string.storage_clear_action),
            style = MaterialTheme.typography.labelMedium,
          )
        }
      }
    }
  }
}

@StringRes
private fun categoryTitleRes(category: MobileCacheCategory): Int = when (category) {
  MobileCacheCategory.MEDIA_AND_TEMP -> R.string.storage_cat_media_title
  MobileCacheCategory.CHAT_AND_METADATA -> R.string.storage_cat_chat_title
  MobileCacheCategory.SPACE_BUNDLES -> R.string.storage_cat_spaces_title
}

private fun buildClearResultMessage(
  context: android.content.Context,
  result: MobileCacheClearResult,
): String {
  if (result.warnings.isNotEmpty() && result.freedBytes == 0L && result.skippedActiveCount == 0) {
    return context.getString(R.string.storage_clear_failed)
  }
  if (result.freedBytes > 0L) {
    val formatted = formatCacheBytes(result.freedBytes)
    return if (result.skippedActiveCount > 0) {
      context.getString(R.string.storage_cleared_partial_toast, formatted)
    } else {
      context.getString(R.string.storage_cleared_toast, formatted)
    }
  }
  return context.getString(R.string.storage_cleared_minimal_toast)
}
