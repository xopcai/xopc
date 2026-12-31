package ai.xopc.mobile.gateway

import java.net.URLEncoder
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

private val CONVERSATION_UUID_REGEX = Regex("[0-9a-fA-F-]{36}")
private val INTERACTION_ID_REGEX = Regex("[A-Za-z0-9_.:-]+")
private val SIMPLE_EMAIL_REGEX = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
private val ISO_DATE_REGEX = Regex("^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])$")
private val WHITESPACE_OR_NEWLINE_REGEX = Regex("[\\r\\n\\s]")

private val VALID_INPUT_PURPOSES = setOf(
  "account",
  "password",
  "new_password",
  "otp",
  "verification",
  "name",
  "phone",
  "email",
  "address",
  "id_number",
  "birth_date",
  "custom",
  "choice",
  "date",
)
private val VALID_INPUT_CONTROLS = setOf("text", "secret", "choice", "date")
private val VALID_INPUT_KEYBOARDS = setOf("default", "number", "phone", "email", "url")
private val VALID_INPUT_CATEGORIES = setOf("credential", "personal_info")
private val VALID_INPUT_MODES = setOf("form", "selection")
private val VALID_INPUT_STATUSES = setOf("init", "submitting", "filled", "invalid", "expired")
private val VALID_INPUT_OUTCOMES = setOf("submitted", "not_filled", "stale", "cancelled")
private val VALID_TAKEOVER_KINDS = setOf("captcha", "login", "payment", "other")
private val VALID_TAKEOVER_PHASES = setOf("pending", "controlling", "in_progress", "completed", "expired")

data class BrowserInputFieldDefinition(
  val key: String,
  val purpose: String,
  val control: String,
  val label: String,
  val required: Boolean,
  val keyboard: String? = null,
  val maxLength: Int? = null,
  val options: List<String> = emptyList(),
  val prefill: String? = null,
)

data class BrowserInputPickedSummaryItem(
  val label: String,
  val hint: String,
  val detail: String? = null,
)

data class BrowserInputFormView(
  val formId: String,
  val conversationId: String,
  val runId: String,
  val toolCallId: String,
  val revision: Int,
  val title: String,
  val message: String? = null,
  val siteOrigin: String,
  val siteHost: String,
  val category: String,
  val mode: String,
  val status: String,
  val outcome: String? = null,
  val saveOffered: Boolean = false,
  val pickedSummary: List<BrowserInputPickedSummaryItem> = emptyList(),
  val expiresAt: Long = 0L,
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
) {
  val isInit: Boolean get() = status == "init"
  val isActive: Boolean get() = status == "init" || status == "submitting"
  val isFilled: Boolean get() = status == "filled"
  val isExpired: Boolean get() = status == "expired" || status == "invalid"
  val isCredential: Boolean get() = category == "credential"
}

data class BrowserTakeoverView(
  val assistanceId: String,
  val conversationId: String,
  val runId: String,
  val toolCallId: String,
  val revision: Int,
  val kind: String,
  val title: String,
  val message: String,
  val amountText: String? = null,
  val phase: String,
  val site: String? = null,
  val url: String? = null,
  val driver: String? = null,
  val browserSessionId: String,
  val expiresAt: Long = 0L,
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
) {
  val isTerminal: Boolean get() = phase == "completed" || phase == "expired"
  val isActive: Boolean get() = phase == "controlling"
  val isInProgress: Boolean get() = phase == "in_progress"
  val isPayment: Boolean get() = kind == "payment"
}

data class BrowserInputSavedAccountOption(
  val itemId: String,
  val revision: Int,
  val label: String,
  val hint: String,
  val hasTotp: Boolean = false,
  val policy: String? = null,
)

data class BrowserInputGenericCredentialOption(
  val itemId: String,
  val revision: Int,
  val title: String,
  val accountHint: String? = null,
  val website: String? = null,
  val owner: String? = null,
  val hasTotp: Boolean = false,
)

data class BrowserInputSelectionOption(
  val optionId: String,
  val hint: String,
  val detail: String? = null,
  val staged: Boolean = false,
)

data class BrowserInputSelectionPage(
  val pageId: String,
  val purpose: String,
  val prompt: String,
  val otherLabel: String,
  val fieldKeys: List<String>,
  val options: List<BrowserInputSelectionOption> = emptyList(),
  val staged: BrowserInputSelectionOption? = null,
)

