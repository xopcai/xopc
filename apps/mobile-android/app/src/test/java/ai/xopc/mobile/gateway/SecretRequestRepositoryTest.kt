package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SecretRequestRepositoryTest {
  private val conversationId = "11111111-1111-1111-1111-111111111111"

  @Test
  fun listSecretRequestsSkipsDraftsAndReturnsAuthoritativeSupportsReference() {
    var networkCalled = false
    val draftResult = listSecretRequestsWith(
      conversationId = conversationId,
      isDraft = { true },
      requestGet = {
        networkCalled = true
        """{"requests":[]}"""
      },
    )
    assertTrue(draftResult.isEmpty())
    assertFalse(networkCalled)

    var requestedPath: String? = null
    val result = listSecretRequestsWith(
      conversationId = conversationId,
      isDraft = { false },
      requestGet = { path ->
        requestedPath = path
        """
          {
            "requests": [
              {
                "requestId": "sr-10",
                "conversationId": "$conversationId",
                "runId": "run-10",
                "toolCallId": "call-10",
                "label": "GitHub Token",
                "reason": "Read private repo",
                "delivery": "tool",
                "status": "pending",
                "supportsReference": false,
                "createdAt": 100,
                "updatedAt": 100
              }
            ]
          }
        """.trimIndent()
      },
    )
    assertEquals("/api/sessions/$conversationId/secret-requests", requestedPath)
    assertEquals(1, result.size)
    assertFalse(result[0].supportsReference)
    assertFalse(result[0].canUseReference)
  }

  @Test
  fun respondToSecretRequestParsesSavedAndDeclinedResponses() {
    var capturedPath: String? = null
    var capturedMethod: String? = null
    var capturedBody: String? = null

    val saved = respondToSecretRequestWith(
      requestId = "sr-10",
      submission = SecretSubmission.SaveValue("ghp_123456"),
      requestPost = { path, method, body ->
        capturedPath = path
        capturedMethod = method
        capturedBody = body
        """
          {
            "ok": true,
            "request": {
              "requestId": "sr-10",
              "conversationId": "$conversationId",
              "runId": "run-10",
              "toolCallId": "call-10",
              "label": "GitHub Token",
              "reason": "Read private repo",
              "delivery": "tool",
              "status": "saved",
              "supportsReference": true,
              "createdAt": 100,
              "updatedAt": 200
            }
          }
        """.trimIndent()
      },
    )
    assertEquals("/api/secret-requests/sr-10/responses", capturedPath)
    assertEquals("POST", capturedMethod)
    assertEquals("save", JSONObject(capturedBody!!).getString("action"))
    assertEquals("saved", saved.status)
    assertFalse(saved.isPending)
  }

  @Test
  fun maps422ReferenceUnreadableAndOtherHttpStatusesWithDetailPreserved() {
    val detail = "Could not read the secret from the secret provider \"1Password\". Unlock it and try again, or enter the value."
    val ex422 = assertThrows(SecretRequestSubmitException::class.java) {
      respondToSecretRequestWith(
        requestId = "sr-10",
        submission = SecretSubmission.SaveReference(SECRET_PROVIDER_ONE_PASSWORD, "op://Vault/Item/field"),
        requestPost = { _, _, _ ->
          // GatewayTransport.kt drops lowercase error codes (`reference_unreadable`) to null,
          // keeping status and detail.
          throw GatewayHttpException(status = 422, code = null, detail = detail)
        },
      )
    }
    assertEquals(422, ex422.status)
    assertEquals(detail, ex422.message)

    val ex409 = assertThrows(SecretRequestSubmitException::class.java) {
      respondToSecretRequestWith(
        requestId = "sr-10",
        submission = SecretSubmission.Decline,
        requestPost = { _, _, _ ->
          throw GatewayHttpException(status = 409, code = null, detail = null)
        },
      )
    }
    assertEquals(409, ex409.status)
    assertTrue(ex409.message!!.isNotBlank())

    assertThrows(IllegalArgumentException::class.java) {
      respondToSecretRequestWith(
        requestId = "..",
        submission = SecretSubmission.Decline,
        requestPost = { _, _, _ -> "" },
      )
    }
  }
}
