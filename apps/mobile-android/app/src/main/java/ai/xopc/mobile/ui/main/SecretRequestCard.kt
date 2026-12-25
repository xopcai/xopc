package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.SECRET_PROVIDER_ONE_PASSWORD
import ai.xopc.mobile.gateway.SINGLE_SECRET_FIELD_KEY
import ai.xopc.mobile.gateway.SecretRequestField
import ai.xopc.mobile.gateway.SecretRequestView
import ai.xopc.mobile.gateway.SecretSubmission
import ai.xopc.mobile.gateway.buildSecretValuesSubmission
import ai.xopc.mobile.gateway.canSaveSecretRequest
import ai.xopc.mobile.gateway.isValidOnePasswordReference
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun SecretRequestCard(
  request: SecretRequestView,
  submitting: Boolean,
  error: String?,
  onRespond: suspend (String, SecretSubmission) -> Boolean,
  onClearError: () -> Unit = {},
  modifier: Modifier = Modifier,
) {
  if (!request.isPending) {
    SecretRequestAnsweredRow(request = request, modifier = modifier)
    return
  }
  PendingSecretRequestCard(
    request = request,
    submitting = submitting,
    error = error,
    onRespond = onRespond,
    onClearError = onClearError,
    modifier = modifier,
  )
}

@Composable
private fun SecretRequestAnsweredRow(
  request: SecretRequestView,
  modifier: Modifier = Modifier,
) {
  val palette = rememberClarificationPalette()
  val statusColors = LocalStatusColors.current
  val icon = if (request.status == "saved") "✓" else "—"
  val statusLabel = when (request.status) {
    "saved" -> stringResource(R.string.secret_request_status_saved)
    "declined" -> stringResource(R.string.secret_request_status_declined)
    else -> stringResource(R.string.secret_request_status_cancelled)
  }
  val iconTint = if (request.status == "saved") statusColors.success else palette.secondaryText
  Surface(
    modifier = modifier.testTag("secret-request-answered-${request.requestId}"),
    shape = themedCorners(12),
    color = LocalChatColors.current.card,
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = icon,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.Bold,
        color = iconTint,
      )
      Text(
        text = "${request.label} · $statusLabel",
        style = MaterialTheme.typography.bodySmall,
        color = palette.secondaryText,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
    }
  }
}

