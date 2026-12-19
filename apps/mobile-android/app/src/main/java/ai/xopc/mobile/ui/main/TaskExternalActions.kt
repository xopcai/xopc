package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.TaskExternalAction
import ai.xopc.mobile.gateway.TaskExternalActionsAccess
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
  var confirmingBatch by remember(gatewayId, taskId) { mutableStateOf<List<TaskExternalAction>?>(null) }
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

  val list = items.orEmpty()
  val pendingItems = list.filter { it.status == "pending" }
  val allHandled = list.isNotEmpty() && pendingItems.isEmpty() && list.none { it.status == "failed" }

  if (list.isNotEmpty() || loadFailed || decisionFailed) {
    Card(Modifier.fillMaxWidth()) {
      Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.Top,
        ) {
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(if (allHandled) R.string.external_actions_done_title else R.string.external_actions_title),
              style = MaterialTheme.typography.titleMedium,
            )
            Text(
              text = stringResource(R.string.external_actions_subtitle),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          if (pendingItems.size >= 2) {
            Button(
              enabled = !busy && !loadFailed,
              onClick = { confirmingBatch = pendingItems },
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
            ) {
              Text("${stringResource(R.string.external_action_approve_all)} (${pendingItems.size})")
            }
          }
        }

        if (loadFailed || decisionFailed) {
          Text(stringResource(R.string.external_action_error), color = MaterialTheme.colorScheme.error)
          TextButton(enabled = !busy, onClick = { scope.launch { refresh() } }) {
            Text(stringResource(R.string.progress_refresh))
          }
        }

        list.forEach { item ->
          val status = when (item.status) {
            "pending" -> R.string.external_action_status_pending
            "approved" -> R.string.external_action_status_approved
            "executing" -> R.string.external_action_status_executing
            "executed" -> R.string.external_action_status_executed
            "failed" -> R.string.external_action_status_failed
            "discarded" -> R.string.external_action_status_discarded
            else -> null
          }
          Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLowest,
          ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(item.target, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                status?.let {
                  Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = MaterialTheme.colorScheme.secondaryContainer,
                  ) {
                    Text(
                      text = stringResource(it),
                      modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                      style = MaterialTheme.typography.labelSmall,
                    )
                  }
                }
              }
              if (item.draft.isNotBlank()) {
                Text(item.draft, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
              }
              item.error?.let {
                Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
              }
              if (item.status == "pending" || item.status == "failed") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  if (item.status == "pending") {
                    Button(
                      enabled = !busy && !loadFailed,
                      onClick = { confirming = item to true },
                      contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                    ) {
                      Text(stringResource(R.string.external_action_approve))
                    }
                  }
                  OutlinedButton(
                    enabled = !busy && !loadFailed,
                    onClick = { confirming = item to false },
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                  ) {
                    Text(stringResource(R.string.external_action_discard))
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  confirming?.let { (item, approve) ->
    val label = if (approve) R.string.external_action_approve else R.string.external_action_discard
    AlertDialog(
      onDismissRequest = { confirming = null },
      title = { Text(stringResource(label)) },
      text = { Text(item.target) },
      dismissButton = {
        TextButton(onClick = { confirming = null }) {
          Text(stringResource(android.R.string.cancel))
        }
      },
      confirmButton = {
        TextButton(
          enabled = !busy,
          onClick = {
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
          },
        ) {
          Text(stringResource(label))
        }
      },
    )
  }

  confirmingBatch?.let { targets ->
    AlertDialog(
      onDismissRequest = { confirmingBatch = null },
      title = { Text("${stringResource(R.string.external_action_approve_all)} (${targets.size})") },
      text = { Text(targets.joinToString("\n") { "• ${it.target}" }) },
      dismissButton = {
        TextButton(onClick = { confirmingBatch = null }) {
          Text(stringResource(android.R.string.cancel))
        }
      },
      confirmButton = {
        TextButton(
          enabled = !busy,
          onClick = {
            confirmingBatch = null
            busy = true
            decisionFailed = false
            scope.launch {
              try {
                runInterruptible(Dispatchers.IO) {
                  for (item in targets) access.decide(gatewayId, taskId, item.id, true)
                }
              } catch (error: CancellationException) {
                throw error
              } catch (_: Exception) {
                decisionFailed = true
              } finally {
                try { refresh() } finally { busy = false }
              }
            }
          },
        ) {
          Text(stringResource(R.string.external_action_approve_all))
        }
      },
    )
  }
}
