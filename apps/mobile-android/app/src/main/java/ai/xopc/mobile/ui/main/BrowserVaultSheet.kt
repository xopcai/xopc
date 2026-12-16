package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.BrowserVaultResult
import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserVaultSheet(
  origin: String,
  load: suspend () -> List<BrowserVaultLogin>,
  fill: suspend (String, Boolean) -> BrowserVaultResult,
  onSuccess: (Int, Long?) -> Unit,
  onClose: () -> Unit,
) {
  var logins by remember { mutableStateOf<List<BrowserVaultLogin>?>(null) }
  var failure by remember { mutableStateOf<Int?>(null) }
  var pending by remember { mutableStateOf<String?>(null) }
  var attempt by remember { mutableIntStateOf(0) }
  val scope = rememberCoroutineScope()
  LaunchedEffect(attempt) {
    logins = null
    failure = null
    try {
      logins = load()
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failure = R.string.browser_vault_error
    }
  }
  fun submit(login: BrowserVaultLogin, otp: Boolean) {
    if (pending != null) return
    pending = login.id
    failure = null
    val start = SystemClock.elapsedRealtime()
    scope.launch {
      try {
        val result = fill(login.id, otp)
        when {
          otp && result.code -> onSuccess(R.string.browser_vault_code, start + result.seconds * 1000L)
          otp -> failure = R.string.browser_vault_missing_code
          result.user && result.password -> onSuccess(R.string.browser_vault_filled, null)
          result.user -> onSuccess(R.string.browser_vault_user, null)
          result.password -> onSuccess(R.string.browser_vault_password, null)
          else -> failure = R.string.browser_vault_missing
        }
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        failure = R.string.browser_vault_error
      } finally {
        pending = null
      }
    }
  }

  ModalBottomSheet(
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { pending == null }),
    onDismissRequest = { if (pending == null) onClose() },
  ) {
    Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.browser_vault_title), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
        TextButton(onClick = onClose, enabled = pending == null) { Text(stringResource(R.string.browser_vault_close)) }
      }
      Text(origin, style = MaterialTheme.typography.titleSmall)
      Text(stringResource(R.string.browser_vault_hint), color = MaterialTheme.colorScheme.onSurfaceVariant)
      failure?.let {
        Text(stringResource(it), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
        if (it == R.string.browser_vault_error) {
          TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.browser_vault_retry)) }
        }
      }
      if (logins == null && failure == null) LinearProgressIndicator(Modifier.fillMaxWidth())
      if (logins?.isEmpty() == true) Text(stringResource(R.string.browser_vault_empty))
      LazyColumn {
        items(logins.orEmpty(), key = { it.id }) { login ->
          Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(login.label, style = MaterialTheme.typography.titleMedium)
            Text(login.hint, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Button({ submit(login, false) }, Modifier.testTag("browser-vault-fill"), enabled = pending == null) {
                Text(stringResource(R.string.browser_vault_fill))
              }
              if (login.hasTotp) {
                OutlinedButton({ submit(login, true) }, Modifier.testTag("browser-vault-otp"), enabled = pending == null) {
                  Text(stringResource(R.string.browser_vault_otp))
                }
              }
            }
            if (pending == login.id) LinearProgressIndicator(Modifier.fillMaxWidth())
          }
        }
      }
    }
  }
}
