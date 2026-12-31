package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BrowserInputFieldDefinition
import ai.xopc.mobile.gateway.BrowserInputFormStartData
import ai.xopc.mobile.gateway.BrowserInputFormView
import ai.xopc.mobile.gateway.BrowserInputGenericCredentialOption
import ai.xopc.mobile.gateway.BrowserInputSavedAccountOption
import ai.xopc.mobile.gateway.BrowserInputSelectionChoice
import ai.xopc.mobile.gateway.BrowserInputSelectionOption
import ai.xopc.mobile.gateway.BrowserInputStageResponse
import ai.xopc.mobile.gateway.BrowserInputSubmitPayload
import ai.xopc.mobile.gateway.BrowserInputSubmitResponse
import ai.xopc.mobile.gateway.BrowserInteractionApiException
import ai.xopc.mobile.gateway.BrowserTakeoverView
import ai.xopc.mobile.gateway.validateBrowserInputFieldValue
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal interface BrowserInteractionActions {
  suspend fun peekInputForm(formId: String): BrowserInputFormStartData
  suspend fun startInputForm(formId: String): BrowserInputFormStartData
  suspend fun stageInputFormPage(
    formId: String,
    pageId: String,
    values: Map<String, String>,
    saveToVault: Boolean,
  ): BrowserInputStageResponse
  suspend fun submitInputForm(
    formId: String,
    payload: BrowserInputSubmitPayload,
    idempotencyKey: String = UUID.randomUUID().toString(),
  ): BrowserInputSubmitResponse
  suspend fun openTakeover(
    assistanceId: String,
    conversationId: String,
    autoAcquireControl: Boolean = false,
  ): BrowserTakeoverView
  suspend fun dismissTakeover(
    assistanceId: String,
    conversationId: String,
    clientId: String? = null,
  ): BrowserTakeoverView?
  suspend fun completeTakeover(
    assistanceId: String,
    conversationId: String,
    clientId: String? = null,
  ): BrowserTakeoverView
  fun refreshInteractions()
}

internal val LocalBrowserInteractionActions =
  staticCompositionLocalOf<BrowserInteractionActions?> { null }

private sealed interface BrowserInputSheetSession {
  data class DirectForm(val data: BrowserInputFormStartData) : BrowserInputSheetSession
  data class StagePage(
    val data: BrowserInputFormStartData,
    val pageId: String,
    val pageTitle: String,
  ) : BrowserInputSheetSession
  data class BindCredential(
    val credential: BrowserInputGenericCredentialOption,
  ) : BrowserInputSheetSession
}

private fun formatBrowserInteractionError(err: Throwable): String {
  if (err is BrowserInteractionApiException) {
    when (err.serverCode) {
      "STALE_REF", "FORM_EXPIRED", "FORM_STALE", "FORM_CLOSED" ->
        return "页面已变化或表单已过期，请让助手重试。"
      "VAULT_REVISION_CONFLICT", "SAVED_ACCOUNT_UNAVAILABLE", "SAVED_DETAIL_UNAVAILABLE" ->
        return "保险箱中的条目已更新，请重新选择。"
    }
    if (err.message?.isNotBlank() == true) return err.message!!
  }
  return err.message?.takeIf(String::isNotBlank) ?: "操作失败，请稍后重试。"
}

private fun isVaultConflictError(err: Throwable): Boolean {
  val apiErr = err as? BrowserInteractionApiException ?: return false
  return apiErr.serverCode in setOf(
    "VAULT_REVISION_CONFLICT",
    "SAVED_ACCOUNT_UNAVAILABLE",
    "SAVED_DETAIL_UNAVAILABLE",
  )
}

private fun localizedFieldValidationMessage(code: String?, fallback: String?): String = when (code) {
  "required" -> "请填写此项。"
  "invalid_email" -> "请输入有效的电子邮箱地址。"
  "invalid_date" -> "请输入有效的日期 (YYYY-MM-DD)。"
  "invalid_choice" -> "请从可选项中选择。"
  "value_too_long" -> "输入内容超出长度限制。"
  else -> fallback ?: "输入格式无效。"
}

private fun keyboardTypeForField(field: BrowserInputFieldDefinition): KeyboardType = when (field.keyboard) {
  "number" -> KeyboardType.Number
  "phone" -> KeyboardType.Phone
  "email" -> KeyboardType.Email
  "url" -> KeyboardType.Uri
  else -> when (field.purpose) {
    "password", "new_password" -> KeyboardType.Password
    "otp" -> KeyboardType.Number
    "phone" -> KeyboardType.Phone
    "email" -> KeyboardType.Email
    else -> KeyboardType.Text
  }
}