@Composable
private fun PendingSecretRequestCard(
  request: SecretRequestView,
  submitting: Boolean,
  error: String?,
  onRespond: suspend (String, SecretSubmission) -> Boolean,
  onClearError: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberClarificationPalette()
  val haptic = LocalHapticFeedback.current
  val uriHandler = LocalUriHandler.current
  val scope = rememberCoroutineScope()

  // Sensitive values live strictly in volatile memory (never rememberSaveable) and are
  // cleared synchronously before awaiting network submission.
  var values by remember(request.requestId) { mutableStateOf<Map<String, String>>(emptyMap()) }
  var reference by remember(request.requestId) { mutableStateOf("") }
  var useReference by remember(request.requestId) { mutableStateOf(false) }
  var revealedFields by remember(request.requestId) { mutableStateOf<Set<String>>(emptySet()) }
  var localSubmitting by remember(request.requestId) { mutableStateOf(false) }
  var localError by remember(request.requestId) { mutableStateOf<String?>(null) }
  val inFlightGuard = remember(request.requestId) { AtomicBoolean(false) }

  LaunchedEffect(request.canUseReference) {
    if (!request.canUseReference && useReference) {
      useReference = false
    }
  }

  val busy = submitting || localSubmitting
  val referenceMode = useReference && request.canUseReference
  val effectiveFields = remember(request.requestId, request.fields, request.label, request.placeholder) {
    if (request.fields.isNotEmpty()) {
      request.fields
    } else {
      listOf(
        SecretRequestField(
          id = SINGLE_SECRET_FIELD_KEY,
          label = request.label,
          placeholder = request.placeholder,
          required = true,
          secret = true,
        ),
      )
    }
  }
  val isMultiField = request.fields.isNotEmpty()
  val focusRequesters = remember(request.requestId, effectiveFields.size) {
    List(effectiveFields.size) { FocusRequester() }
  }
  val pageLink = remember(request.url) { request.validatedPageLink }
  val canSave = canSaveSecretRequest(request, referenceMode, values, reference)
  val invalidReferenceMessage = stringResource(R.string.secret_request_invalid_reference)
  val fallbackErrorMessage = stringResource(R.string.secret_request_submit_failed)

  fun submit(submission: SecretSubmission) {
    if (busy || !inFlightGuard.compareAndSet(false, true)) return
    localSubmitting = true
    localError = null
    onClearError()
    val snapshotValues = values
    val snapshotReference = reference
    values = emptyMap()
    reference = ""
    scope.launch {
      val outcome = try {
        executeSecretSubmission(
          onSubmit = { onRespond(request.requestId, submission) },
        )
      } finally {
        inFlightGuard.set(false)
        localSubmitting = false
      }
      if (!outcome) {
        values = snapshotValues
        reference = snapshotReference
      }
    }
  }

  fun submitSave() {
    if (!canSave || busy) return
    if (referenceMode) {
      val cleanRef = reference.trim()
      if (!isValidOnePasswordReference(cleanRef)) {
        localError = invalidReferenceMessage
        return
      }
      haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
      submit(SecretSubmission.SaveReference(SECRET_PROVIDER_ONE_PASSWORD, cleanRef))
    } else {
      haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
      submit(buildSecretValuesSubmission(request, values))
    }
  }

  ClarificationCardSurface(
    palette = palette,
    modifier = modifier.testTag("secret-request-card"),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Column(
        modifier = Modifier.fillMaxWidth().heightIn(max = 340.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Surface(shape = CircleShape, color = palette.accentSoft) {
            Text(
              text = stringResource(R.string.secret_request_badge),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = palette.accentText,
              modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
          }
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(
            text = request.label,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = palette.primaryText,
          )
          if (request.reason.isNotBlank()) {
            SelectionContainer {
              Text(
                text = request.reason,
                style = MaterialTheme.typography.bodySmall,
                color = palette.secondaryText,
              )
            }
          }
        }

        if (pageLink != null) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Surface(
              shape = RoundedCornerShape(12.dp),
              color = palette.tonalFill,
              modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .clickable(enabled = !busy, role = Role.Button) {
                  runCatching { uriHandler.openUri(pageLink.href) }
                }
                .testTag("secret-request-open-url"),
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Icon(
                  painterResource(R.drawable.action_link),
                  contentDescription = null,
                  tint = palette.tonalText,
                  modifier = Modifier.size(16.dp),
                )
                Text(
                  text = stringResource(R.string.secret_request_open_host, pageLink.host),
                  style = MaterialTheme.typography.labelLarge,
                  fontWeight = FontWeight.Medium,
                  color = palette.tonalText,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                Icon(
                  painterResource(R.drawable.action_chevron_right),
                  contentDescription = null,
                  tint = palette.secondaryText,
                  modifier = Modifier.size(14.dp),
                )
              }
            }
            SelectionContainer {
              Text(
                text = pageLink.href,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                color = palette.tertiaryText,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }

        if (request.canUseReference) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            SecretModeChip(
              label = stringResource(R.string.secret_request_mode_value),
              isSelected = !referenceMode,
              enabled = !busy,
              palette = palette,
              onClick = {
                useReference = false
                localError = null
                onClearError()
              },
              modifier = Modifier.testTag("secret-request-mode-value"),
            )
            SecretModeChip(
              label = stringResource(R.string.secret_request_mode_one_password),
              isSelected = referenceMode,
              enabled = !busy,
              palette = palette,
              onClick = {
                useReference = true
                localError = null
                onClearError()
              },
              modifier = Modifier.testTag("secret-request-mode-reference"),
            )
          }
        }

        if (referenceMode) {
          OutlinedTextField(
            value = reference,
            onValueChange = { next ->
              reference = next
              localError = null
              onClearError()
            },
            enabled = !busy,
            singleLine = true,
            modifier = Modifier.fillMaxWidth().testTag("secret-request-reference-input"),
            shape = RoundedCornerShape(12.dp),
            textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
            placeholder = {
              Text(
                stringResource(R.string.secret_request_reference_placeholder),
                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                color = palette.tertiaryText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            },
            keyboardOptions = KeyboardOptions(
              keyboardType = KeyboardType.Uri,
              autoCorrectEnabled = false,
              imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(onDone = { submitSave() }),
            colors = secretFieldColors(palette),
          )
        } else {
          effectiveFields.forEachIndexed { index, field ->
            val isLast = index == effectiveFields.lastIndex
            val isSecret = field.secret
            val isRevealed = field.id in revealedFields
            val masked = isSecret && !isRevealed
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
              if (isMultiField) {
                Text(
                  text = field.label,
                  style = MaterialTheme.typography.labelMedium,
                  color = palette.secondaryText,
                )
              }
              OutlinedTextField(
                value = values[field.id].orEmpty(),
                onValueChange = { next ->
                  values = values + (field.id to next)
                  localError = null
                  onClearError()
                },
                enabled = !busy,
                singleLine = true,
                modifier = Modifier
                  .fillMaxWidth()
                  .focusRequester(focusRequesters[index])
                  .testTag(if (isMultiField) "secret-request-field-${field.id}" else "secret-request-value-input"),
                shape = RoundedCornerShape(12.dp),
                placeholder = {
                  Text(
                    text = field.placeholder ?: stringResource(R.string.secret_request_placeholder),
                    color = palette.tertiaryText,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                },
                visualTransformation = if (masked) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(
                  keyboardType = if (isSecret) KeyboardType.Password else KeyboardType.Text,
                  autoCorrectEnabled = false,
                  imeAction = if (isLast) ImeAction.Done else ImeAction.Next,
                ),
                keyboardActions = KeyboardActions(
                  onNext = { if (!isLast) runCatching { focusRequesters[index + 1].requestFocus() } },
                  onDone = { submitSave() },
                ),
                trailingIcon = if (isSecret) {
                  {
                    IconButton(
                      onClick = {
                        revealedFields = if (isRevealed) {
                          revealedFields - field.id
                        } else {
                          revealedFields + field.id
                        }
                      },
                      enabled = !busy,
                      modifier = Modifier.testTag("secret-request-toggle-${field.id}"),
                    ) {
                      Icon(
                        painterResource(R.drawable.action_eye),
                        contentDescription = stringResource(
                          if (isRevealed) R.string.secret_request_hide else R.string.secret_request_show,
                        ),
                        tint = if (isRevealed) palette.accentText else palette.secondaryText,
                        modifier = Modifier.size(18.dp),
                      )
                    }
                  }
                } else null,
                colors = secretFieldColors(palette),
              )
            }
          }
        }
      }

      val displayedError = localError ?: error
      if (!displayedError.isNullOrBlank()) {
        Text(
          text = displayedError.ifBlank { fallbackErrorMessage },
          color = palette.danger,
          style = MaterialTheme.typography.bodySmall,
          modifier = Modifier
            .semantics { liveRegion = LiveRegionMode.Polite }
            .testTag("secret-request-error"),
        )
      }

      Button(
        onClick = { submitSave() },
        enabled = !busy && canSave,
        modifier = Modifier.fillMaxWidth().height(44.dp).testTag("secret-request-save"),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(
          containerColor = palette.accent,
          contentColor = palette.onAccent,
        ),
        elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
      ) {
        if (busy) {
          CircularProgressIndicator(
            modifier = Modifier.size(18.dp),
            color = palette.onAccent,
            strokeWidth = 2.dp,
          )
        } else {
          Text(
            text = stringResource(R.string.secret_request_save),
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(
          painterResource(R.drawable.action_check_circle),
          contentDescription = null,
          tint = palette.tertiaryText,
          modifier = Modifier.size(14.dp),
        )
        Text(
          text = stringResource(
            if (request.delivery == "file") R.string.secret_request_privacy_file
            else R.string.secret_request_privacy_tool,
          ),
          style = MaterialTheme.typography.labelSmall,
          color = palette.secondaryText,
          modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(4.dp))
        TextButton(
          onClick = {
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            submit(SecretSubmission.Decline)
          },
          enabled = !busy,
          modifier = Modifier.testTag("secret-request-decline"),
        ) {
          Text(
            text = stringResource(R.string.secret_request_decline),
            color = palette.secondaryText,
          )
        }
      }
    }
  }
}

@Composable
private fun SecretModeChip(
  label: String,
  isSelected: Boolean,
  enabled: Boolean,
  palette: ClarificationPalette,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Surface(
    shape = CircleShape,
    color = if (isSelected) palette.accentSoft else palette.grouped,
    modifier = modifier
      .clip(CircleShape)
      .semantics { selected = isSelected }
      .clickable(enabled = enabled, role = Role.RadioButton, onClick = onClick),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
      color = if (isSelected) palette.accentText else palette.secondaryText,
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
    )
  }
}

@Composable
private fun secretFieldColors(palette: ClarificationPalette) = OutlinedTextFieldDefaults.colors(
  focusedContainerColor = palette.inputFill,
  unfocusedContainerColor = palette.inputFill,
  disabledContainerColor = palette.inputFill,
  errorContainerColor = palette.inputFill,
  focusedBorderColor = Color.Transparent,
  unfocusedBorderColor = Color.Transparent,
  disabledBorderColor = Color.Transparent,
  errorBorderColor = Color.Transparent,
  focusedTextColor = palette.primaryText,
  unfocusedTextColor = palette.primaryText,
  disabledTextColor = palette.secondaryText,
)

internal suspend fun executeSecretSubmission(
  onSubmit: suspend () -> Boolean,
): Boolean = try {
  onSubmit()
} catch (error: CancellationException) {
  throw error
} catch (_: Exception) {
  false
}