data class BrowserInputFormStartData(
  val formId: String,
  val revision: Int,
  val title: String,
  val message: String? = null,
  val siteOrigin: String,
  val siteHost: String,
  val category: String,
  val mode: String,
  val saveOffered: Boolean,
  val sensitiveOrigin: Boolean,
  val expiresAt: Long,
  val fields: List<BrowserInputFieldDefinition>,
  val savedAccountsPrompt: String? = null,
  val savedAccounts: List<BrowserInputSavedAccountOption> = emptyList(),
  val vaultCredentials: List<BrowserInputGenericCredentialOption> = emptyList(),
  val selectionIntro: String? = null,
  val selectionPages: List<BrowserInputSelectionPage> = emptyList(),
)

data class ConversationBrowserInteractionsPayload(
  val inputForms: List<BrowserInputFormView> = emptyList(),
  val takeovers: List<BrowserTakeoverView> = emptyList(),
)

data class BrowserInputStageResponse(
  val pageId: String,
  val optionId: String,
  val hint: String,
)

data class BrowserInputFieldResult(
  val key: String,
  val status: String,
)

data class BrowserInputSubmitResponse(
  val state: String,
  val view: BrowserInputFormView,
  val fields: List<BrowserInputFieldResult> = emptyList(),
  val pickerAnswers: Map<String, String> = emptyMap(),
)

data class BrowserInputSelectionChoice(
  val pageId: String,
  val optionId: String,
)

sealed interface BrowserInputSubmitPayload {
  fun toJson(): JSONObject

  data class Direct(
    val values: Map<String, String>,
    val saveToVault: Boolean = false,
  ) : BrowserInputSubmitPayload {
    override fun toJson(): JSONObject {
      val obj = JSONObject()
      values.forEach { (key, value) ->
        require(key.isNotBlank() && key.length <= 32) { "INVALID_FIELD_KEY" }
        require(value.length <= 4096) { "VALUE_TOO_LONG" }
        obj.put(key, value)
      }
      return JSONObject()
        .put("mode", "direct")
        .put("values", obj)
        .put("saveToVault", saveToVault)
    }

    override fun toString(): String = "Direct(keys=${values.keys}, saveToVault=$saveToVault)"
  }

  data class Saved(
    val itemId: String,
    val expectedRevision: Int? = null,
    val isTotp: Boolean = false,
  ) : BrowserInputSubmitPayload {
    override fun toJson(): JSONObject {
      val cleanId = itemId.trim()
      require(cleanId.isNotEmpty() && cleanId.length <= 120) { "INVALID_ITEM_ID" }
      return JSONObject()
        .put("mode", "saved")
        .put("itemId", cleanId)
        .apply {
          if (expectedRevision != null && expectedRevision > 0) put("expectedRevision", expectedRevision)
          if (isTotp) put("isTotp", true)
        }
    }

    override fun toString(): String = "Saved(itemId=$itemId, expectedRevision=$expectedRevision, isTotp=$isTotp)"
  }

  data class BindCredential(
    val credentialId: String,
    val expectedRevision: Int? = null,
  ) : BrowserInputSubmitPayload {
    override fun toJson(): JSONObject {
      val cleanId = credentialId.trim()
      require(cleanId.isNotEmpty() && cleanId.length <= 120) { "INVALID_CREDENTIAL_ID" }
      return JSONObject()
        .put("mode", "bind_credential")
        .put("credentialId", cleanId)
        .apply {
          if (expectedRevision != null && expectedRevision > 0) put("expectedRevision", expectedRevision)
        }
    }

    override fun toString(): String = "BindCredential(credentialId=$credentialId, expectedRevision=$expectedRevision)"
  }

  data class Selections(
    val selections: List<BrowserInputSelectionChoice>,
  ) : BrowserInputSubmitPayload {
    override fun toJson(): JSONObject {
      require(selections.isNotEmpty() && selections.size <= 8) { "INVALID_SELECTIONS" }
      val arr = JSONArray()
      selections.forEach { sel ->
        require(sel.pageId.isNotBlank() && sel.pageId.length <= 64) { "INVALID_PAGE_ID" }
        require(sel.optionId.isNotBlank() && sel.optionId.length <= 160) { "INVALID_OPTION_ID" }
        arr.put(JSONObject().put("pageId", sel.pageId).put("optionId", sel.optionId))
      }
      return JSONObject()
        .put("mode", "selections")
        .put("selections", arr)
    }

    override fun toString(): String = "Selections(pages=${selections.map { it.pageId }})"
  }
}

