package ai.xopc.mobile.ui.main

import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal typealias CompanionRequest = suspend (String, String, String, String) -> JSONObject

private val EXECUTABLE_DESKTOP_CAPABILITIES = setOf("read", "edit", "exec", "coding_agent")

private fun JSONArray.rows() = List(length(), ::getJSONObject)

private fun JSONObject.str(key: String): String = if (isNull(key)) "" else optString(key, "")

internal fun isExecutableDesktopDevice(device: JSONObject): Boolean {
  if (device.str("kind") != "desktop") return false
  if ((device.optJSONArray("workspaces")?.length() ?: 0) > 0) return true
  val caps = device.optJSONArray("capabilities") ?: return false
  return (0 until caps.length()).any { caps.optString(it) in EXECUTABLE_DESKTOP_CAPABILITIES }
}

internal fun shouldShowExecutionControl(
  compatible: Boolean,
  devices: List<JSONObject>,
  selected: JSONObject,
  jobs: List<JSONObject>,
  open: Boolean = false,
): Boolean = compatible && (
  open ||
    devices.any(::isExecutableDesktopDevice) ||
    selected.str("endpointId").isNotBlank() ||
    jobs.isNotEmpty()
)

private fun jobState(status: String, zh: Boolean): String = if (!zh) status.replace('_', ' ') else when (status) {
  "running" -> "执行中"
  "created" -> "准备中"
  "waiting_device" -> "等待设备"
  "awaiting_approval" -> "等待授权"
  "awaiting_input" -> "等待输入"
  "cancelling" -> "正在停止"
  "cancelled" -> "已停止"
  "failed" -> "失败"
  "succeeded" -> "已完成"
  else -> "待确认"
}

@Stable
internal class CompanionJobsState(
  val gatewayId: String,
  val conversationId: String?,
  request: CompanionRequest?,
) {
  var request by mutableStateOf(request)
  var open by mutableStateOf(false)
  var busy by mutableStateOf(false)
  var error by mutableStateOf<String?>(null)
  var revision by mutableIntStateOf(0)
  var compatible by mutableStateOf(false)
  var devices by mutableStateOf(emptyList<JSONObject>())
  var jobs by mutableStateOf(emptyList<JSONObject>())
  var selected by mutableStateOf(JSONObject())
  var discard by mutableStateOf<String?>(null)

  val visible: Boolean
    get() = conversationId != null && request != null &&
      shouldShowExecutionControl(compatible, devices, selected, jobs, open)

  val needsAttention: Boolean
    get() = visible && jobs.any { it.str("status") == "awaiting_approval" }
}

