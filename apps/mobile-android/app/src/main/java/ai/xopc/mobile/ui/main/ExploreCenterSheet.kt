package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.DisclosureModuleId
import ai.xopc.mobile.gateway.ExperiencePreset
import ai.xopc.mobile.gateway.WorkspaceDisclosureState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExploreCenterSheet(
  disclosure: WorkspaceDisclosureState,
  onDismiss: () -> Unit,
  onSelectPreset: (ExperiencePreset) -> Unit,
  onToggleModule: (DisclosureModuleId, Boolean) -> Unit,
  onOpenRoute: (MobileRoute) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val locales = LocalConfiguration.current.locales
  val isZh = if (locales.isEmpty) true else locales[0].language.lowercase().startsWith("zh")

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    containerColor = scheme.surface,
  ) {
    XopcSheetHeader(
      title = if (isZh) "探索中心" else "Explore Center",
      subtitle = if (isZh) "按需开启模块或随时切换体验密度" else "Reveal modules on demand or switch density",
      onClose = onDismiss,
      closeTag = "explore-center-close",
    )

    LazyColumn(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .testTag("explore-center-list"),
      contentPadding = PaddingValues(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      item("preset-title") {
        Text(
          text = if (isZh) "体验模式" else "Experience Mode",
          style = MaterialTheme.typography.labelLarge,
          color = scheme.onSurfaceVariant,
          modifier = Modifier.padding(top = 4.dp),
        )
      }

      item("preset-cards") {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          ExperiencePreset.entries.forEach { preset ->
            val selected = disclosure.preset == preset
            Column(
              modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(XopcDesignTokens.RadiusMd.dp))
                .background(if (selected) scheme.primaryContainer else scheme.surfaceContainer)
                .clickable { onSelectPreset(preset) }
                .padding(horizontal = 10.dp, vertical = 12.dp)
                .testTag("explore-preset-${preset.wireKey}"),
              verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Text(
                text = preset.label(isZh),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = if (selected) scheme.primary else scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Text(
                text = preset.summary(isZh),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }

      item("modules-title") {
        Text(
          text = if (isZh) "底部标签与功能模块" else "Bottom Tabs & Modules",
          style = MaterialTheme.typography.labelLarge,
          color = scheme.onSurfaceVariant,
          modifier = Modifier.padding(top = 6.dp),
        )
      }

      DisclosureModuleId.entries.forEach { module ->
        val moduleState = disclosure.modules.state(module)
        val enabled = moduleState.unlocked && moduleState.pinnedInNav
        item("module-${module.wireKey}") {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = 56.dp)
              .clip(RoundedCornerShape(XopcDesignTokens.RadiusMd.dp))
              .background(scheme.surfaceContainer)
              .clickable { onToggleModule(module, !enabled) }
              .padding(horizontal = 14.dp, vertical = 10.dp)
              .testTag("explore-module-${module.wireKey}"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            Column(
              modifier = Modifier.weight(1f),
              verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
              Text(
                text = module.title(isZh),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = scheme.onSurface,
              )
              Text(
                text = module.subtitle(isZh),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            }
            Switch(
              checked = enabled,
              onCheckedChange = { onToggleModule(module, it) },
            )
          }
        }
      }

      item("shortcuts-title") {
        Text(
          text = if (isZh) "直达功能与工具" else "Quick Access",
          style = MaterialTheme.typography.labelLarge,
          color = scheme.onSurfaceVariant,
          modifier = Modifier.padding(top = 6.dp),
        )
      }

      item("shortcuts-grid") {
        val entries = listOf(
          (if (isZh) "全部本地应用" else "All Local Apps") to MobileRoute.SpacesHub,
          (if (isZh) "能力中心" else "Capabilities") to MobileRoute.Capabilities(),
          (if (isZh) "自动化" else "Automations") to MobileRoute.Automations,
          (if (isZh) "分享中心" else "Share Center") to MobileRoute.ShareCenter,
          (if (isZh) "关于我" else "About Me") to MobileRoute.AboutYou(),
          (if (isZh) "目标" else "Goals") to MobileRoute.UserGoals,
          (if (isZh) "设置" else "Settings") to MobileRoute.Settings(),
        )
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          entries.forEach { (label, route) ->
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 46.dp)
                .clip(RoundedCornerShape(XopcDesignTokens.RadiusSm.dp))
                .background(scheme.surfaceContainer)
                .clickable {
                  onDismiss()
                  onOpenRoute(route)
                }
                .padding(horizontal = 14.dp, vertical = 10.dp)
                .testTag("explore-shortcut-${route.routeKey}"),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              Text(
                text = "›",
                style = MaterialTheme.typography.titleMedium,
                color = scheme.onSurfaceVariant,
              )
            }
          }
        }
      }

      item("bottom-spacer") {
        Spacer(Modifier.padding(bottom = 12.dp))
      }
    }
  }
}