class BrowserInteractionApiException(
  val status: Int?,
  val serverCode: String?,
  val fieldKey: String?,
  message: String,
  cause: Throwable? = null,
) : Exception(message, cause)

data class BrowserInputFieldValidationResult(
  val ok: Boolean,
  val code: String? = null,
  val message: String? = null,
)

/**
 * Mirrors `validateBrowserInputFieldValue` in `packages/gateway-contract/src/browser-interactions.ts`.
 * Never trims `account`, `password`, or `new_password` because whitespace may be significant.
 */
fun validateBrowserInputFieldValue(
  field: BrowserInputFieldDefinition,
  rawValue: String,
): BrowserInputFieldValidationResult {
  if (rawValue.contains('\u0000')) {
    return BrowserInputFieldValidationResult(
      ok = false,
      code = "invalid_chars",
      message = "Input contains invalid characters.",
    )
  }
  val preserveWhitespace =
    field.purpose == "password" || field.purpose == "new_password" || field.purpose == "account"
  val effective = if (preserveWhitespace) rawValue else rawValue.trim()

  if (effective.isEmpty()) {
    if (!field.required) return BrowserInputFieldValidationResult(ok = true)
    return BrowserInputFieldValidationResult(
      ok = false,
      code = "required",
      message = "This field is required.",
    )
  }

  if (rawValue.length > 4096) {
    return BrowserInputFieldValidationResult(
      ok = false,
      code = "value_too_long",
      message = "Value exceeds the maximum length of 4096 characters.",
    )
  }
  val maxLen = field.maxLength
  if (maxLen != null && rawValue.length > maxLen) {
    return BrowserInputFieldValidationResult(
      ok = false,
      code = "value_too_long",
      message = "Value exceeds the maximum length of $maxLen characters.",
    )
  }

  if (field.purpose == "email") {
    val trimmed = rawValue.trim()
    val parts = trimmed.split('@')
    if (
      parts.size != 2 ||
      !SIMPLE_EMAIL_REGEX.matches(trimmed) ||
      trimmed != rawValue ||
      WHITESPACE_OR_NEWLINE_REGEX.containsMatchIn(trimmed) ||
      parts[1].startsWith('.') ||
      parts[1].endsWith('.') ||
      parts[1].contains("..")
    ) {
      return BrowserInputFieldValidationResult(
        ok = false,
        code = "invalid_email",
        message = "Enter a valid email address.",
      )
    }
  }

  if (field.purpose == "date") {
    val trimmed = rawValue.trim()
    if (!ISO_DATE_REGEX.matches(trimmed)) {
      return BrowserInputFieldValidationResult(
        ok = false,
        code = "invalid_date",
        message = "Enter a valid date (YYYY-MM-DD).",
      )
    }
  }

  if (field.purpose == "choice") {
    if (field.options.isEmpty() || rawValue !in field.options) {
      return BrowserInputFieldValidationResult(
        ok = false,
        code = "invalid_choice",
        message = "Select one of the available options.",
      )
    }
  }

  return BrowserInputFieldValidationResult(ok = true)
}

/** Revision-guarded upsert for browser input forms: ignores stale revisions. */
fun upsertBrowserInputForm(
  existing: List<BrowserInputFormView>,
  incoming: BrowserInputFormView,
): List<BrowserInputFormView> {
  val index = existing.indexOfFirst { it.formId == incoming.formId }
  if (index < 0) return existing + incoming
  val prev = existing[index]
  if (prev.revision > incoming.revision) return existing
  return existing.toMutableList().apply { this[index] = incoming }
}

/** Revision-guarded upsert for browser takeover cards: ignores stale revisions and completed-phase regressions. */
fun upsertBrowserTakeover(
  existing: List<BrowserTakeoverView>,
  incoming: BrowserTakeoverView,
): List<BrowserTakeoverView> {
  val index = existing.indexOfFirst { it.assistanceId == incoming.assistanceId }
  if (index < 0) return existing + incoming
  val prev = existing[index]
  if (prev.revision > incoming.revision) return existing
  if (prev.phase == "completed" && !incoming.isTerminal) return existing
  return existing.toMutableList().apply { this[index] = incoming }
}

private fun JSONObject.optPresentString(key: String): String? =
  if (has(key) && !isNull(key)) {
    (opt(key) as? String)?.takeIf { it.isNotBlank() && it != "null" }
  } else null

