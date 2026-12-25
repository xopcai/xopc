package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SecretRequestModelsTest {
  @Test
  fun parsesSingleAndMultiFieldSecretRequests() {
    val raw = """
      {
        "requests": [
          {
            "requestId": "sr-1",
            "conversationId": "11111111-1111-1111-1111-111111111111",
            "runId": "run-1",
            "toolCallId": "call-1",
            "label": "OpenAI API Key",
            "reason": "Needed to call OpenAI.",
            "url": "https://platform.openai.com/api-keys",
            "placeholder": "sk-...",
            "delivery": "tool",
            "status": "pending",
            "supportsReference": true,
            "createdAt": 1000,
            "updatedAt": 1000
          },
          {
            "requestId": "sr-2",
            "conversationId": "11111111-1111-1111-1111-111111111111",
            "runId": "run-2",
            "toolCallId": "call-2",
            "label": "SMTP Credentials",
            "reason": "Configure outbound mail.",
            "delivery": "file",
            "fields": [
              { "id": "username", "label": "Username", "secret": false },
              { "id": "password", "label": "Password", "required": true },
              { "id": "note", "label": "Note", "required": false, "secret": false }
            ],
            "status": "saved",
            "supportsReference": true,
            "createdAt": 2000,
            "updatedAt": 3000,
            "expiresAt": 86400000
          }
        ]
      }
    """.trimIndent()

    val parsed = parseSecretRequestsResponse(raw)
    assertEquals(2, parsed.size)

    val first = parsed[0]
    assertTrue(first.isPending)
    assertTrue(first.canUseReference)
    assertEquals("platform.openai.com", first.validatedPageLink?.host)
    assertEquals("https://platform.openai.com/api-keys", first.url)

    val second = parsed[1]
    assertFalse(second.isPending)
    // Multi-field requests cannot use a single password-manager reference.
    assertFalse(second.canUseReference)
    assertEquals("file", second.delivery)
    assertEquals(3, second.fields.size)
    assertFalse(second.fields[0].secret)
    assertTrue(second.fields[0].required)
    assertTrue(second.fields[1].secret)
    assertFalse(second.fields[2].required)
    assertEquals(86400000L, second.expiresAt)
  }

  @Test
  fun validatesExternalSecretPageUrlsStrictly() {
    assertEquals("https://example.com/tokens", validateSecretPageUrl("  https://example.com/tokens  "))
    assertEquals("http://localhost:3000/login", validateSecretPageUrl("http://localhost:3000/login"))
    assertEquals("example.com", parseSecretPageLink("https://example.com/keys")?.host)

    for (unsafe in listOf(
      null,
      "",
      "   ",
      "javascript:alert(1)",
      "data:text/html,<script>",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "https:///no-host",
      "https://user:pass@example.com/login",
      "https://example.com/\nnewline",
    )) {
      assertNull("Expected rejection for $unsafe", validateSecretPageUrl(unsafe))
    }

    val obj = JSONObject()
      .put("requestId", "sr-unsafe")
      .put("conversationId", "conv-1")
      .put("runId", "run-1")
      .put("toolCallId", "call-1")
      .put("label", "Token")
      .put("reason", "Auth")
      .put("url", "javascript:alert(1)")
      .put("delivery", "tool")
      .put("status", "pending")
      .put("supportsReference", false)
    val sanitized = parseSecretRequestView(obj)
    assertNotNull(sanitized)
    assertNull(sanitized!!.url)
  }

  @Test
  fun encodesSecretSubmissionPayloadsAndRedactsToString() {
    val single = SecretSubmission.SaveValue("  sk-live-secret  ")
    val singleJson = single.toJson()
    assertEquals("save", singleJson.getString("action"))
    assertEquals("  sk-live-secret  ", singleJson.getString("value"))
    assertFalse(singleJson.has("values"))
    assertFalse(singleJson.has("reference"))
    assertFalse(single.toString().contains("sk-live-secret"))

    val multi = SecretSubmission.SaveValues(mapOf("user" to "alice", "pass" to "s3cr3t"))
    val multiJson = multi.toJson()
    assertEquals("save", multiJson.getString("action"))
    assertEquals("alice", multiJson.getJSONObject("values").getString("user"))
    assertEquals("s3cr3t", multiJson.getJSONObject("values").getString("pass"))
    assertFalse(multi.toString().contains("s3cr3t"))

    val ref = SecretSubmission.SaveReference(SECRET_PROVIDER_ONE_PASSWORD, "op://Private/OpenAI/credential")
    val refJson = ref.toJson()
    assertEquals("save", refJson.getString("action"))
    assertEquals("one_password", refJson.getJSONObject("reference").getString("provider"))
    assertEquals("op://Private/OpenAI/credential", refJson.getJSONObject("reference").getString("reference"))
    assertFalse(ref.toString().contains("op://Private"))

    assertEquals("decline", SecretSubmission.Decline.toJson().getString("action"))
  }

  @Test
  fun rejectsInvalidSecretValuesAndOnePasswordReferences() {
    assertThrows(IllegalArgumentException::class.java) {
      SecretSubmission.SaveValue("   ").toJson()
    }
    assertThrows(IllegalArgumentException::class.java) {
      SecretSubmission.SaveValue("a".repeat(32_769)).toJson()
    }
    assertThrows(IllegalArgumentException::class.java) {
      SecretSubmission.SaveValues(emptyMap()).toJson()
    }
    assertThrows(IllegalArgumentException::class.java) {
      SecretSubmission.SaveReference("one_password", "not-an-op-ref").toJson()
    }
    assertThrows(IllegalArgumentException::class.java) {
      SecretSubmission.SaveReference("one_password", "op://vault/item/field\ninjected").toJson()
    }
    assertTrue(isValidOnePasswordReference("op://Vault/Item/Section/Field?attribute=otp"))
    assertFalse(isValidOnePasswordReference("op://VaultOnly/Item"))
  }

  @Test
  fun gatesMultiFieldSaveAndOmitsBlankOptionalFields() {
    val request = SecretRequestView(
      requestId = "sr-multi",
      conversationId = "11111111-1111-1111-1111-111111111111",
      runId = "run-1",
      toolCallId = "call-1",
      label = "Database",
      reason = "Connect to DB",
      delivery = "file",
      fields = listOf(
        SecretRequestField(id = "user", label = "User", required = true, secret = false),
        SecretRequestField(id = "pass", label = "Password", required = true, secret = true),
        SecretRequestField(id = "extra", label = "Extra", required = false, secret = false),
      ),
      status = "pending",
      supportsReference = true,
    )

    assertFalse(request.canUseReference)
    assertFalse(canSaveSecretRequest(request, useReference = false, values = mapOf("user" to "admin"), reference = ""))
    assertTrue(
      canSaveSecretRequest(
        request,
        useReference = false,
        values = mapOf("user" to "admin", "pass" to "pw", "extra" to "   "),
        reference = "",
      ),
    )

    val submission = buildSecretValuesSubmission(
      request,
      mapOf("user" to "admin", "pass" to "pw", "extra" to "   "),
    ) as SecretSubmission.SaveValues
    assertEquals(mapOf("user" to "admin", "pass" to "pw"), submission.values)
  }

  @Test
  fun rejectsMalformedOrBlankFieldsArrayWithoutEnablingReference() {
    val basePayload = """
      {
        "requestId": "sr-malformed",
        "conversationId": "11111111-1111-1111-1111-111111111111",
        "runId": "run-1",
        "toolCallId": "call-1",
        "label": "Database",
        "reason": "Connect to DB",
        "delivery": "tool",
        "status": "pending",
        "supportsReference": true,
        "createdAt": 1000,
        "updatedAt": 1000
      }
    """.trimIndent()

    val blankLabelObj = JSONObject(basePayload).put(
      "fields",
      org.json.JSONArray().put(JSONObject().put("id", "f1").put("label", "  ")),
    )
    val blankLabelParsed = parseSecretRequestView(blankLabelObj)
    assertNull(blankLabelParsed)
    assertFalse(blankLabelParsed?.canUseReference == true)

    val blankIdObj = JSONObject(basePayload).put(
      "fields",
      org.json.JSONArray().put(JSONObject().put("id", "  ").put("label", "Username")),
    )
    assertNull(parseSecretRequestView(blankIdObj))

    val mixedValidAndBlankObj = JSONObject(basePayload).put(
      "fields",
      org.json.JSONArray()
        .put(JSONObject().put("id", "user").put("label", "Username"))
        .put(JSONObject().put("id", "pass").put("label", "   ")),
    )
    assertNull(parseSecretRequestView(mixedValidAndBlankObj))

    val emptyFieldsArrayObj = JSONObject(basePayload).put("fields", org.json.JSONArray())
    assertNull(parseSecretRequestView(emptyFieldsArrayObj))

    val nonArrayFieldsObj = JSONObject(basePayload).put("fields", "invalid")
    assertNull(parseSecretRequestView(nonArrayFieldsObj))

    val listFromMalformed = parseSecretRequestsResponse(
      JSONObject().put("requests", org.json.JSONArray().put(blankLabelObj)).toString(),
    )
    assertTrue(listFromMalformed.isEmpty())

    // Valid single-value requests with null or omitted fields still allow reference mode.
    val nullFieldsObj = JSONObject(basePayload).put("fields", JSONObject.NULL)
    val nullFieldsParsed = parseSecretRequestView(nullFieldsObj)
    assertNotNull(nullFieldsParsed)
    assertTrue(nullFieldsParsed!!.fields.isEmpty())
    assertTrue(nullFieldsParsed.canUseReference)
  }
}
