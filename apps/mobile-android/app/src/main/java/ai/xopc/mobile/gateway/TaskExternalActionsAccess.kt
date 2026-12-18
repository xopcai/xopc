package ai.xopc.mobile.gateway

import org.json.JSONObject
import java.net.URLEncoder

internal data class TaskExternalAction(
  val id: String,
  val target: String,
  val draft: String,
  val status: String,
  val error: String?,
)

internal class TaskExternalActionsAccess(private val gateway: GatewaySession) {
  fun list(gatewayId: String, taskId: String): List<TaskExternalAction> = gateway.withActiveGateway(gatewayId) {
    val items = JSONObject(gateway.request(path(taskId))).getJSONArray("items")
    (0 until items.length()).map { index ->
      val row = items.getJSONObject(index)
      TaskExternalAction(row.getString("id"), row.getString("targetSummary"), row.getString("draftPreview"),
        row.getString("status"), row.optString("errorMessage").takeIf(String::isNotBlank))
    }
  }

  fun decide(gatewayId: String, taskId: String, actionId: String, approve: Boolean) = gateway.withActiveGateway(gatewayId) {
    val body = JSONObject().put("decision", if (approve) "approve" else "discard").toString()
    gateway.request("${path(taskId)}/${encode(actionId)}/decision", "POST", body)
  }

  private fun path(taskId: String) = "/api/tasks/${encode(taskId)}/external-actions"
  private fun encode(id: String) = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
}
