package ai.xopc.mobile.gateway

import java.net.URI
import org.json.JSONArray
import org.json.JSONObject

const val SECRET_PROVIDER_ONE_PASSWORD = "one_password"
private const val MAX_SECRET_VALUE_LENGTH = 32_768
private const val MAX_SECRET_REFERENCE_LENGTH = 1024
private const val MAX_SECRET_URL_LENGTH = 2048

private val SECRET_PROVIDER_ID_REGEX = Regex("^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
private val ONE_PASSWORD_REFERENCE_REGEX =
  Regex("^op://[^/\\r\\n]+(?:/[^/\\r\\n]+){2,3}(?:\\?[a-z-]+=[A-Za-z0-9_-]+)?$")

data class SecretRequestField(
  val id: String,
  val label: String,
  val placeholder: String? = null,
  val required: Boolean = true,
  val secret: Boolean = true,
)

data class SecretPageLink(
  val href: String,
  val host: String,
)

data class SecretRequestView(
  val requestId: String,
  val conversationId: String,
  val runId: String,
  val toolCallId: String,
  val label: String,
  val reason: String,
  val url: String? = null,
  val placeholder: String? = null,
  val delivery: String,
  val fields: List<SecretRequestField> = emptyList(),
  val status: String,
  val supportsReference: Boolean = false,
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
  val expiresAt: Long? = null,
) {
  val isPending: Boolean get() = status == "pending"
  val canUseReference: Boolean get() = supportsReference && fields.isEmpty()
  val validatedPageLink: SecretPageLink? get() = parseSecretPageLink(url)
}

sealed interface SecretSubmission {
  fun toJson(): JSONObject

  data class SaveValue(val value: String) : SecretSubmission {
    override fun toJson(): JSONObject {
      require(value.isNotBlank() && value.length <= MAX_SECRET_VALUE_LENGTH) {
        "INVALID_SECRET_VALUE"
      }
      return JSONObject()
        .put("action", "save")
        .put("value", value)
    }

    override fun toString(): String = "SaveValue(***)"
  }

  data class SaveValues(val values: Map<String, String>) : SecretSubmission {
    override fun toJson(): JSONObject {
      require(values.isNotEmpty()) { "INVALID_SECRET_VALUES" }
      val obj = JSONObject()
      values.forEach { (fieldId, fieldValue) ->
        require(fieldId.isNotBlank() && fieldId.length <= 64) { "INVALID_SECRET_FIELD_ID" }
        require(fieldValue.isNotBlank() && fieldValue.length <= MAX_SECRET_VALUE_LENGTH) {
          "INVALID_SECRET_VALUE"
        }
        obj.put(fieldId, fieldValue)
      }
      return JSONObject()
        .put("action", "save")
        .put("values", obj)
    }

    override fun toString(): String = "SaveValues(keys=${values.keys})"
  }

  data class SaveReference(
    val provider: String = SECRET_PROVIDER_ONE_PASSWORD,
    val reference: String,
  ) : SecretSubmission {
    override fun toJson(): JSONObject {
      val cleanProvider = provider.trim()
      val cleanRef = reference.trim()
      require(SECRET_PROVIDER_ID_REGEX.matches(cleanProvider)) { "INVALID_SECRET_PROVIDER" }
      require(
        cleanRef.length in 1..MAX_SECRET_REFERENCE_LENGTH &&
          !cleanRef.contains('\r') &&
          !cleanRef.contains('\n'),
      ) { "INVALID_SECRET_REFERENCE" }
      if (cleanProvider == SECRET_PROVIDER_ONE_PASSWORD) {
        require(isValidOnePasswordReference(cleanRef)) { "INVALID_ONE_PASSWORD_REFERENCE" }
      }
      return JSONObject()
        .put("action", "save")
        .put(
          "reference",
          JSONObject()
            .put("provider", cleanProvider)
            .put("reference", cleanRef),
        )
    }

    override fun toString(): String = "SaveReference(provider=$provider, ***)"
  }

  data object Decline : SecretSubmission {
    override fun toJson(): JSONObject = JSONObject().put("action", "decline")
  }
}

class SecretRequestSubmitException(
  val status: Int?,
  val serverCode: String?,
  val detail: String?,
  message: String,
  cause: Throwable? = null,
) : Exception(message, cause)

fun parseSecretPageLink(raw: String?): SecretPageLink? {
  val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
  if (trimmed.length > MAX_SECRET_URL_LENGTH) return null
  if (trimmed.any { it.code < 0x20 || it.code == 0x7F }) return null
  val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
  val scheme = uri.scheme?.lowercase() ?: return null
  if (scheme !in setOf("http", "https")) return null
  if (uri.rawUserInfo != null) return null
  val host = uri.host?.takeIf { it.isNotBlank() } ?: return null
  return SecretPageLink(href = trimmed, host = host)
}

fun validateSecretPageUrl(raw: String?): String? = parseSecretPageLink(raw)?.href

fun isValidOnePasswordReference(raw: String): Boolean {
  val trimmed = raw.trim()
  return trimmed.length in 1..MAX_SECRET_REFERENCE_LENGTH &&
    !trimmed.contains('\r') &&
    !trimmed.contains('\n') &&
    ONE_PASSWORD_REFERENCE_REGEX.matches(trimmed)
}

fun canSaveSecretRequest(
  request: SecretRequestView,
  useReference: Boolean,
  values: Map<String, String>,
  reference: String,
): Boolean {
  if (!request.isPending) return false
  if (useReference) {
    return request.canUseReference && reference.trim().isNotEmpty()
  }
  if (request.fields.isNotEmpty()) {
    val requiredSatisfied = request.fields.all { field ->
      if (!field.required) true
      else {
        val value = values[field.id]
        value != null && value.isNotBlank() && value.length <= MAX_SECRET_VALUE_LENGTH
      }
    }
    if (!requiredSatisfied) return false
    return request.fields.any { field ->
      val value = values[field.id]
      value != null && value.isNotBlank() && value.length <= MAX_SECRET_VALUE_LENGTH
    }
  }
  val single = values[SINGLE_SECRET_FIELD_KEY]
  return single != null && single.isNotBlank() && single.length <= MAX_SECRET_VALUE_LENGTH
}

internal const val SINGLE_SECRET_FIELD_KEY = "__single__"

fun buildSecretValuesSubmission(
  request: SecretRequestView,
  values: Map<String, String>,
): SecretSubmission {
  if (request.fields.isEmpty()) {
    return SecretSubmission.SaveValue(values[SINGLE_SECRET_FIELD_KEY].orEmpty())
  }
  val filtered = linkedMapOf<String, String>()
  for (field in request.fields) {
    val raw = values[field.id]
    if (raw != null && raw.isNotBlank()) {
      filtered[field.id] = raw
    }
  }
  return SecretSubmission.SaveValues(filtered)
}

fun parseSecretRequestsResponse(raw: String): List<SecretRequestView> {
  val root = JSONObject(raw)
  val array = root.optJSONArray("requests")
    ?: throw IllegalArgumentException("INVALID_SECRET_REQUESTS")
  return (0 until array.length()).mapNotNull { index ->
    array.optJSONObject(index)?.let(::parseSecretRequestView)
  }
}

fun parseSecretRequestResponseResult(raw: String): SecretRequestView {
  val root = JSONObject(raw)
  require(root.optBoolean("ok")) { "INVALID_SECRET_REQUEST_RESPONSE" }
  val obj = root.optJSONObject("request")
    ?: throw IllegalArgumentException("INVALID_SECRET_REQUEST_RESPONSE")
  return parseSecretRequestView(obj)
    ?: throw IllegalArgumentException("INVALID_SECRET_REQUEST_RESPONSE")
}

fun parseSecretRequestView(obj: JSONObject): SecretRequestView? {
  val requestId = obj.optString("requestId").takeIf(String::isNotBlank) ?: return null
  val conversationId = obj.optString("conversationId").takeIf(String::isNotBlank) ?: return null
  val runId = obj.optString("runId").takeIf(String::isNotBlank) ?: return null
  val toolCallId = obj.optString("toolCallId").takeIf(String::isNotBlank) ?: return null
  val label = obj.optString("label").takeIf(String::isNotBlank) ?: return null
  val reason = obj.optString("reason").takeIf(String::isNotBlank) ?: return null
  val delivery = obj.optString("delivery").takeIf { it in setOf("tool", "file") } ?: return null
  val status = obj.optString("status").takeIf {
    it in setOf("pending", "saved", "declined", "cancelled")
  } ?: return null
  val rawUrl = if (obj.has("url") && !obj.isNull("url")) {
    obj.optString("url").takeIf(String::isNotBlank)
  } else null
  val placeholder = if (obj.has("placeholder") && !obj.isNull("placeholder")) {
    obj.optString("placeholder").takeIf(String::isNotBlank)
  } else null
  val fields = if (obj.has("fields") && !obj.isNull("fields")) {
    val fieldsArray = obj.optJSONArray("fields") ?: return null
    parseSecretRequestFields(fieldsArray) ?: return null
  } else {
    emptyList()
  }
  val expiresAt = if (obj.has("expiresAt") && !obj.isNull("expiresAt")) {
    obj.optLong("expiresAt").takeIf { it >= 0L }
  } else null
  return SecretRequestView(
    requestId = requestId,
    conversationId = conversationId,
    runId = runId,
    toolCallId = toolCallId,
    label = label,
    reason = reason,
    url = validateSecretPageUrl(rawUrl),
    placeholder = placeholder,
    delivery = delivery,
    fields = fields,
    status = status,
    supportsReference = obj.optBoolean("supportsReference", false),
    createdAt = obj.optLong("createdAt", 0L).coerceAtLeast(0L),
    updatedAt = obj.optLong("updatedAt", 0L).coerceAtLeast(0L),
    expiresAt = expiresAt,
  )
}

private fun parseSecretRequestFields(array: JSONArray): List<SecretRequestField>? {
  if (array.length() == 0 || array.length() > 8) return null
  val fields = ArrayList<SecretRequestField>(array.length())
  for (index in 0 until array.length()) {
    val item = array.optJSONObject(index) ?: return null
    val id = (item.opt("id") as? String)
      ?.trim()
      ?.takeIf { it.isNotEmpty() && it.length <= 64 }
      ?: return null
    val label = (item.opt("label") as? String)
      ?.trim()
      ?.takeIf { it.isNotEmpty() && it.length <= 200 }
      ?: return null
    val placeholder = if (item.has("placeholder") && !item.isNull("placeholder")) {
      (item.opt("placeholder") as? String)
        ?.trim()
        ?.takeIf { it.isNotEmpty() && it.length <= 200 }
    } else null
    val required = if (item.has("required") && !item.isNull("required")) {
      item.optBoolean("required", true)
    } else true
    val secret = if (item.has("secret") && !item.isNull("secret")) {
      item.optBoolean("secret", true)
    } else true
    fields += SecretRequestField(
      id = id,
      label = label,
      placeholder = placeholder,
      required = required,
      secret = secret,
    )
  }
  return fields
}

fun mapSecretRequestHttpError(error: GatewayHttpException): SecretRequestSubmitException {
  val detail = error.detail?.trim()?.takeIf(String::isNotEmpty)
  val message = detail ?: when (error.status) {
    422 -> "Could not read the secret from 1Password. Unlock it and try again, or enter the value."
    403 -> "Password manager references are not permitted for this connection."
    409 -> "This secret request is no longer active."
    400 -> "Invalid secret submission."
    404 -> "Secret request not found."
    else -> "Could not save secret. Try again."
  }
  return SecretRequestSubmitException(
    status = error.status,
    serverCode = error.code,
    detail = detail,
    message = message,
    cause = error,
  )
}

internal fun listSecretRequestsWith(
  conversationId: String,
  isDraft: (String) -> Boolean,
  requestGet: (String) -> String,
): List<SecretRequestView> {
  require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
  if (isDraft(conversationId)) return emptyList()
  return parseSecretRequestsResponse(requestGet("/api/sessions/$conversationId/secret-requests"))
}

internal fun respondToSecretRequestWith(
  requestId: String,
  submission: SecretSubmission,
  requestPost: (path: String, method: String, body: String) -> String,
): SecretRequestView {
  val cleanId = requestId.trim()
  require(
    cleanId.isNotEmpty() &&
      cleanId.length <= 160 &&
      cleanId != "." &&
      cleanId != ".." &&
      cleanId.matches(Regex("[A-Za-z0-9_.:-]+")),
  ) { "INVALID_SECRET_REQUEST_ID" }
  val body = submission.toJson().toString()
  return try {
    parseSecretRequestResponseResult(
      requestPost("/api/secret-requests/$cleanId/responses", "POST", body),
    )
  } catch (error: GatewayHttpException) {
    throw mapSecretRequestHttpError(error)
  }
}
