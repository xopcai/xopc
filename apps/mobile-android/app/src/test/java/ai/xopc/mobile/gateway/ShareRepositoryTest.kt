package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareRepositoryTest {
  @Test
  fun classifiesNonGatewayAuth401CodesWithoutInvalidatingSession() {
    assertTrue(GatewaySession.isNonGatewayAuth401(GatewayHttpException(401, "hosted_share_auth_required")))
    assertTrue(GatewaySession.isNonGatewayAuth401(GatewayHttpException(401, "SHARE_AUTH_REQUIRED")))
    assertTrue(GatewaySession.isNonGatewayAuth401(GatewayHttpException(401, "INVALID_ENDPOINT")))
    assertFalse(GatewaySession.isGatewayAuth401(GatewayHttpException(401, "hosted_share_auth_required")))
    assertTrue(GatewaySession.isGatewayAuth401(GatewayHttpException(401, "token_expired")))
    assertTrue(GatewaySession.isGatewayAuth401(GatewayHttpException(401, null)))
    assertFalse(GatewaySession.isGatewayAuth401(GatewayHttpException(403, "hosted_share_auth_required")))
    assertEquals(null, ConnectionStateMachine.classifyBlockedReason(GatewayHttpException(401, "hosted_share_auth_required")))
    assertEquals(BlockedReason.AUTHENTICATION, ConnectionStateMachine.classifyBlockedReason(GatewayHttpException(401, "token_expired")))
  }

  @Test
  fun listWithStatusTreatsHostedShareAuthRequiredAsDisconnectedAndLoadsLocalShares() {
    val calls = mutableListOf<String>()
    val repository = ShareRepository(
      request = { path, method, _ ->
        calls += "$method $path"
        when (path) {
          "/api/hosted-publications" -> throw GatewayHttpException(
            401,
            code = "hosted_share_auth_required",
            detail = "Connect XOPC Hosted Share before publishing",
          )
          "/api/shares" -> """
            {"ok":true,"payload":{"shares":[
              {"id":"local-1","kind":"file","fileName":"report.pdf","shareUrl":"http://192.168.1.5:18790/s/abc",
               "lanUrl":null,"reachability":"lan","reachabilityHint":null,"expiresAt":"2099-01-01T00:00:00Z",
               "revoked":false,"expired":false}
            ]}}
          """.trimIndent()
          else -> throw AssertionError("Unexpected $method $path")
        }
      },
      isCloud = { false },
    )

    val result = repository.listWithStatus()
    assertFalse(result.hostedConnected)
    assertEquals(1, result.items.size)
    assertEquals("local-1", result.items[0].id)
    assertEquals("report.pdf", result.items[0].title)
    assertFalse(result.items[0].hosted)
    assertEquals(listOf("GET /api/hosted-publications", "GET /api/shares"), calls)
  }

  @Test
  fun listWithStatusSkipsLocalSharesOnCloudAndPropagatesRealAuthErrors() {
    val cloudCalls = mutableListOf<String>()
    val cloudRepo = ShareRepository(
      request = { path, method, _ ->
        cloudCalls += "$method $path"
        throw GatewayHttpException(401, code = "SHARE_AUTH_REQUIRED")
      },
      isCloud = { true },
    )
    val cloudResult = cloudRepo.listWithStatus()
    assertFalse(cloudResult.hostedConnected)
    assertTrue(cloudResult.items.isEmpty())
    assertEquals(listOf("GET /api/hosted-publications"), cloudCalls)

    val failingRepo = ShareRepository(
      request = { _, _, _ -> throw GatewayHttpException(401, code = "invalid_token") },
      isCloud = { false },
    )
    assertThrows(GatewayHttpException::class.java) { failingRepo.listWithStatus() }
  }

  @Test
  fun revokeAndExtendRouteByHostedFlag() {
    val calls = mutableListOf<Triple<String, String, String>>()
    val repository = ShareRepository(
      request = { path, method, body ->
        calls += Triple(method, path, body)
        when {
          method == "POST" && path == "/api/hosted-publications/pub-1/renew" ->
            """{"ok":true,"payload":{"id":"pub-1","expiresAt":"2099-02-01T00:00:00Z"}}"""
          method == "PATCH" && path == "/api/shares/local-1" ->
            """{"ok":true,"payload":{"id":"local-1","expiresAt":"2099-02-02T00:00:00Z","shareUrl":"http://192.168.1.5:18790/s/new"}}"""
          method == "DELETE" -> """{"ok":true}"""
          else -> throw AssertionError("Unexpected $method $path")
        }
      },
      isCloud = { false },
    )

    val hosted = ShareItem("pub-1", "note", "Note", "https://share.xopc.ai/s/1", null,
      "public", "", "2099-01-01T00:00:00Z", revoked = false, expired = false, hosted = true)
    val local = ShareItem("local-1", "file", "Local.pdf", "http://192.168.1.5:18790/s/old", null,
      "lan", "", "2099-01-01T00:00:00Z", revoked = false, expired = false, hosted = false)

    val extHosted = repository.extend(hosted, 1)
    assertEquals("https://share.xopc.ai/s/1", extHosted.url)
    val extLocal = repository.extend(local, 3)
    assertEquals("http://192.168.1.5:18790/s/new", extLocal.url)
    repository.revoke(hosted)
    repository.revoke(local)

    assertEquals(
      listOf(
        Triple("POST", "/api/hosted-publications/pub-1/renew", """{"ttlMs":86400000}"""),
        Triple("PATCH", "/api/shares/local-1", """{"extendTtlMs":259200000}"""),
        Triple("DELETE", "/api/hosted-publications/pub-1", ""),
        Triple("DELETE", "/api/shares/local-1", ""),
      ),
      calls,
    )
  }

  @Test
  fun parseListHandlesNullJsonFieldsWithoutLiteralNullStrings() {
    val parsed = ShareRepository.parseList(
      """{"ok":true,"payload":{"publications":[{"id":"pub-null","kind":"file_artifact","title":null,"fileName":"doc.md","status":null,"shareUrl":null,"reachability":null,"reachabilityHint":null,"expiresAt":"2099-01-01T00:00:00Z"}]}}""",
    )
    assertEquals(1, parsed.size)
    assertEquals("doc.md", parsed[0].title)
    assertEquals("", parsed[0].url)
    assertEquals("public", parsed[0].reachability)
    assertEquals("", parsed[0].hint)
    assertFalse(parsed[0].revoked)
    assertTrue(parsed[0].hosted)
  }
}