@Composable
internal fun BrowserInputCard(
  form: BrowserInputFormView,
  modifier: Modifier = Modifier,
) {
  val actions = LocalBrowserInteractionActions.current
  val statusColors = LocalStatusColors.current
  val chatColors = LocalChatColors.current
  val scope = rememberCoroutineScope()

  var peekData by remember(form.formId) { mutableStateOf<BrowserInputFormStartData?>(null) }
  var peekRefreshNonce by remember(form.formId) { mutableIntStateOf(0) }
  var peeking by remember(form.formId) { mutableStateOf(false) }
  var starting by remember(form.formId) { mutableStateOf(false) }
  var submittingId by remember(form.formId) { mutableStateOf<String?>(null) }
  var errorText by remember(form.formId) { mutableStateOf<String?>(null) }
  var activeSheet by remember(form.formId) { mutableStateOf<BrowserInputSheetSession?>(null) }

  // Multi-page personal_info selection state.
  var pageIndex by remember(form.formId) { mutableIntStateOf(0) }
  var selectedByPage by remember(form.formId) { mutableStateOf<Map<String, String>>(emptyMap()) }
  var stagedByPage by remember(form.formId) { mutableStateOf<Map<String, BrowserInputSelectionOption>>(emptyMap()) }

  LaunchedEffect(form.status) {
    if (!form.isInit) activeSheet = null
  }

  LaunchedEffect(form.formId, form.mode, form.isInit, actions, peekRefreshNonce) {
    if (!form.isInit || form.mode != "selection" || actions == null) return@LaunchedEffect
    peeking = true
    if (peekRefreshNonce == 0) errorText = null
    try {
      val data = actions.peekInputForm(form.formId)
      peekData = data
      if (data.selectionPages.isNotEmpty()) {
        val validIdsByPage = data.selectionPages.associate { page ->
          val validIds = buildSet {
            page.options.forEach { add(it.optionId) }
            page.staged?.let { add(it.optionId) }
            stagedByPage[page.pageId]?.let { add(it.optionId) }
          }
          page.pageId to validIds
        }
        val updated = selectedByPage
          .filter { (pid, optionId) -> validIdsByPage[pid]?.contains(optionId) == true }
          .toMutableMap()
        data.selectionPages.forEach { page ->
          if (!updated.containsKey(page.pageId) && page.staged != null) {
            updated[page.pageId] = page.staged.optionId
          }
        }
        selectedByPage = updated
      }
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (err: Exception) {
      val apiErr = err as? BrowserInteractionApiException
      if (apiErr?.serverCode == "FORM_EXPIRED" || apiErr?.status == 409 || apiErr?.status == 410) {
        actions.refreshInteractions()
      } else {
        errorText = formatBrowserInteractionError(err)
      }
    } finally {
      peeking = false
    }
  }

  fun openDirectForm() {
    if (actions == null || !form.isInit || starting) return
    starting = true
    errorText = null
    scope.launch {
      try {
        val data = actions.startInputForm(form.formId)
        activeSheet = BrowserInputSheetSession.DirectForm(data)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (err: Exception) {
        errorText = formatBrowserInteractionError(err)
      } finally {
        starting = false
      }
    }
  }

  fun openStagePage(pageId: String, pageTitle: String) {
    if (actions == null || !form.isInit || starting) return
    starting = true
    errorText = null
    scope.launch {
      try {
        val data = actions.startInputForm(form.formId)
        activeSheet = BrowserInputSheetSession.StagePage(data, pageId, pageTitle)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (err: Exception) {
        errorText = formatBrowserInteractionError(err)
      } finally {
        starting = false
      }
    }
  }

  fun selectSavedAccount(account: BrowserInputSavedAccountOption) {
    if (actions == null || !form.isInit || submittingId != null) return
    submittingId = account.itemId
    errorText = null
    scope.launch {
      try {
        val isTotp = peekData?.fields?.size == 1 && peekData?.fields?.firstOrNull()?.purpose == "otp"
        actions.submitInputForm(
          formId = form.formId,
          payload = BrowserInputSubmitPayload.Saved(
            itemId = account.itemId,
            expectedRevision = account.revision,
            isTotp = isTotp,
          ),
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (err: Exception) {
        errorText = formatBrowserInteractionError(err)
        if (isVaultConflictError(err)) {
          peekRefreshNonce++
        }
      } finally {
        submittingId = null
      }
    }
  }

  // Render active secure bottom sheet if open.
  when (val sheet = activeSheet) {
    is BrowserInputSheetSession.DirectForm -> {
      if (actions != null) {
        BrowserInputFormSheet(
          formId = form.formId,
          data = sheet.data,
          stagePageId = null,
          stagePageTitle = null,
          actions = actions,
          onStaged = null,
          onClose = { activeSheet = null },
        )
      }
    }
    is BrowserInputSheetSession.StagePage -> {
      if (actions != null) {
        BrowserInputFormSheet(
          formId = form.formId,
          data = sheet.data,
          stagePageId = sheet.pageId,
          stagePageTitle = sheet.pageTitle,
          actions = actions,
          onStaged = { res ->
            val opt = BrowserInputSelectionOption(
              optionId = res.optionId,
              hint = res.hint,
              staged = true,
            )
            stagedByPage = stagedByPage + (res.pageId to opt)
            selectedByPage = selectedByPage + (res.pageId to res.optionId)
          },
          onClose = { activeSheet = null },
        )
      }
    }
    is BrowserInputSheetSession.BindCredential -> {
      if (actions != null) {
        BrowserBindCredentialSheet(
          formId = form.formId,
          siteHost = form.siteHost,
          credential = sheet.credential,
          actions = actions,
          onVaultConflict = { message ->
            errorText = message
            activeSheet = null
            peekRefreshNonce++
          },
          onClose = { activeSheet = null },
        )
      }
    }
    null -> Unit
  }

  // Terminal states (filled / expired / invalid): compact single-row pill.
  if (form.isFilled || form.isExpired) {
    val summaryText = form.pickedSummary
      .mapNotNull { it.hint.takeIf(String::isNotBlank) }
      .joinToString(" · ")
      .ifBlank { form.siteHost }
    Surface(
      shape = CircleShape,
      color = if (form.isFilled) chatColors.card else MaterialTheme.colorScheme.surfaceContainerLow,
      border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)),
      modifier = modifier
        .fillMaxWidth()
        .alpha(if (form.isExpired) 0.78f else 1f)
        .testTag("browser-input-card-${form.formId}"),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 8.dp, top = 7.dp, bottom = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box(
          modifier = Modifier
            .size(28.dp)
            .background(
              if (form.isFilled) statusColors.success.copy(alpha = 0.14f)
              else MaterialTheme.colorScheme.surfaceContainerHighest,
              CircleShape,
            ),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(
              when {
                form.isFilled -> R.drawable.action_check_circle
                form.isCredential -> R.drawable.more_connections
                else -> R.drawable.more_profile
              },
            ),
            contentDescription = null,
            tint = if (form.isFilled) statusColors.success else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(16.dp),
          )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
          Text(
            text = form.title,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (summaryText.isNotBlank()) {
            Text(
              text = summaryText,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        Surface(
          shape = CircleShape,
          color = if (form.isFilled) statusColors.success.copy(alpha = 0.12f)
          else MaterialTheme.colorScheme.surfaceContainerHighest,
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Icon(
              painter = painterResource(
                if (form.isFilled) R.drawable.action_check_circle else R.drawable.action_clock,
              ),
              contentDescription = null,
              tint = if (form.isFilled) statusColors.success else MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.size(13.dp),
            )
            Text(
              text = if (form.isFilled) "已填写" else "已失效",
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = if (form.isFilled) statusColors.success else MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
            )
          }
        }
      }
    }
    return
  }

  // Active form mode: compact single-row pill + "去填写" button.
  if (form.mode == "form") {
    Column(modifier = modifier.fillMaxWidth().testTag("browser-input-card-${form.formId}")) {
      Surface(
        shape = CircleShape,
        color = chatColors.card,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Box(
            modifier = Modifier
              .size(28.dp)
              .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), CircleShape),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(
                if (form.isCredential) R.drawable.more_connections else R.drawable.more_profile,
              ),
              contentDescription = null,
              tint = MaterialTheme.colorScheme.primary,
              modifier = Modifier.size(16.dp),
            )
          }
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
              text = form.title,
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Text(
              text = form.siteHost,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          Button(
            onClick = { openDirectForm() },
            enabled = actions != null && !starting,
            shape = CircleShape,
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            modifier = Modifier.height(32.dp).testTag("browser-input-open-form-${form.formId}"),
          ) {
            if (starting) {
              CircularProgressIndicator(
                modifier = Modifier.size(14.dp),
                strokeWidth = 2.dp,
                color = MaterialTheme.colorScheme.onPrimary,
              )
              Spacer(Modifier.width(6.dp))
            }
            Text("去填写", style = MaterialTheme.typography.labelMedium, maxLines = 1)
          }
        }
      }
      form.message?.takeIf(String::isNotBlank)?.let { msg ->
        Text(
          text = msg,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(start = 12.dp, top = 4.dp),
        )
      }
      errorText?.let { err ->
        Text(
          text = err,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.padding(start = 12.dp, top = 4.dp),
        )
      }
    }
    return
  }

  // Active selection mode (Vault matches available): inline numbered selection card.
  val savedAccounts = peekData?.savedAccounts.orEmpty()
  val vaultCredentials = peekData?.vaultCredentials.orEmpty()
  val selectionPages = peekData?.selectionPages.orEmpty()
  val safePageIndex = pageIndex.coerceIn(0, (selectionPages.size - 1).coerceAtLeast(0))
  val activePage = selectionPages.getOrNull(safePageIndex)
  val requiredPageIds = remember(selectionPages, peekData?.fields) {
    selectionPages
      .filter { page ->
        val isRequired = peekData?.fields?.any { it.key in page.fieldKeys && it.required } != false
        isRequired
      }
      .mapTo(HashSet()) { it.pageId }
  }
  val activePageRequired = activePage != null && activePage.pageId in requiredPageIds
  val activePageSelected = activePage != null && selectedByPage.containsKey(activePage.pageId)
  val selectedCount = selectionPages.count { selectedByPage.containsKey(it.pageId) }
  val allRequiredPagesSelected = requiredPageIds.all { selectedByPage.containsKey(it) }
  val canSubmitSelections =
    selectionPages.isNotEmpty() && allRequiredPagesSelected && selectedByPage.isNotEmpty() && selectedCount > 0

  fun submitSelections() {
    if (actions == null || !form.isInit || submittingId != null || !canSubmitSelections) return
    val choices = selectionPages.mapNotNull { page ->
      selectedByPage[page.pageId]?.let { optionId ->
        BrowserInputSelectionChoice(pageId = page.pageId, optionId = optionId)
      }
    }
    if (choices.isEmpty()) return
    submittingId = "selections"
    errorText = null
    scope.launch {
      try {
        actions.submitInputForm(
          formId = form.formId,
          payload = BrowserInputSubmitPayload.Selections(choices),
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (err: Exception) {
        errorText = formatBrowserInteractionError(err)
        if (isVaultConflictError(err)) {
          peekRefreshNonce++
        }
      } finally {
        submittingId = null
      }
    }
  }

  Surface(
    shape = themedCorners(16),
    color = chatColors.card,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    modifier = modifier.fillMaxWidth().testTag("browser-input-card-${form.formId}"),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box(
          modifier = Modifier
            .size(30.dp)
            .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), CircleShape),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(
              if (form.isCredential) R.drawable.more_connections else R.drawable.more_profile,
            ),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(16.dp),
          )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
          Text(
            text = form.title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            text = form.siteHost,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        if (!form.isCredential && selectionPages.size > 1) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(
              onClick = { pageIndex = (safePageIndex - 1).coerceAtLeast(0) },
              enabled = safePageIndex > 0,
              modifier = Modifier.size(28.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_chevron_left),
                contentDescription = "上一项",
                modifier = Modifier.size(16.dp),
              )
            }
            Text(
              text = "${safePageIndex + 1} / ${selectionPages.size}",
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            IconButton(
              onClick = { pageIndex = (safePageIndex + 1).coerceAtMost(selectionPages.size - 1) },
              enabled = safePageIndex < selectionPages.size - 1,
              modifier = Modifier.size(28.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_chevron_right),
                contentDescription = "下一项",
                modifier = Modifier.size(16.dp),
              )
            }
          }
        }
      }

      if (peeking && peekData == null) {
        XopcListSkeleton(rows = 2)
      } else if (form.isCredential) {
        peekData?.savedAccountsPrompt?.takeIf(String::isNotBlank)?.let { prompt ->
          Text(
            text = prompt,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        if (savedAccounts.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            savedAccounts.forEachIndexed { idx, account ->
              val busy = submittingId == account.itemId
              Surface(
                onClick = { selectSavedAccount(account) },
                enabled = actions != null && submittingId == null,
                shape = themedCorners(12),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
                modifier = Modifier.fillMaxWidth().testTag("browser-input-saved-${account.itemId}"),
              ) {
                Row(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(22.dp)
                      .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape),
                    contentAlignment = Alignment.Center,
                  ) {
                    Text(
                      text = "${idx + 1}",
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Row(
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      Text(
                        text = account.label,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                      )
                      if (account.hasTotp) {
                        Surface(
                          shape = CircleShape,
                          color = MaterialTheme.colorScheme.primary.copy(alpha = 0.12f),
                        ) {
                          Text(
                            text = "2FA",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                          )
                        }
                      }
                    }
                    Text(
                      text = account.hint,
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                  if (busy) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                  } else {
                    Text(
                      text = "填入",
                      style = MaterialTheme.typography.labelMedium,
                      fontWeight = FontWeight.Medium,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                }
              }
            }
          }
        }

        if (vaultCredentials.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              text = "从保险箱选择（需确认绑定当前网站）",
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            vaultCredentials.forEachIndexed { idx, cred ->
              val metaLine = listOfNotNull(cred.accountHint, cred.website, cred.owner)
                .filter(String::isNotBlank)
                .joinToString(" · ")
              Surface(
                onClick = { activeSheet = BrowserInputSheetSession.BindCredential(cred) },
                enabled = actions != null && submittingId == null,
                shape = themedCorners(12),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
                modifier = Modifier.fillMaxWidth().testTag("browser-input-cred-${cred.itemId}"),
              ) {
                Row(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(22.dp)
                      .background(MaterialTheme.colorScheme.surface, CircleShape),
                    contentAlignment = Alignment.Center,
                  ) {
                    Text(
                      text = "${savedAccounts.size + idx + 1}",
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Row(
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      Text(
                        text = cred.title,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                      )
                      if (cred.hasTotp) {
                        Surface(
                          shape = CircleShape,
                          color = MaterialTheme.colorScheme.primary.copy(alpha = 0.12f),
                        ) {
                          Text(
                            text = "2FA",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                          )
                        }
                      }
                    }
                    if (metaLine.isNotBlank()) {
                      Text(
                        text = metaLine,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                  }
                  Text(
                    text = "确认绑定",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
              }
            }
          }
        }

        OutlinedButton(
          onClick = { openDirectForm() },
          enabled = actions != null && !starting && submittingId == null,
          shape = themedCorners(12),
          modifier = Modifier.fillMaxWidth().testTag("browser-input-other-account"),
        ) {
          Icon(
            painter = painterResource(R.drawable.action_add),
            contentDescription = null,
            modifier = Modifier.size(16.dp),
          )
          Spacer(Modifier.width(6.dp))
          Text("使用其他账号登录", style = MaterialTheme.typography.labelLarge)
        }
      } else if (activePage != null) {
        Text(
          text = activePage.prompt,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val combinedOptions = buildList {
          addAll(activePage.options)
          val staged = stagedByPage[activePage.pageId] ?: activePage.staged
          if (staged != null && none { it.optionId == staged.optionId }) {
            add(staged)
          }
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          combinedOptions.forEachIndexed { idx, option ->
            val selected = selectedByPage[activePage.pageId] == option.optionId
            Surface(
              onClick = {
                selectedByPage = if (selected && !activePageRequired) {
                  selectedByPage - activePage.pageId
                } else {
                  selectedByPage + (activePage.pageId to option.optionId)
                }
              },
              enabled = submittingId == null,
              shape = themedCorners(12),
              color = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.08f)
              else MaterialTheme.colorScheme.surface,
              border = BorderStroke(
                width = 1.dp,
                color = if (selected) MaterialTheme.colorScheme.primary
                else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
              ),
              modifier = Modifier.fillMaxWidth().testTag("browser-input-option-${option.optionId}"),
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Box(
                  modifier = Modifier
                    .size(22.dp)
                    .background(
                      if (selected) MaterialTheme.colorScheme.primary
                      else MaterialTheme.colorScheme.surfaceContainerHighest,
                      CircleShape,
                    ),
                  contentAlignment = Alignment.Center,
                ) {
                  if (selected) {
                    Icon(
                      painter = painterResource(R.drawable.action_check),
                      contentDescription = null,
                      tint = MaterialTheme.colorScheme.onPrimary,
                      modifier = Modifier.size(13.dp),
                    )
                  } else {
                    Text(
                      text = "${idx + 1}",
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                  Text(
                    text = option.hint,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                  )
                  val detailText = option.detail?.takeIf(String::isNotBlank)
                    ?: if (option.staged) "本次临时填写" else null
                  if (detailText != null) {
                    Text(
                      text = detailText,
                      style = MaterialTheme.typography.bodySmall,
                      color = if (option.staged) MaterialTheme.colorScheme.primary
                      else MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }
          }
        }

        if (activePage.purpose != "choice") {
          OutlinedButton(
            onClick = { openStagePage(activePage.pageId, activePage.prompt) },
            enabled = actions != null && !starting && submittingId == null,
            shape = themedCorners(12),
            modifier = Modifier.fillMaxWidth().testTag("browser-input-stage-other-${activePage.pageId}"),
          ) {
            Icon(
              painter = painterResource(R.drawable.action_add),
              contentDescription = null,
              modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(activePage.otherLabel, style = MaterialTheme.typography.labelLarge)
          }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(
            text = "已选 $selectedCount / ${selectionPages.size}",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          if (safePageIndex < selectionPages.size - 1) {
            Button(
              onClick = { pageIndex = (safePageIndex + 1).coerceAtMost(selectionPages.size - 1) },
              enabled = activePageSelected || !activePageRequired,
              shape = CircleShape,
              contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp),
              modifier = Modifier.height(34.dp),
            ) {
              Text(
                text = if (!activePageSelected && !activePageRequired) "跳过" else "下一个",
                style = MaterialTheme.typography.labelMedium,
              )
            }
          } else {
            Button(
              onClick = { submitSelections() },
              enabled = actions != null && canSubmitSelections && submittingId == null,
              shape = CircleShape,
              contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp),
              modifier = Modifier.height(34.dp).testTag("browser-input-submit-selections"),
            ) {
              if (submittingId == "selections") {
                CircularProgressIndicator(
                  modifier = Modifier.size(14.dp),
                  strokeWidth = 2.dp,
                  color = MaterialTheme.colorScheme.onPrimary,
                )
                Spacer(Modifier.width(6.dp))
              }
              Text("提交并填入", style = MaterialTheme.typography.labelMedium)
            }
          }
        }
      } else {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
          Button(
            onClick = { openDirectForm() },
            enabled = actions != null && !starting,
            shape = CircleShape,
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp),
            modifier = Modifier.height(34.dp),
          ) {
            Text("去填写", style = MaterialTheme.typography.labelMedium)
          }
        }
      }

      errorText?.let { err ->
        Text(
          text = err,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun BrowserInputFormSheet(
  formId: String,
  data: BrowserInputFormStartData,
  stagePageId: String?,
  stagePageTitle: String?,
  actions: BrowserInteractionActions,
  onStaged: ((BrowserInputStageResponse) -> Unit)?,
  onClose: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  val visibleFields = remember(data, stagePageId) {
    if (stagePageId == null) {
      data.fields
    } else {
      val page = data.selectionPages.firstOrNull { it.pageId == stagePageId }
      if (page == null) data.fields
      else {
        val keys = page.fieldKeys.toSet()
        data.fields.filter { it.key in keys }
      }
    }
  }

  // Volatile memory only (never rememberSaveable) — wiped on close and after submission.
  var values by remember(formId, stagePageId) {
    mutableStateOf(
      visibleFields.associate { field -> field.key to (field.prefill.orEmpty()) },
    )
  }
  var revealedKeys by remember(formId, stagePageId) { mutableStateOf<Set<String>>(emptySet()) }
  var fieldErrors by remember(formId, stagePageId) { mutableStateOf<Map<String, String>>(emptyMap()) }
  var saveToVault by remember(formId, stagePageId) {
    mutableStateOf(data.saveOffered && !data.sensitiveOrigin)
  }
  var submitting by remember(formId, stagePageId) { mutableStateOf(false) }
  var formError by remember(formId, stagePageId) { mutableStateOf<String?>(null) }
  var attemptIdempotencyKey by remember(formId, stagePageId) { mutableStateOf<String?>(null) }

  SecureWindowEffect(active = true)

  DisposableEffect(formId, stagePageId) {
    onDispose {
      values = emptyMap()
      revealedKeys = emptySet()
      attemptIdempotencyKey = null
    }
  }

  fun updateValue(key: String, next: String) {
    values = values + (key to next)
    attemptIdempotencyKey = null
    if (fieldErrors.containsKey(key)) {
      fieldErrors = fieldErrors - key
    }
  }

  fun handleSubmit() {
    if (submitting) return
    formError = null
    val nextErrors = linkedMapOf<String, String>()
    for (field in visibleFields) {
      val check = validateBrowserInputFieldValue(field, values[field.key].orEmpty())
      if (!check.ok) {
        nextErrors[field.key] = localizedFieldValidationMessage(check.code, check.message)
      }
    }
    if (nextErrors.isNotEmpty()) {
      fieldErrors = nextErrors
      return
    }

    val snapshot = values.toMap()
    val saveFlag = data.saveOffered && saveToVault
    submitting = true
    scope.launch {
      try {
        if (stagePageId != null) {
          val staged = actions.stageInputFormPage(
            formId = formId,
            pageId = stagePageId,
            values = snapshot,
            saveToVault = saveFlag,
          )
          values = emptyMap()
          revealedKeys = emptySet()
          onStaged?.invoke(staged)
          onClose()
        } else {
          val key = attemptIdempotencyKey ?: UUID.randomUUID().toString().also { attemptIdempotencyKey = it }
          actions.submitInputForm(
            formId = formId,
            payload = BrowserInputSubmitPayload.Direct(
              values = snapshot,
              saveToVault = saveFlag,
            ),
            idempotencyKey = key,
          )
          values = emptyMap()
          revealedKeys = emptySet()
          attemptIdempotencyKey = null
          onClose()
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (err: Exception) {
        val apiErr = err as? BrowserInteractionApiException
        if (apiErr?.fieldKey != null) {
          fieldErrors = fieldErrors + (apiErr.fieldKey to apiErr.message.orEmpty().ifBlank { "输入无效" })
        } else {
          formError = formatBrowserInteractionError(err)
        }
      } finally {
        submitting = false
      }
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    sheetState = rememberModalBottomSheetState(
      skipPartiallyExpanded = true,
      confirmValueChange = { !submitting },
    ),
    sheetGesturesEnabled = !submitting,
    onDismissRequest = {
      if (!submitting) {
        values = emptyMap()
        revealedKeys = emptySet()
        onClose()
      }
    },
  ) {
    // Also secure the bottom sheet's own Dialog window on Android.
    SecureWindowEffect(active = true)

    Column(
      modifier = Modifier
        .fillMaxWidth()
        .imePadding()
        .padding(horizontal = 18.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = stagePageTitle ?: data.title,
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
          text = data.siteHost,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }

      Surface(
        shape = themedCorners(12),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Text(
          text = "内容将直接安全填入 ${data.siteHost}，不会进入模型上下文或聊天记录。",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
        )
      }

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        visibleFields.forEachIndexed { idx, field ->
          val currentVal = values[field.key].orEmpty()
          val fieldErr = fieldErrors[field.key]
          val isSecret = field.control == "secret"
          val revealed = field.key in revealedKeys
          val isLast = idx == visibleFields.lastIndex

          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (field.control == "choice" && field.options.isNotEmpty()) {
              Text(
                text = if (field.required) "${field.label} *" else field.label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
              )
              FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                field.options.forEach { opt ->
                  FilterChip(
                    selected = currentVal == opt,
                    onClick = { updateValue(field.key, opt) },
                    label = { Text(opt) },
                  )
                }
              }
              if (fieldErr != null) {
                Text(
                  text = fieldErr,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.error,
                )
              }
            } else {
              OutlinedTextField(
                value = currentVal,
                onValueChange = { next ->
                  val maxLen = field.maxLength ?: 4096
                  if (next.length <= maxLen) updateValue(field.key, next)
                },
                label = { Text(if (field.required) "${field.label} *" else field.label) },
                placeholder = if (field.control == "date") {
                  { Text("YYYY-MM-DD") }
                } else null,
                singleLine = field.purpose != "address",
                isError = fieldErr != null,
                supportingText = fieldErr?.let { err -> { Text(err) } },
                visualTransformation = if (isSecret && !revealed) {
                  PasswordVisualTransformation()
                } else {
                  VisualTransformation.None
                },
                keyboardOptions = KeyboardOptions(
                  keyboardType = keyboardTypeForField(field),
                  imeAction = if (isLast) ImeAction.Done else ImeAction.Next,
                ),
                trailingIcon = if (isSecret) {
                  {
                    IconButton(
                      onClick = {
                        revealedKeys = if (revealed) revealedKeys - field.key else revealedKeys + field.key
                      },
                    ) {
                      Icon(
                        painter = painterResource(R.drawable.action_eye),
                        contentDescription = if (revealed) "隐藏密码" else "显示密码",
                        tint = if (revealed) MaterialTheme.colorScheme.primary
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(18.dp),
                      )
                    }
                  }
                } else null,
                modifier = Modifier.fillMaxWidth().testTag("browser-input-field-${field.key}"),
              )
            }
          }
        }

        if (data.saveOffered) {
          Surface(
            shape = themedCorners(12),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier
              .fillMaxWidth()
              .clip(themedCorners(12))
              .clickable(enabled = !submitting) {
                saveToVault = !saveToVault
                attemptIdempotencyKey = null
              },
          ) {
            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Checkbox(
                checked = saveToVault,
                onCheckedChange = {
                  saveToVault = it
                  attemptIdempotencyKey = null
                },
                enabled = !submitting,
              )
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                  text = "加密保存到保险箱，下次可一键选用",
                  style = MaterialTheme.typography.bodySmall,
                  fontWeight = FontWeight.Medium,
                  color = MaterialTheme.colorScheme.onSurface,
                )
                if (data.sensitiveOrigin) {
                  Text(
                    text = "敏感/金融站点仅限人工确认填入。",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
              }
            }
          }
        }
      }

      formError?.let { err ->
        Text(
          text = err,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
      }

      Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        TextButton(
          onClick = {
            values = emptyMap()
            revealedKeys = emptySet()
            onClose()
          },
          enabled = !submitting,
          modifier = Modifier.weight(1f),
        ) {
          Text("取消")
        }
        Button(
          onClick = { handleSubmit() },
          enabled = !submitting,
          modifier = Modifier.weight(1.4f).testTag("browser-input-sheet-submit"),
        ) {
          if (submitting) {
            CircularProgressIndicator(
              modifier = Modifier.size(16.dp),
              strokeWidth = 2.dp,
              color = MaterialTheme.colorScheme.onPrimary,
            )
            Spacer(Modifier.width(6.dp))
          }
          Text(if (stagePageId != null) "确认此项" else "填入并继续")
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BrowserBindCredentialSheet(
  formId: String,
  siteHost: String,
  credential: BrowserInputGenericCredentialOption,
  actions: BrowserInteractionActions,
  onVaultConflict: (String) -> Unit,
  onClose: () -> Unit,
) {
  val attention = LocalAttentionColors.current
  val scope = rememberCoroutineScope()
  var submitting by remember(formId, credential.itemId) { mutableStateOf(false) }
  var errorText by remember(formId, credential.itemId) { mutableStateOf<String?>(null) }

  SecureWindowEffect(active = true)

  XopcBottomSheet(
    preset = XopcSheetPreset.Compact,
    sheetState = rememberModalBottomSheetState(
      skipPartiallyExpanded = true,
      confirmValueChange = { !submitting },
    ),
    sheetGesturesEnabled = !submitting,
    onDismissRequest = { if (!submitting) onClose() },
  ) {
    // Also secure the bottom sheet's own Dialog window on Android.
    SecureWindowEffect(active = true)

    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 18.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = "确认绑定保险箱账号",
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
          text = siteHost,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }

      Surface(
        shape = themedCorners(12),
        color = attention.fill,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.fillMaxWidth().padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            text = "请核对当前网站域名以防钓鱼",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = attention.foreground,
          )
          Text(
            text = "确认后，将把保险箱中的「${credential.title}」绑定至 $siteHost 并直接填入当前页面。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
      }

      Surface(
        shape = themedCorners(12),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.fillMaxWidth().padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          BindDetailRow("目标网站", siteHost, monospace = true)
          BindDetailRow("保险箱条目", credential.title)
          credential.accountHint?.takeIf(String::isNotBlank)?.let {
            BindDetailRow("账号", it)
          }
          credential.website?.takeIf(String::isNotBlank)?.let {
            BindDetailRow("登记网址", it)
          }
        }
      }

      errorText?.let { err ->
        Text(
          text = err,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
        )
      }

      Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        TextButton(
          onClick = onClose,
          enabled = !submitting,
          modifier = Modifier.weight(1f),
        ) {
          Text("取消")
        }
        Button(
          onClick = {
            if (submitting) return@Button
            submitting = true
            errorText = null
            scope.launch {
              try {
                actions.submitInputForm(
                  formId = formId,
                  payload = BrowserInputSubmitPayload.BindCredential(
                    credentialId = credential.itemId,
                    expectedRevision = credential.revision,
                  ),
                )
                onClose()
              } catch (cancelled: CancellationException) {
                throw cancelled
              } catch (err: Exception) {
                val formatted = formatBrowserInteractionError(err)
                if (isVaultConflictError(err)) {
                  onVaultConflict(formatted)
                } else {
                  errorText = formatted
                }
              } finally {
                submitting = false
              }
            }
          },
          enabled = !submitting,
          modifier = Modifier.weight(1.4f).testTag("browser-input-bind-confirm"),
        ) {
          if (submitting) {
            CircularProgressIndicator(
              modifier = Modifier.size(16.dp),
              strokeWidth = 2.dp,
              color = MaterialTheme.colorScheme.onPrimary,
            )
            Spacer(Modifier.width(6.dp))
          }
          Text("确认绑定并填入")
        }
      }
    }
  }
}

@Composable
private fun BindDetailRow(label: String, value: String, monospace: Boolean = false) {
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodySmall,
      fontWeight = FontWeight.Medium,
      fontFamily = if (monospace) FontFamily.Monospace else FontFamily.Default,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
internal fun BrowserTakeoverCard(
  takeover: BrowserTakeoverView,
  modifier: Modifier = Modifier,
) {
  val actions = LocalBrowserInteractionActions.current
  val openTakeoverWorkbench = LocalBrowserPreviewTakeover.current
  val pushTakeoverWorkbench = LocalBrowserPreviewPushTakeover.current
  val refreshPreview = LocalBrowserPreviewRefresh.current
  val attention = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val chatColors = LocalChatColors.current
  val scope = rememberCoroutineScope()

  var opening by remember(takeover.assistanceId) { mutableStateOf(false) }
  var errorText by remember(takeover.assistanceId) { mutableStateOf<String?>(null) }

  val actionLabel = when {
    takeover.isActive -> "接管中"
    takeover.isInProgress -> if (takeover.isPayment) "继续支付" else "继续接管"
    else -> if (takeover.isPayment) "去支付" else "去接管"
  }

  val iconRes = when {
    takeover.phase == "completed" -> R.drawable.action_check_circle
    takeover.kind == "payment" -> R.drawable.action_bolt
    takeover.kind == "captcha" -> R.drawable.ic_info_circle
    takeover.kind == "login" -> R.drawable.more_connections
    else -> R.drawable.action_browser_preview
  }

  val badgeContainer = when {
    takeover.phase == "completed" -> statusColors.success.copy(alpha = 0.14f)
    takeover.phase == "expired" -> MaterialTheme.colorScheme.surfaceContainerHighest
    takeover.isPayment -> attention.fill
    else -> MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)
  }
  val badgeTint = when {
    takeover.phase == "completed" -> statusColors.success
    takeover.phase == "expired" -> MaterialTheme.colorScheme.onSurfaceVariant
    takeover.isPayment -> attention.foreground
    else -> MaterialTheme.colorScheme.primary
  }

  fun handleOpen() {
    if (actions == null || takeover.isTerminal || opening) return
    opening = true
    errorText = null
    scope.launch {
      try {
        actions.openTakeover(
          assistanceId = takeover.assistanceId,
          conversationId = takeover.conversationId,
          autoAcquireControl = false,
        )
        if (openTakeoverWorkbench != null) {
          openTakeoverWorkbench.invoke()
        } else {
          refreshPreview(takeover.conversationId)
          pushTakeoverWorkbench(takeover.conversationId, null)
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (err: Exception) {
        errorText = formatBrowserInteractionError(err)
      } finally {
        opening = false
      }
    }
  }

  Column(modifier = modifier.fillMaxWidth().testTag("browser-takeover-card-${takeover.assistanceId}")) {
    Surface(
      shape = CircleShape,
      color = when (takeover.phase) {
        "expired" -> MaterialTheme.colorScheme.surfaceContainerLow
        else -> chatColors.card
      },
      border = BorderStroke(
        1.dp,
        if (takeover.isTerminal) MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)
        else MaterialTheme.colorScheme.outlineVariant,
      ),
      modifier = Modifier
        .fillMaxWidth()
        .alpha(if (takeover.phase == "expired") 0.78f else 1f),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box(
          modifier = Modifier.size(28.dp).background(badgeContainer, CircleShape),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(iconRes),
            contentDescription = null,
            tint = badgeTint,
            modifier = Modifier.size(16.dp),
          )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = takeover.title,
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
            takeover.amountText?.takeIf(String::isNotBlank)?.let { amount ->
              Text(
                text = amount,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
              )
            }
          }
          takeover.site?.takeIf(String::isNotBlank)?.let { site ->
            Text(
              text = site,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        when (takeover.phase) {
          "completed" -> {
            Surface(shape = CircleShape, color = statusColors.success.copy(alpha = 0.12f)) {
              Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Icon(
                  painter = painterResource(R.drawable.action_check_circle),
                  contentDescription = null,
                  tint = statusColors.success,
                  modifier = Modifier.size(13.dp),
                )
                Text(
                  text = "已完成",
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.Medium,
                  color = statusColors.success,
                  maxLines = 1,
                )
              }
            }
          }
          "expired" -> {
            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHighest) {
              Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Icon(
                  painter = painterResource(R.drawable.action_clock),
                  contentDescription = null,
                  tint = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.size(13.dp),
                )
                Text(
                  text = "已失效",
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.Medium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            }
          }
          else -> {
            Button(
              onClick = { handleOpen() },
              enabled = actions != null && !opening,
              shape = CircleShape,
              colors = if (takeover.isActive) {
                ButtonDefaults.buttonColors(
                  containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                  contentColor = MaterialTheme.colorScheme.onSurface,
                )
              } else {
                ButtonDefaults.buttonColors()
              },
              contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
              modifier = Modifier.height(32.dp).testTag("browser-takeover-open-${takeover.assistanceId}"),
            ) {
              if (opening) {
                CircularProgressIndicator(
                  modifier = Modifier.size(14.dp),
                  strokeWidth = 2.dp,
                )
                Spacer(Modifier.width(6.dp))
              }
              Text(actionLabel, style = MaterialTheme.typography.labelMedium, maxLines = 1)
            }
          }
        }
      }
    }
    if (!takeover.isTerminal && takeover.message.isNotBlank()) {
      Text(
        text = takeover.message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 12.dp, top = 4.dp),
      )
    }
    errorText?.let { err ->
      Text(
        text = err,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.padding(start = 12.dp, top = 4.dp),
      )
    }
  }
}
