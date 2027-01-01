package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

internal enum class ChatOptionTone { Neutral, Accent, Warning }

internal data class ChatOptionQuickItem(
  val label: String,
  @param:DrawableRes val iconRes: Int,
  val tag: String,
  val enabled: Boolean = true,
  val onClick: () -> Unit,
)

@DrawableRes
internal fun approvalPolicyIconRes(approvalTier: String, interactionMode: String): Int = when {
  interactionMode == "plan" -> R.drawable.action_eye
  approvalTier == "ask" -> R.drawable.action_shield_ask
  approvalTier == "full" -> R.drawable.action_shield_alert
  else -> R.drawable.action_shield_check
}

internal fun approvalPolicyTone(approvalTier: String, interactionMode: String): ChatOptionTone = when {
  interactionMode == "plan" -> ChatOptionTone.Accent
  approvalTier == "full" -> ChatOptionTone.Warning
  approvalTier == "auto" -> ChatOptionTone.Accent
  else -> ChatOptionTone.Neutral
}

@Composable
internal fun ChatOptionsPanel(
  title: String,
  height: Dp = 500.dp,
  onClose: () -> Unit,
  content: @Composable ColumnScope.() -> Unit,
) {
  Column(
    Modifier
      .fillMaxWidth()
      .height(minOf(height, (LocalConfiguration.current.screenHeightDp * 0.85f).dp))
      .padding(bottom = 16.dp)
      .testTag("chat-options-panel"),
  ) {
    XopcSheetHeader(
      title = title,
      onClose = onClose,
      closeTag = "chat-options-close",
    )
    Column(
      Modifier
        .weight(1f)
        .fillMaxWidth()
        .padding(horizontal = XopcDesignTokens.SheetPaddingX),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      content = content,
    )
  }
}

@Composable
internal fun ChatOptionsSkeleton() {
  XopcListSkeleton(modifier = Modifier.testTag("chat-options-loading"), rows = 4)
}