fun parseBrowserInputFieldDefinition(obj: JSONObject): BrowserInputFieldDefinition? {
  val key = obj.optPresentString("key") ?: return null
  val purpose = obj.optPresentString("purpose")?.takeIf { it in VALID_INPUT_PURPOSES } ?: return null
  val control = obj.optPresentString("control")?.takeIf { it in VALID_INPUT_CONTROLS } ?: return null
  val label = obj.optPresentString("label") ?: return null
  val required = obj.optBoolean("required", true)
  val keyboard = obj.optPresentString("keyboard")?.takeIf { it in VALID_INPUT_KEYBOARDS }
  val maxLength = if (obj.has("maxLength") && !obj.isNull("maxLength")) {
    obj.optInt("maxLength", -1).takeIf { it > 0 }
  } else null
  val options = obj.optJSONArray("options")?.let { arr ->
    buildList {
      for (i in 0 until arr.length()) {
        val v = arr.optString(i).takeIf(String::isNotBlank)
        if (v != null) add(v)
      }
    }
  } ?: emptyList()
  val prefill = obj.optPresentString("prefill")
  return BrowserInputFieldDefinition(
    key = key,
    purpose = purpose,
    control = control,
    label = label,
    required = required,
    keyboard = keyboard,
    maxLength = maxLength,
    options = options,
    prefill = prefill,
  )
}

fun parseBrowserInputFormView(obj: JSONObject): BrowserInputFormView? {
  val formId = obj.optPresentString("formId") ?: return null
  val conversationId = obj.optPresentString("conversationId") ?: return null
  val runId = obj.optPresentString("runId") ?: return null
  val toolCallId = obj.optPresentString("toolCallId") ?: return null
  val revision = obj.optInt("revision", 0).takeIf { it > 0 } ?: return null
  val title = obj.optPresentString("title") ?: return null
  val siteOrigin = obj.optPresentString("siteOrigin") ?: return null
  val siteHost = obj.optPresentString("siteHost") ?: return null
  val category = obj.optPresentString("category")?.takeIf { it in VALID_INPUT_CATEGORIES } ?: return null
  val mode = obj.optPresentString("mode")?.takeIf { it in VALID_INPUT_MODES } ?: return null
  val status = obj.optPresentString("status")?.takeIf { it in VALID_INPUT_STATUSES } ?: return null
  val outcome = obj.optPresentString("outcome")?.takeIf { it in VALID_INPUT_OUTCOMES }
  val pickedSummary = obj.optJSONArray("pickedSummary")?.let { arr ->
    buildList {
      for (i in 0 until arr.length()) {
        val item = arr.optJSONObject(i) ?: continue
        val lbl = item.optPresentString("label") ?: continue
        val hint = item.optPresentString("hint") ?: continue
        add(BrowserInputPickedSummaryItem(label = lbl, hint = hint, detail = item.optPresentString("detail")))
      }
    }
  } ?: emptyList()
  return BrowserInputFormView(
    formId = formId,
    conversationId = conversationId,
    runId = runId,
    toolCallId = toolCallId,
    revision = revision,
    title = title,
    message = obj.optPresentString("message"),
    siteOrigin = siteOrigin,
    siteHost = siteHost,
    category = category,
    mode = mode,
    status = status,
    outcome = outcome,
    saveOffered = obj.optBoolean("saveOffered", false),
    pickedSummary = pickedSummary,
    expiresAt = obj.optLong("expiresAt", 0L).coerceAtLeast(0L),
    createdAt = obj.optLong("createdAt", 0L).coerceAtLeast(0L),
    updatedAt = obj.optLong("updatedAt", 0L).coerceAtLeast(0L),
  )
}

fun parseBrowserTakeoverView(obj: JSONObject): BrowserTakeoverView? {
  val assistanceId = obj.optPresentString("assistanceId") ?: return null
  val conversationId = obj.optPresentString("conversationId") ?: return null
  val runId = obj.optPresentString("runId") ?: return null
  val toolCallId = obj.optPresentString("toolCallId") ?: return null
  val revision = obj.optInt("revision", 0).takeIf { it > 0 } ?: return null
  val kind = obj.optPresentString("kind")?.takeIf { it in VALID_TAKEOVER_KINDS } ?: return null
  val title = obj.optPresentString("title") ?: return null
  val message = obj.optPresentString("message") ?: return null
  val phase = obj.optPresentString("phase")?.takeIf { it in VALID_TAKEOVER_PHASES } ?: return null
  val browserSessionId = obj.optPresentString("browserSessionId") ?: return null
  return BrowserTakeoverView(
    assistanceId = assistanceId,
    conversationId = conversationId,
    runId = runId,
    toolCallId = toolCallId,
    revision = revision,
    kind = kind,
    title = title,
    message = message,
    amountText = obj.optPresentString("amountText"),
    phase = phase,
    site = obj.optPresentString("site"),
    url = obj.optPresentString("url"),
    driver = obj.optPresentString("driver"),
    browserSessionId = browserSessionId,
    expiresAt = obj.optLong("expiresAt", 0L).coerceAtLeast(0L),
    createdAt = obj.optLong("createdAt", 0L).coerceAtLeast(0L),
    updatedAt = obj.optLong("updatedAt", 0L).coerceAtLeast(0L),
  )
}

