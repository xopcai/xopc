package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.TaskExternalAction
import ai.xopc.mobile.gateway.TaskExternalActionsAccess
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible

@Composable
internal fun TaskExternalActions(access: TaskExternalActionsAccess, gatewayId: String, taskId: String) {
  var items by remember(gatewayId, taskId) { mutableStateOf<List<TaskExternalAction>?>(null) }
  var loadFailed by remember(gatewayId, taskId) { mutableStateOf(false) }
  var decisionFailed by remember(gatewayId, taskId) { mutableStateOf(false) }
  var busy by remember(gatewayId, taskId) { mutableStateOf(false) }
  var confirming by remember(gatewayId, taskId) { mutableStateOf<Pair<TaskExternalAction, Boolean>?>(null) }
  val scope = rememberCoroutineScope()

  suspend fun refresh() {
    try {
      items = runInterruptible(Dispatchers.IO) { access.list(gatewayId, taskId) }
      loadFailed = false
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      loadFailed = true
    }
  }

  LaunchedEffect(access, gatewayId, taskId) { refresh() }
  if (items == null && !loadFailed) XopcListSkeleton(rows = 1)
  if (items?.isNotEmpty() == true || loadFailed || decisionFailed) {
    Card(Modifier.fillMaxWidth()) {
      Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.external_actions_title), style = MaterialTheme.typography.titleMedium)
        if (loadFailed || decisionFailed) {
          Text(stringResource(R.string.external_action_error), color = MaterialTheme.colorScheme.error)
          TextButton(enabled = !busy, onClick = { scope.launch { refresh() } }) { Text(stringResource(R.string.progress_refresh)) }
        }
        items.orEmpty().forEach { item ->
          val status = when (item.status) {
            "pending" -> R.string.external_action_status_pending
            "approved" -> R.string.external_action_status_approved
            "executing" -> R.string.external_action_status_executing
            "executed" -> R.string.external_action_status_executed
            "failed" -> R.string.external_action_status_failed
            "discarded" -> R.string.external_action_status_discarded
            else -> null
          }
          Text(item.target, style = MaterialTheme.typography.bodyMedium)
          status?.let { Text(stringResource(it), style = MaterialTheme.typography.labelSmall) }
          if (item.draft.isNotBlank()) Text(item.draft, style = MaterialTheme.typography.bodySmall)
          item.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
          Row {
            if (item.status == "pending") {
              TextButton(enabled = !busy && !loadFailed, onClick = { confirming = item to true }) {
                Text(stringResource(R.string.external_action_approve))
              }
            }
            if (item.status == "pending" || item.status == "failed") {
              TextButton(enabled = !busy && !loadFailed, onClick = { confirming = item to false }) {
                Text(stringResource(R.string.external_action_discard))
              }
            }
          }
        }
      }
    }
  }
  confirming?.let { (item, approve) ->
    val label = if (approve) R.string.external_action_approve else R.string.external_action_discard
    AlertDialog(onDismissRequest = { confirming = null }, title = { Text(stringResource(label)) },
      text = { Text(item.target) }, dismissButton = { TextButton(onClick = { confirming = null }) { Text(stringResource(android.R.string.cancel)) } },
      confirmButton = { TextButton(enabled = !busy, onClick = {
        confirming = null
        busy = true
        decisionFailed = false
        scope.launch {
          try {
            runInterruptible(Dispatchers.IO) { access.decide(gatewayId, taskId, item.id, approve) }
          } catch (error: CancellationException) {
            throw error
          } catch (_: Exception) {
            decisionFailed = true
          } finally {
            try { refresh() } finally { busy = false }
          }
        }
      }) { Text(stringResource(label)) } })
  }
}
