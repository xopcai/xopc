package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.SpaceBlueprintImportResponse
import ai.xopc.mobile.gateway.SpaceRemoteBlueprintPreview
import ai.xopc.mobile.gateway.SpaceShareUrlNormalizer
import ai.xopc.mobile.gateway.SpacesAccess
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SpaceRemixImportSheet(
  profile: GatewayProfile,
  spacesAccess: SpacesAccess,
  initialUrl: String = "",
  onImported: (SpaceBlueprintImportResponse) -> Unit,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val scope = rememberCoroutineScope()

  var urlInput by remember(initialUrl) { mutableStateOf(initialUrl) }
  var fetching by remember { mutableStateOf(false) }
  var importing by remember { mutableStateOf(false) }
  var preview by remember { mutableStateOf<SpaceRemoteBlueprintPreview?>(null) }
  var customName by remember { mutableStateOf("") }
  var seedSampleRecords by remember { mutableStateOf(true) }
  var errorMessage by remember { mutableStateOf<String?>(null) }

  fun fetchBlueprint(rawUrl: String) {
    errorMessage = null
    preview = null
    val normalized = runCatching { SpaceShareUrlNormalizer.normalizeBlueprintUrl(rawUrl) }
      .getOrElse { err ->
        errorMessage = err.message ?: "链接格式无效"
        return
      }
    scope.launch {
      fetching = true
      runCatching { spacesAccess.fetchRemoteSpaceBlueprint(profile, normalized) }
        .onSuccess { loaded ->
          preview = loaded
          customName = loaded.name
        }
        .onFailure { err ->
          errorMessage = err.message ?: "解析 Space 蓝图失败"
        }
      fetching = false
    }
  }

  LaunchedEffect(initialUrl) {
    val preset = initialUrl.trim()
    if (preset.isNotEmpty()) fetchBlueprint(preset)
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onClose,
  ) {
    Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
      XopcSheetHeader(
        title = "链接一键 Remix",
        subtitle = "粘贴 *.xopc.space 分享链接克隆到我的 Space",
        closeTag = "space-remix-import-close",
        onClose = onClose,
      )

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .verticalScroll(rememberScrollState())
          .padding(horizontal = XopcDesignTokens.SheetPaddingX)
          .padding(top = 8.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
      ) {
        if (errorMessage != null) {
          XopcInlineBanner(message = errorMessage!!, tone = XopcBannerTone.Danger)
        }

        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text(
            text = "Space 分享链接",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurfaceVariant,
          )
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            OutlinedTextField(
              value = urlInput,
              onValueChange = { urlInput = it },
              placeholder = { Text("https://example.xopc.space") },
              singleLine = true,
              modifier = Modifier.weight(1f),
            )
            Surface(
              shape = themedCorners(XopcDesignTokens.RadiusSm),
              color = scheme.surfaceContainer,
              modifier = Modifier
                .heightIn(min = XopcDesignTokens.ButtonHeightMd)
                .clip(themedCorners(XopcDesignTokens.RadiusSm))
                .clickable(enabled = !fetching && !importing) {
                  val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                  val pasted = cm?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString()?.trim().orEmpty()
                  if (pasted.isNotEmpty()) {
                    urlInput = pasted
                    fetchBlueprint(pasted)
                  }
                },
            ) {
              Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 12.dp)) {
                Text("粘贴", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
              }
            }
          }

          Button(
            onClick = { fetchBlueprint(urlInput) },
            enabled = !fetching && !importing && urlInput.trim().isNotEmpty(),
            modifier = Modifier.fillMaxWidth().heightIn(min = XopcDesignTokens.ButtonHeightMd),
          ) {
            Text(if (fetching) "正在读取脱敏蓝图…" else "解析 Space 蓝图")
          }
        }

        if (fetching) {
          XopcListSkeleton(rows = 2)
        } else {
          preview?.let { bp ->
            Surface(
              shape = themedCorners(XopcDesignTokens.RadiusMd),
              color = scheme.surfaceContainerLow,
            ) {
              Column(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(44.dp)
                      .clip(RoundedCornerShape(12.dp))
                      .background(scheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                  ) {
                    Text(bp.icon ?: "✨", fontSize = 20.sp)
                  }
                  Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(bp.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    Text(bp.slug, style = MaterialTheme.typography.labelSmall, fontFamily = FontFamily.Monospace, color = scheme.onSurfaceVariant)
                  }
                }
                if (bp.description.isNotEmpty()) {
                  Text(bp.description, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                  Text("UI 文件：${bp.uiFileCount} 个", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
                  Text("数据集合：${bp.collectionCount} 个", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
                  Text("已脱敏", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = statusColors.success)
                }
              }
            }

            OutlinedTextField(
              value = customName,
              onValueChange = { customName = it.take(60) },
              label = { Text("克隆后的 Space 名称") },
              singleLine = true,
              modifier = Modifier.fillMaxWidth(),
            )

            Surface(
              shape = themedCorners(XopcDesignTokens.RadiusMd),
              color = scheme.surfaceContainerLow,
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = "预填充示例数据以便立即体验",
                  style = MaterialTheme.typography.bodyMedium,
                  modifier = Modifier.weight(1f),
                )
                XopcSwitch(checked = seedSampleRecords, onCheckedChange = { seedSampleRecords = it })
              }
            }

            Button(
              onClick = {
                scope.launch {
                  importing = true
                  errorMessage = null
                  val cleanedName = customName.trim().ifEmpty { bp.name }
                  runCatching {
                    spacesAccess.importSpaceBlueprint(
                      profile = profile,
                      rawBlueprintJson = bp.rawBlueprintJson,
                      name = cleanedName,
                      seedSampleRecords = seedSampleRecords,
                    )
                  }.onSuccess { imported ->
                    onImported(imported)
                    onClose()
                  }.onFailure { err ->
                    errorMessage = err.message ?: "克隆 Space 失败"
                  }
                  importing = false
                }
              },
              enabled = !importing,
              modifier = Modifier.fillMaxWidth().heightIn(min = XopcDesignTokens.ButtonHeightLg),
            ) {
              Text(if (importing) "正在克隆…" else "克隆并打开 Space")
            }
          }
        }

        Spacer(Modifier.height(4.dp))
      }
    }
  }
}