private fun parseSelectionOption(obj: JSONObject?): BrowserInputSelectionOption? {
  if (obj == null) return null
  val optionId = obj.optPresentString("optionId") ?: return null
  val hint = obj.optPresentString("hint") ?: return null
  return BrowserInputSelectionOption(
    optionId = optionId,
    hint = hint,
    detail = obj.optPresentString("detail"),
    staged = obj.optBoolean("staged", false),
  )
}

fun parseBrowserInputFormStartData(obj: JSONObject): BrowserInputFormStartData? {
  val formId = obj.optPresentString("formId") ?: return null
  val revision = obj.optInt("revision", 0).takeIf { it > 0 } ?: return null
  val title = obj.optPresentString("title") ?: return null
  val siteOrigin = obj.optPresentString("siteOrigin") ?: return null
  val siteHost = obj.optPresentString("siteHost") ?: return null
  val category = obj.optPresentString("category")?.takeIf { it in VALID_INPUT_CATEGORIES } ?: return null
  val mode = obj.optPresentString("mode")?.takeIf { it in VALID_INPUT_MODES } ?: return null
  val fieldsArray = obj.optJSONArray("fields") ?: return null
  val fields = buildList {
    for (i in 0 until fieldsArray.length()) {
      fieldsArray.optJSONObject(i)?.let(::parseBrowserInputFieldDefinition)?.let(::add)
    }
  }
  if (fields.isEmpty()) return null

  val savedAccounts = obj.optJSONArray("savedAccounts")?.let { arr ->
    buildList {
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        val itemId = row.optPresentString("itemId") ?: continue
        val itemRev = row.optInt("revision", 1).coerceAtLeast(1)
        val label = row.optPresentString("label") ?: continue
        val hint = row.optPresentString("hint") ?: continue
        add(
          BrowserInputSavedAccountOption(
            itemId = itemId,
            revision = itemRev,
            label = label,
            hint = hint,
            hasTotp = row.optBoolean("hasTotp", false),
            policy = row.optPresentString("policy"),
          ),
        )
      }
    }
  } ?: emptyList()

  val vaultCredentials = obj.optJSONArray("vaultCredentials")?.let { arr ->
    buildList {
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        val itemId = row.optPresentString("itemId") ?: continue
        val itemRev = row.optInt("revision", 1).coerceAtLeast(1)
        val credTitle = row.optPresentString("title") ?: continue
        add(
          BrowserInputGenericCredentialOption(
            itemId = itemId,
            revision = itemRev,
            title = credTitle,
            accountHint = row.optPresentString("accountHint"),
            website = row.optPresentString("website"),
            owner = row.optPresentString("owner"),
            hasTotp = row.optBoolean("hasTotp", false),
          ),
        )
      }
    }
  } ?: emptyList()

  val selectionPages = obj.optJSONArray("selectionPages")?.let { arr ->
    buildList {
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        val pageId = row.optPresentString("pageId") ?: continue
        val purpose = row.optPresentString("purpose")?.takeIf { it in VALID_INPUT_PURPOSES } ?: continue
        val prompt = row.optPresentString("prompt") ?: continue
        val otherLabel = row.optPresentString("otherLabel") ?: continue
        val keyArr = row.optJSONArray("fieldKeys") ?: continue
        val fieldKeys = buildList {
          for (j in 0 until keyArr.length()) {
            keyArr.optString(j).takeIf(String::isNotBlank)?.let(::add)
          }
        }
        if (fieldKeys.isEmpty()) continue
        val options = row.optJSONArray("options")?.let { optArr ->
          buildList {
            for (j in 0 until optArr.length()) {
              parseSelectionOption(optArr.optJSONObject(j))?.let(::add)
            }
          }
        } ?: emptyList()
        add(
          BrowserInputSelectionPage(
            pageId = pageId,
            purpose = purpose,
            prompt = prompt,
            otherLabel = otherLabel,
            fieldKeys = fieldKeys,
            options = options,
            staged = parseSelectionOption(row.optJSONObject("staged")),
          ),
        )
      }
    }
  } ?: emptyList()

  return BrowserInputFormStartData(
    formId = formId,
    revision = revision,
    title = title,
    message = obj.optPresentString("message"),
    siteOrigin = siteOrigin,
    siteHost = siteHost,
    category = category,
    mode = mode,
    saveOffered = obj.optBoolean("saveOffered", false),
    sensitiveOrigin = obj.optBoolean("sensitiveOrigin", false),
    expiresAt = obj.optLong("expiresAt", 0L).coerceAtLeast(0L),
    fields = fields,
    savedAccountsPrompt = obj.optPresentString("savedAccountsPrompt"),
    savedAccounts = savedAccounts,
    vaultCredentials = vaultCredentials,
    selectionIntro = obj.optPresentString("selectionIntro"),
    selectionPages = selectionPages,
  )
}

