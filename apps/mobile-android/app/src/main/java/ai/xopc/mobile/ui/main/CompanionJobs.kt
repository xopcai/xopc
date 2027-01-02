package ai.xopc.mobile.ui.main

import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal typealias CompanionRequest = suspend (String, String, String, String) -> JSONObject

private fun JSONArray.rows() = List(length(), ::getJSONObject)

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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CompanionJobsButton(gatewayId: String, id: String, zh: Boolean, running: Boolean, request: CompanionRequest) {
  val scope = rememberCoroutineScope()
  var open by remember { mutableStateOf(false) }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  var revision by remember { mutableIntStateOf(0) }
  var compatible by remember { mutableStateOf(false) }
  var devices by remember { mutableStateOf(emptyList<JSONObject>()) }
  var jobs by remember { mutableStateOf(emptyList<JSONObject>()) }
  var selected by remember { mutableStateOf(JSONObject()) }
  var discard by remember { mutableStateOf<String?>(null) }
  val target = "/api/endpoint-tools/targets/" + Uri.encode(id)
  fun send(path: String, method: String = "POST", body: JSONObject = JSONObject()) {
    if (busy || !compatible) return
    busy = true
    error = null
    scope.launch {
      try {
        request(gatewayId, path, method, if (method == "DELETE") "" else body.toString())
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        error = if (zh) "操作未确认，请刷新状态" else "Action unconfirmed. Refresh status."
      } finally {
        busy = false
        revision++
      }
    }
  }
  LaunchedEffect(open, revision, running) {
    try {
      if (!compatible || open) {
        val plane = request(gatewayId, "/api/endpoint-tools/compatibility", "GET", "").optJSONObject("executionPlane")
        compatible = plane != null && plane.optInt("version") >= 1 && plane.optInt("minVersion") == 1 &&
          plane.getJSONArray("capabilities").let { a -> (0 until a.length()).any { a.optString(it) == "execution.plane.v1" } }
        if (!compatible) {
          error = if (zh) "请更新客户端和网关" else "Update the app and gateway"
          return@LaunchedEffect
        }
        if (plane?.optBoolean("control") != true) {
          compatible = false
          error = if (zh) "当前账号没有执行控制权限" else "This account cannot control execution"
          return@LaunchedEffect
        }
      }
      selected = request(gatewayId, "$target?optional=1", "GET", "")
      if (open) devices = request(gatewayId, "/api/execution/environments", "GET", "").getJSONArray("devices").rows()
      do {
        jobs = request(gatewayId, "/api/execution/jobs?conversationId=" + Uri.encode(id), "GET", "")
          .getJSONArray("jobs").rows()
        if (!open && jobs.all { it.optString("status") in setOf("failed", "succeeded", "cancelled", "unknown") }) break
        delay(if (open) 3000L else 8000L)
      } while (true)
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      error = if (zh) "无法加载执行环境" else "Unable to load execution environment"
    }
  }
  val label = if (zh) "执行环境" else "Execution"
  TextButton(onClick = { open = true }) {
    Text(if (jobs.any { it.optString("status") == "awaiting_approval" }) jobState("awaiting_approval", zh)
      else selected.optString("workspaceLabel", label), maxLines = 1)
  }
  if (!open) return
  XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = { open = false }) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(label, style = MaterialTheme.typography.titleLarge)
      error?.let {
        Text(it, color = MaterialTheme.colorScheme.error)
        TextButton(onClick = { error = null; revision++ }) { Text(if (zh) "重试" else "Retry") }
      }
      if (compatible) {
        devices.filter { it.optString("kind") in setOf("desktop", "sandbox") }.forEach { device ->
          val endpoint = device.optString("endpointId")
          val name = device.optString("displayName")
          val workspaces = device.getJSONArray("workspaces").rows().ifEmpty { listOf(JSONObject()) }
          val online = endpoint.isNotEmpty() && device.optString("lifecycle") == "online"
          workspaces.forEach { ws ->
            val key = ws.optString("workspaceId")
            val picked = endpoint == selected.optString("endpointId") && selected.optString("workspaceId") == key
            TextButton(enabled = !running && online && !busy, onClick = {
              val body = JSONObject().put("endpointId", endpoint)
              if (key.isNotEmpty()) body.put("workspaceId", key).put("workspaceLabel", ws.getString("label"))
              send(target, "PUT", body)
            }) {
              Text((if (picked && online) "✓ " else "") + name +
                (if (key.isNotEmpty()) " · " + ws.optString("label") + " · " + key.take(8) else "") +
                (if (online) "" else " · " + device.optString("lifecycle")))
            }
          }
        }
        if (selected.has("endpointId")) TextButton(enabled = !busy && !running, onClick = { send(target, "DELETE") }) {
          Text(if (zh) "取消固定" else "Unpin")
        }
        HorizontalDivider()
        if (jobs.isEmpty()) Text(if (zh) "暂无任务" else "No jobs")
        jobs.forEach { job ->
          val path = "/api/execution/jobs/" + Uri.encode(job.getString("jobId"))
          val status = job.optString("status")
          Text(job.optString("title"), style = MaterialTheme.typography.titleMedium)
          Text(listOf(job.optString("deviceName"), job.optString("workspaceLabel"), jobState(status, zh))
            .filter { it.isNotBlank() }.joinToString(" · "))
          job.optString("error", job.optString("summary")).takeIf { it.isNotBlank() }?.let { Text(it, maxLines = 6) }
          if (job.optBoolean("cancelPending")) Text(if (zh) "等待电脑确认停止" else "Waiting for stop confirmation")
          job.optJSONObject("pendingApproval")?.takeIf { job.optString("kind") == "coding_agent" && status == "awaiting_approval" }?.let { pending ->
            Text(pending.getString("summary"))
            if (pending.optLong("expiresAt") > System.currentTimeMillis()) {
              Row {
                listOf("approve", "deny").forEach { decision ->
                  TextButton(enabled = !busy, onClick = {
                    send("$path/approvals/" + Uri.encode(pending.getString("approvalId")), body = JSONObject().put("decision", decision))
                  }) { Text(if (decision == "approve") (if (zh) "允许本次" else "Allow once") else (if (zh) "拒绝" else "Deny")) }
                }
              }
            } else Text(if (zh) "授权已过期" else "Approval expired")
          }
          if (job.optString("kind") == "coding_agent" && !job.optBoolean("cancelPending") && status in setOf("running", "awaiting_input", "awaiting_approval", "unknown")) {
            TextButton(enabled = !busy, onClick = { send("$path/cancel") }) { Text(if (zh) "停止" else "Stop") }
          }
          val delivery = job.optJSONObject("delivery")
          if (status in setOf("succeeded", "failed", "cancelled") && delivery != null && delivery.optString("state") in setOf("none", "ready_for_review") && delivery.has("worktreeBranch")) {
            Row {
              if (status == "succeeded") TextButton(enabled = !busy, onClick = { send("$path/finalize", body = JSONObject().put("action", "merge_to_current")) }) {
                Text(if (zh) "合并" else "Merge")
              }
              TextButton(enabled = !busy, onClick = { send("$path/finalize", body = JSONObject().put("action", "keep_branch")) }) {
                Text(if (zh) "保留分支" else "Keep branch")
              }
              TextButton(enabled = !busy, onClick = { discard = "$path/finalize" }) { Text(if (zh) "丢弃" else "Discard") }
            }
          }
          HorizontalDivider()
        }
      }
    }
  }
  discard?.let { path ->
    AlertDialog(onDismissRequest = { discard = null }, title = { Text(if (zh) "丢弃所有工作区更改？" else "Discard worktree changes?") },
      confirmButton = { TextButton(onClick = { discard = null; send(path, body = JSONObject().put("action", "discard")) }) {
        Text(if (zh) "丢弃" else "Discard")
      } }, dismissButton = { TextButton(onClick = { discard = null }) { Text(if (zh) "取消" else "Cancel") } })
  }
}