@Composable
internal fun rememberCompanionJobsState(
  gatewayId: String,
  conversationId: String?,
  zh: Boolean,
  running: Boolean,
  request: CompanionRequest?,
): CompanionJobsState {
  val state = remember(gatewayId, conversationId) {
    CompanionJobsState(gatewayId, conversationId, request)
  }
  SideEffect { state.request = request }
  LaunchedEffect(state, state.open, state.revision, running, request != null) {
    val id = state.conversationId ?: return@LaunchedEffect
    val req = state.request ?: return@LaunchedEffect
    val target = "/api/endpoint-tools/targets/" + Uri.encode(id)
    try {
      if (!state.compatible || state.open) {
        val plane = req(state.gatewayId, "/api/endpoint-tools/compatibility", "GET", "").optJSONObject("executionPlane")
        val protocolOk = plane != null && plane.optInt("version") >= 1 && plane.optInt("minVersion") <= 1 &&
          plane.optJSONArray("capabilities")?.let { a -> (0 until a.length()).any { a.optString(it) == "execution.plane.v1" } } == true
        if (!protocolOk || !plane.optBoolean("control")) {
          state.compatible = false
          state.devices = emptyList()
          state.jobs = emptyList()
          state.selected = JSONObject()
          if (state.open) {
            state.error = if (!protocolOk) {
              if (zh) "请更新客户端和网关" else "Update the app and gateway"
            } else {
              if (zh) "当前账号没有执行控制权限" else "This account cannot control execution"
            }
          }
          return@LaunchedEffect
        }
        state.compatible = true
        state.error = null
      }
      state.selected = req(state.gatewayId, "$target?optional=1", "GET", "")
      val fetchedDevices = req(state.gatewayId, "/api/execution/environments", "GET", "")
        .optJSONArray("devices")?.rows().orEmpty()
      state.devices = fetchedDevices.filter { it.str("kind") == "sandbox" || isExecutableDesktopDevice(it) }
      do {
        state.jobs = req(state.gatewayId, "/api/execution/jobs?conversationId=" + Uri.encode(id), "GET", "")
          .optJSONArray("jobs")?.rows().orEmpty()
        if (!state.open && state.jobs.all { it.str("status") in setOf("failed", "succeeded", "cancelled", "unknown") }) break
        delay(if (state.open) 3000L else 8000L)
      } while (true)
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      if (state.open) {
        state.error = if (zh) "无法加载执行环境" else "Unable to load execution environment"
      }
    }
  }
  return state
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CompanionJobsButton(state: CompanionJobsState, zh: Boolean, running: Boolean) {
  if (!state.visible) return
  val id = state.conversationId ?: return
  val request = state.request ?: return
  val scope = rememberCoroutineScope()
  val target = "/api/endpoint-tools/targets/" + Uri.encode(id)
  fun send(path: String, method: String = "POST", body: JSONObject = JSONObject()) {
    if (state.busy || !state.compatible) return
    state.busy = true
    state.error = null
    scope.launch {
      try {
        request(state.gatewayId, path, method, if (method == "DELETE") "" else body.toString())
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        state.error = if (zh) "操作未确认，请刷新状态" else "Action unconfirmed. Refresh status."
      } finally {
        state.busy = false
        state.revision++
      }
    }
  }
  val label = if (zh) "执行环境" else "Execution"
  val triggerLabel = when {
    state.jobs.any { it.str("status") == "awaiting_approval" } -> jobState("awaiting_approval", zh)
    state.selected.str("workspaceLabel").isNotBlank() -> state.selected.str("workspaceLabel")
    state.selected.str("displayName").isNotBlank() -> state.selected.str("displayName")
    else -> label
  }
  TextButton(onClick = { state.open = true }, modifier = Modifier.testTag("chat-execution-device")) {
    Text(triggerLabel, maxLines = 1)
  }
  if (!state.open) return
  XopcBottomSheet(preset = XopcSheetPreset.Large, onDismissRequest = { state.open = false }) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(label, style = MaterialTheme.typography.titleLarge)
      state.error?.let {
        Text(it, color = MaterialTheme.colorScheme.error)
        TextButton(onClick = { state.error = null; state.revision++ }) { Text(if (zh) "重试" else "Retry") }
      }
      if (state.compatible) {
        state.devices.forEach { device ->
          val endpoint = device.str("endpointId")
          val name = device.str("displayName")
          val workspaces = device.optJSONArray("workspaces")?.rows().orEmpty().ifEmpty { listOf(JSONObject()) }
          val online = endpoint.isNotEmpty() && device.str("lifecycle") == "online"
          workspaces.forEach { ws ->
            val key = ws.str("workspaceId")
            val wsLabel = ws.str("label")
            val picked = endpoint == state.selected.str("endpointId") && state.selected.str("workspaceId") == key
            TextButton(enabled = !running && online && !state.busy, onClick = {
              val body = JSONObject().put("endpointId", endpoint)
              if (key.isNotEmpty()) {
                body.put("workspaceId", key)
                if (wsLabel.isNotEmpty()) body.put("workspaceLabel", wsLabel)
              }
              send(target, "PUT", body)
            }) {
              Text((if (picked && online) "✓ " else "") + name +
                (if (key.isNotEmpty()) " · $wsLabel · ${key.take(8)}" else "") +
                (if (online) "" else " · " + device.str("lifecycle")))
            }
          }
        }
        if (state.selected.str("endpointId").isNotBlank()) {
          TextButton(enabled = !state.busy && !running, onClick = { send(target, "DELETE") }) {
            Text(if (zh) "取消固定" else "Unpin")
          }
        }
        HorizontalDivider()
        if (state.jobs.isEmpty()) Text(if (zh) "暂无任务" else "No jobs")
        state.jobs.forEach { job ->
          val path = "/api/execution/jobs/" + Uri.encode(job.str("jobId"))
          val status = job.str("status")
          Text(job.str("title"), style = MaterialTheme.typography.titleMedium)
          Text(listOf(job.str("deviceName"), job.str("workspaceLabel"), jobState(status, zh))
            .filter { it.isNotBlank() }.joinToString(" · "))
          job.str("error").ifBlank { job.str("summary") }.takeIf { it.isNotBlank() }?.let { Text(it, maxLines = 6) }
          if (job.optBoolean("cancelPending")) Text(if (zh) "等待电脑确认停止" else "Waiting for stop confirmation")
          job.optJSONObject("pendingApproval")?.takeIf { job.str("kind") == "coding_agent" && status == "awaiting_approval" }?.let { pending ->
            Text(pending.str("summary"))
            if (pending.optLong("expiresAt") > System.currentTimeMillis()) {
              Row {
                listOf("approve", "deny").forEach { decision ->
                  TextButton(enabled = !state.busy, onClick = {
                    send("$path/approvals/" + Uri.encode(pending.str("approvalId")), body = JSONObject().put("decision", decision))
                  }) { Text(if (decision == "approve") (if (zh) "允许本次" else "Allow once") else (if (zh) "拒绝" else "Deny")) }
                }
              }
            } else Text(if (zh) "授权已过期" else "Approval expired")
          }
          if (job.str("kind") == "coding_agent" && !job.optBoolean("cancelPending") && status in setOf("running", "awaiting_input", "awaiting_approval", "unknown")) {
            TextButton(enabled = !state.busy, onClick = { send("$path/cancel") }) { Text(if (zh) "停止" else "Stop") }
          }
          val delivery = job.optJSONObject("delivery")
          if (status in setOf("succeeded", "failed", "cancelled") && delivery != null && delivery.str("state") in setOf("none", "ready_for_review") && delivery.str("worktreeBranch").isNotBlank()) {
            Row {
              if (status == "succeeded") TextButton(enabled = !state.busy, onClick = { send("$path/finalize", body = JSONObject().put("action", "merge_to_current")) }) {
                Text(if (zh) "合并" else "Merge")
              }
              TextButton(enabled = !state.busy, onClick = { send("$path/finalize", body = JSONObject().put("action", "keep_branch")) }) {
                Text(if (zh) "保留分支" else "Keep branch")
              }
              TextButton(enabled = !state.busy, onClick = { state.discard = "$path/finalize" }) { Text(if (zh) "丢弃" else "Discard") }
            }
          }
          HorizontalDivider()
        }
      }
    }
  }
  state.discard?.let { path ->
    AlertDialog(onDismissRequest = { state.discard = null }, title = { Text(if (zh) "丢弃所有工作区更改？" else "Discard worktree changes?") },
      confirmButton = { TextButton(onClick = { state.discard = null; send(path, body = JSONObject().put("action", "discard")) }) {
        Text(if (zh) "丢弃" else "Discard")
      } }, dismissButton = { TextButton(onClick = { state.discard = null }) { Text(if (zh) "取消" else "Cancel") } })
  }
}