fun parseConversationBrowserInteractionsPayload(raw: String): ConversationBrowserInteractionsPayload {
  val root = JSONObject(raw)
  val payload = root.optJSONObject("payload") ?: root
  val formsArr = payload.optJSONArray("inputForms")
  val forms = buildList {
    if (formsArr != null) {
      for (i in 0 until formsArr.length()) {
        formsArr.optJSONObject(i)?.let(::parseBrowserInputFormView)?.let(::add)
      }
    }
  }
  val takeoversArr = payload.optJSONArray("takeovers")
  val takeovers = buildList {
    if (takeoversArr != null) {
      for (i in 0 until takeoversArr.length()) {
        takeoversArr.optJSONObject(i)?.let(::parseBrowserTakeoverView)?.let(::add)
      }
    }
  }
  return ConversationBrowserInteractionsPayload(inputForms = forms, takeovers = takeovers)
}

fun parseBrowserInputStageResponse(raw: String): BrowserInputStageResponse {
  val root = JSONObject(raw)
  require(root.optBoolean("ok")) { "INVALID_STAGE_RESPONSE" }
  val payload = root.optJSONObject("payload") ?: throw IllegalArgumentException("INVALID_STAGE_RESPONSE")
  val pageId = payload.optPresentString("pageId") ?: throw IllegalArgumentException("INVALID_STAGE_RESPONSE")
  val optionId = payload.optPresentString("optionId") ?: throw IllegalArgumentException("INVALID_STAGE_RESPONSE")
  val hint = payload.optPresentString("hint") ?: throw IllegalArgumentException("INVALID_STAGE_RESPONSE")
  return BrowserInputStageResponse(pageId = pageId, optionId = optionId, hint = hint)
}

fun parseBrowserInputSubmitResponse(raw: String): BrowserInputSubmitResponse {
  val root = JSONObject(raw)
  require(root.optBoolean("ok")) { "INVALID_SUBMIT_RESPONSE" }
  val payload = root.optJSONObject("payload") ?: throw IllegalArgumentException("INVALID_SUBMIT_RESPONSE")
  val state = payload.optPresentString("state") ?: throw IllegalArgumentException("INVALID_SUBMIT_RESPONSE")
  val viewObj = payload.optJSONObject("view") ?: throw IllegalArgumentException("INVALID_SUBMIT_RESPONSE")
  val view = parseBrowserInputFormView(viewObj) ?: throw IllegalArgumentException("INVALID_SUBMIT_RESPONSE")
  val fields = payload.optJSONArray("fields")?.let { arr ->
    buildList {
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        val key = row.optPresentString("key") ?: continue
        val st = row.optPresentString("status") ?: continue
        add(BrowserInputFieldResult(key = key, status = st))
      }
    }
  } ?: emptyList()
  val pickerAnswers = payload.optJSONObject("pickerAnswers")?.let { obj ->
    buildMap {
      val keys = obj.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        put(k, obj.optString(k))
      }
    }
  } ?: emptyMap()
  return BrowserInputSubmitResponse(
    state = state,
    view = view,
    fields = fields,
    pickerAnswers = pickerAnswers,
  )
}

