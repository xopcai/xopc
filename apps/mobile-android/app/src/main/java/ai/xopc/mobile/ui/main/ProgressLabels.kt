package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

@Composable
internal fun taskPriorityLabel(value: String): String {
  val label = when (value) {
    "low" -> R.string.progress_priority_low
    "normal" -> R.string.progress_priority_normal
    "high" -> R.string.progress_priority_high
    "critical" -> R.string.progress_priority_critical
    else -> return value
  }
  return stringResource(label)
}

@Composable
internal fun taskPresentationLabel(status: String): String = stringResource(when (status) {
  "queued" -> R.string.execution_status_queued
  "running" -> R.string.execution_status_running
  "waiting_user" -> R.string.task_status_waiting_user
  "completed" -> R.string.task_status_completed
  "failed" -> R.string.execution_status_failed
  "cancelled" -> R.string.execution_status_cancelled
  else -> R.string.execution_status_unknown
})

@Composable
internal fun runStatusLabel(value: String): String = stringResource(when (value) {
  "queued" -> R.string.execution_status_queued
  "running" -> R.string.execution_status_running
  "cancelling" -> R.string.progress_status_cancelling
  "done", "succeeded" -> R.string.execution_status_done
  "failed" -> R.string.execution_status_failed
  "cancelled" -> R.string.execution_status_cancelled
  "timeout" -> R.string.progress_status_timeout
  else -> R.string.execution_status_unknown
})