@Composable
internal fun ChatOptionQuickStrip(items: List<ChatOptionQuickItem>) {
  if (items.isEmpty()) return
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    items.forEach { item ->
      Surface(
        onClick = item.onClick,
        enabled = item.enabled,
        shape = themedCorners(14),
        color = LocalChatColors.current.card,
        modifier = Modifier
          .weight(1f)
          .alpha(if (item.enabled) 1f else XopcDesignTokens.DisabledAlpha)
          .testTag(item.tag),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 62.dp)
            .padding(horizontal = 6.dp, vertical = 12.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
        ) {
          Icon(
            painterResource(item.iconRes),
            contentDescription = null,
            modifier = Modifier.size(XopcDesignTokens.IconRow),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Text(
            text = item.label,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
internal fun ChatOptionSectionLabel(text: String) {
  Text(
    text = text,
    style = MaterialTheme.typography.labelMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(start = 6.dp, top = 4.dp, bottom = 2.dp),
  )
}

@Composable
internal fun ChatOptionGroupCard(content: @Composable ColumnScope.() -> Unit) {
  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusMd),
    color = LocalChatColors.current.card,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(modifier = Modifier.fillMaxWidth(), content = content)
  }
}

@Composable
internal fun ChatOptionRowDivider() {
  HorizontalDivider(
    modifier = Modifier.padding(start = 46.dp),
    thickness = 0.5.dp,
    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f),
  )
}

@Composable
internal fun ChatOptionRow(
  title: String,
  value: String = "",
  tag: String,
  @DrawableRes iconRes: Int,
  tone: ChatOptionTone = ChatOptionTone.Neutral,
  valueAsBadge: Boolean = false,
  enabled: Boolean = true,
  showChevron: Boolean = true,
  onClick: () -> Unit,
) {
  val attention = LocalAttentionColors.current
  val iconTint = when (tone) {
    ChatOptionTone.Warning -> attention.foreground
    ChatOptionTone.Accent -> MaterialTheme.colorScheme.primary
    ChatOptionTone.Neutral -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 52.dp)
      .alpha(if (enabled) 1f else XopcDesignTokens.DisabledAlpha)
      .clickable(enabled = enabled, onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 10.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(
      painterResource(iconRes),
      contentDescription = null,
      modifier = Modifier.size(20.dp),
      tint = iconTint,
    )
    Text(
      text = title,
      style = MaterialTheme.typography.bodyLarge,
      fontWeight = FontWeight.Medium,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (value.isNotBlank()) {
      if (valueAsBadge) {
        val badgeBg = when (tone) {
          ChatOptionTone.Warning -> attention.fill
          ChatOptionTone.Accent -> MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)
          ChatOptionTone.Neutral -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)
        }
        val badgeFg = when (tone) {
          ChatOptionTone.Warning -> attention.foreground
          ChatOptionTone.Accent -> MaterialTheme.colorScheme.primary
          ChatOptionTone.Neutral -> MaterialTheme.colorScheme.onSurfaceVariant
        }
        Box(
          modifier = Modifier
            .widthIn(max = 160.dp)
            .clip(CircleShape)
            .background(badgeBg)
            .padding(horizontal = 9.dp, vertical = 4.dp),
        ) {
          Text(
            text = value,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = badgeFg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      } else {
        Text(
          text = value,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.widthIn(max = 150.dp),
        )
      }
    }
    if (showChevron) {
      ActionIcon(
        R.drawable.action_chevron_right,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        size = XopcDesignTokens.IconChevron,
      )
    }
  }
}

@Composable
internal fun ChatOptionThinkingRow(
  title: String,
  summary: String,
  options: List<String>,
  selectedLevel: String,
  supportsInline: Boolean,
  pickerEnabled: Boolean,
  inlineEnabled: Boolean,
  compactLabels: Boolean,
  levelLabel: @Composable (String) -> String,
  onSelectLevel: (String) -> Unit,
  onOpenPicker: () -> Unit,
) {
  if (!supportsInline || options.size < 2) {
    ChatOptionRow(
      title = title,
      value = summary,
      tag = "assistant-thinking",
      iconRes = R.drawable.action_sliders,
      enabled = pickerEnabled,
      onClick = onOpenPicker,
    )
    return
  }

  val compactInline = compactLabels && options.size <= 4
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 14.dp, vertical = 10.dp),
    verticalArrangement = Arrangement.spacedBy(if (compactInline) 0.dp else 8.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().heightIn(min = 34.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Row(
        modifier = Modifier
          .weight(1f)
          .alpha(if (pickerEnabled) 1f else XopcDesignTokens.DisabledAlpha)
          .clip(themedCorners(8))
          .clickable(enabled = pickerEnabled, onClick = onOpenPicker)
          .padding(vertical = 4.dp)
          .testTag("assistant-thinking"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Icon(
          painterResource(R.drawable.action_sliders),
          contentDescription = null,
          modifier = Modifier.size(20.dp),
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
          text = title,
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (compactInline) {
        ThinkingSegmentedCapsules(
          options = options,
          selectedLevel = selectedLevel,
          enabled = inlineEnabled,
          levelLabel = levelLabel,
          onSelectLevel = onSelectLevel,
        )
      } else {
        ActionIcon(
          R.drawable.action_chevron_right,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          size = XopcDesignTokens.IconChevron,
        )
      }
    }
    if (!compactInline) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(start = 32.dp)
          .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        ThinkingSegmentedCapsules(
          options = options,
          selectedLevel = selectedLevel,
          enabled = inlineEnabled,
          levelLabel = levelLabel,
          onSelectLevel = onSelectLevel,
        )
      }
    }
  }
}

@Composable
private fun ThinkingSegmentedCapsules(
  options: List<String>,
  selectedLevel: String,
  enabled: Boolean,
  levelLabel: @Composable (String) -> String,
  onSelectLevel: (String) -> Unit,
) {
  Row(
    modifier = Modifier
      .alpha(if (enabled) 1f else XopcDesignTokens.DisabledAlpha)
      .clip(CircleShape)
      .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f))
      .padding(2.dp),
    horizontalArrangement = Arrangement.spacedBy(2.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    options.forEach { level ->
      val selected = level == selectedLevel
      Box(
        modifier = Modifier
          .clip(CircleShape)
          .background(if (selected) MaterialTheme.colorScheme.primary else Color.Transparent)
          .clickable(enabled = enabled) {
            if (!selected) onSelectLevel(level)
          }
          .padding(horizontal = 9.dp, vertical = 5.dp)
          .testTag("assistant-thinking-inline-$level"),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = levelLabel(level),
          style = MaterialTheme.typography.labelMedium,
          fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
          color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
        )
      }
    }
  }
}