fun mapBrowserInteractionHttpError(error: GatewayHttpException): BrowserInteractionApiException {
  val parsed = error.body?.takeIf(String::isNotBlank)?.let { raw ->
    runCatching { JSONObject(raw) }.getOrNull()
  }
  val serverCode = parsed?.optPresentString("code")
    ?: parsed?.optJSONObject("error")?.optPresentString("code")
    ?: error.code
  val fieldKey = parsed?.optPresentString("fieldKey")
  val serverMessage = parsed?.optPresentString("error")
    ?: parsed?.optJSONObject("error")?.optPresentString("message")
    ?: error.detail?.trim()?.takeIf(String::isNotEmpty)
  val message = serverMessage ?: when (error.status) {
    409 -> "This browser interaction is no longer active."
    404 -> "Browser interaction was not found."
    400 -> "Invalid browser interaction request."
    403 -> "Browser interaction is not authorized."
    else -> "Browser interaction request failed."
  }
  return BrowserInteractionApiException(
    status = error.status,
    serverCode = serverCode,
    fieldKey = fieldKey,
    message = message,
    cause = error,
  )
}

private fun validateInteractionId(raw: String, errorName: String): String {
  val clean = raw.trim()
  require(
    clean.isNotEmpty() &&
      clean.length <= 160 &&
      clean != "." &&
      clean != ".." &&
      INTERACTION_ID_REGEX.matches(clean),
  ) { errorName }
  return clean
}

internal fun listBrowserInteractionsWith(
  conversationId: String,
  isDraft: (String) -> Boolean,
  requestGet: (String) -> String,
): ConversationBrowserInteractionsPayload {
  require(CONVERSATION_UUID_REGEX.matches(conversationId)) { "INVALID_CONVERSATION_ID" }
  if (isDraft(conversationId)) return ConversationBrowserInteractionsPayload()
  val encoded = URLEncoder.encode(conversationId, "UTF-8")
  return parseConversationBrowserInteractionsPayload(
    requestGet("/api/browser/conversations/$encoded/interactions"),
  )
}

internal fun peekBrowserInputFormWith(
  formId: String,
  requestPost: (path: String, method: String, body: String) -> String,
): BrowserInputFormStartData {
  val cleanId = validateInteractionId(formId, "INVALID_FORM_ID")
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    val raw = requestPost("/api/browser/input-forms/$encoded/peek", "POST", "")
    val root = JSONObject(raw)
    require(root.optBoolean("ok")) { "INVALID_PEEK_RESPONSE" }
    val payload = root.optJSONObject("payload") ?: throw IllegalArgumentException("INVALID_PEEK_RESPONSE")
    parseBrowserInputFormStartData(payload) ?: throw IllegalArgumentException("INVALID_PEEK_RESPONSE")
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}

internal fun startBrowserInputFormWith(
  formId: String,
  requestPost: (path: String, method: String, body: String) -> String,
): BrowserInputFormStartData {
  val cleanId = validateInteractionId(formId, "INVALID_FORM_ID")
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    val raw = requestPost("/api/browser/input-forms/$encoded/start", "POST", "")
    val root = JSONObject(raw)
    require(root.optBoolean("ok")) { "INVALID_START_RESPONSE" }
    val payload = root.optJSONObject("payload") ?: throw IllegalArgumentException("INVALID_START_RESPONSE")
    parseBrowserInputFormStartData(payload) ?: throw IllegalArgumentException("INVALID_START_RESPONSE")
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}

internal fun stageBrowserInputFormPageWith(
  formId: String,
  pageId: String,
  values: Map<String, String>,
  saveToVault: Boolean,
  requestPost: (path: String, method: String, body: String) -> String,
): BrowserInputStageResponse {
  val cleanId = validateInteractionId(formId, "INVALID_FORM_ID")
  val cleanPageId = pageId.trim()
  require(cleanPageId.isNotEmpty() && cleanPageId.length <= 64) { "INVALID_PAGE_ID" }
  val valuesObj = JSONObject()
  values.forEach { (k, v) ->
    require(k.isNotBlank() && k.length <= 32) { "INVALID_FIELD_KEY" }
    require(v.length <= 4096) { "VALUE_TOO_LONG" }
    valuesObj.put(k, v)
  }
  val body = JSONObject()
    .put("pageId", cleanPageId)
    .put("values", valuesObj)
    .put("saveToVault", saveToVault)
    .toString()
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    parseBrowserInputStageResponse(
      requestPost("/api/browser/input-forms/$encoded/stage", "POST", body),
    )
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}

internal fun submitBrowserInputFormWith(
  formId: String,
  payload: BrowserInputSubmitPayload,
  idempotencyKey: String = UUID.randomUUID().toString(),
  requestPostWithHeaders: (path: String, method: String, body: String, headers: Map<String, String>) -> String,
): BrowserInputSubmitResponse {
  val cleanId = validateInteractionId(formId, "INVALID_FORM_ID")
  val cleanKey = idempotencyKey.trim()
  require(CONVERSATION_UUID_REGEX.matches(cleanKey)) { "INVALID_IDEMPOTENCY_KEY" }
  val body = payload.toJson().toString()
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    parseBrowserInputSubmitResponse(
      requestPostWithHeaders(
        "/api/browser/input-forms/$encoded/submit",
        "POST",
        body,
        mapOf("Idempotency-Key" to cleanKey),
      ),
    )
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}

internal fun openBrowserTakeoverWith(
  assistanceId: String,
  conversationId: String,
  clientId: String? = null,
  autoAcquireControl: Boolean = false,
  requestPost: (path: String, method: String, body: String) -> String,
): BrowserTakeoverView {
  val cleanId = validateInteractionId(assistanceId, "INVALID_ASSISTANCE_ID")
  require(conversationId.isNotBlank() && conversationId.length <= 160) { "INVALID_CONVERSATION_ID" }
  val body = JSONObject()
    .put("conversationId", conversationId)
    .put("autoAcquireControl", autoAcquireControl)
    .apply {
      if (!clientId.isNullOrBlank()) put("clientId", clientId)
    }
    .toString()
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    val raw = requestPost("/api/browser/takeover/$encoded/open", "POST", body)
    val root = JSONObject(raw)
    require(root.optBoolean("ok")) { "INVALID_TAKEOVER_RESPONSE" }
    val takeoverObj = root.optJSONObject("payload")?.optJSONObject("takeover")
      ?: throw IllegalArgumentException("INVALID_TAKEOVER_RESPONSE")
    parseBrowserTakeoverView(takeoverObj) ?: throw IllegalArgumentException("INVALID_TAKEOVER_RESPONSE")
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}

internal fun dismissBrowserTakeoverWith(
  assistanceId: String,
  conversationId: String,
  clientId: String? = null,
  requestPost: (path: String, method: String, body: String) -> String,
): BrowserTakeoverView? {
  val cleanId = validateInteractionId(assistanceId, "INVALID_ASSISTANCE_ID")
  require(conversationId.isNotBlank() && conversationId.length <= 160) { "INVALID_CONVERSATION_ID" }
  val body = JSONObject()
    .put("conversationId", conversationId)
    .apply {
      if (!clientId.isNullOrBlank()) put("clientId", clientId)
    }
    .toString()
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    val raw = requestPost("/api/browser/takeover/$encoded/dismiss", "POST", body)
    val root = JSONObject(raw)
    require(root.optBoolean("ok")) { "INVALID_TAKEOVER_RESPONSE" }
    val takeoverObj = root.optJSONObject("payload")?.optJSONObject("takeover") ?: return null
    parseBrowserTakeoverView(takeoverObj)
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}

internal fun completeBrowserTakeoverWith(
  assistanceId: String,
  conversationId: String,
  clientId: String? = null,
  requestPost: (path: String, method: String, body: String) -> String,
): BrowserTakeoverView {
  val cleanId = validateInteractionId(assistanceId, "INVALID_ASSISTANCE_ID")
  require(conversationId.isNotBlank() && conversationId.length <= 160) { "INVALID_CONVERSATION_ID" }
  val body = JSONObject()
    .put("conversationId", conversationId)
    .apply {
      if (!clientId.isNullOrBlank()) put("clientId", clientId)
    }
    .toString()
  val encoded = URLEncoder.encode(cleanId, "UTF-8")
  return try {
    val raw = requestPost("/api/browser/takeover/$encoded/complete", "POST", body)
    val root = JSONObject(raw)
    require(root.optBoolean("ok")) { "INVALID_TAKEOVER_RESPONSE" }
    val takeoverObj = root.optJSONObject("payload")?.optJSONObject("takeover")
      ?: throw IllegalArgumentException("INVALID_TAKEOVER_RESPONSE")
    parseBrowserTakeoverView(takeoverObj) ?: throw IllegalArgumentException("INVALID_TAKEOVER_RESPONSE")
  } catch (error: GatewayHttpException) {
    throw mapBrowserInteractionHttpError(error)
  }
}
