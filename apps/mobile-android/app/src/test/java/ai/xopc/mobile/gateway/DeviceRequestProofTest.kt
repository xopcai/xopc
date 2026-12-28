package ai.xopc.mobile.gateway

import org.junit.Assert.*
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class DeviceRequestProofTest {
  @Test fun canonicalBytesAndP256MatchGatewayVector() {
    val message = DeviceRequestProof.message("11111111-1111-4111-8111-111111111111", "xopc_at_test_vector", "POST", "/api/sessions/test/inputs?q=%E4%BD%A0%E5%A5%BD&a=1&a=2",
      DeviceRequestProof.digest("{\"text\":\"你好 👋\"}".toByteArray(Charsets.UTF_8)),
      listOf("application/json", "22222222-2222-4222-8222-222222222222", "", "", ""), 1791720000000L, "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3")
    assertEquals("xopc-request-v1\n11111111-1111-4111-8111-111111111111\nd47214a4ddd968f6ab36b8f51398d244eafdc228120711c6b2ea7b2e86442c70\nPOST\n/api/sessions/test/inputs?q=%E4%BD%A0%E5%A5%BD&a=1&a=2\n1a33dac3264f3b6f7c9489738e3647d60d147c22d6dce8ec604d7b61629abc3d\napplication/json\n22222222-2222-4222-8222-222222222222\n\n\n\n1791720000000\nMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3", message)
    val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjnMerjMejj+uFxTLzHbxNhOkATPCWeAMhzJB2bd8OC0McGu16nLQn8/0URG/flrmzaypJv/6YbMQCsWNQdm9kA==")))
    val verifier = Signature.getInstance("SHA256withECDSAinP1363Format")
    verifier.initVerify(publicKey); verifier.update(message.toByteArray(Charsets.UTF_8))
    assertTrue(verifier.verify(Base64.getDecoder().decode("UyxgmOBtH53/dGJY+97peYmlCfOdZCT57GhH7SRJ0NkPPIL41lLrm6IXxBsF6dGqZbryeagl8e3G2hxqbhH7fQ==")))
  }

  @Test fun bodylessDeleteExplicitlySetsContentTypeBeforeSending() {
    val captured = captureSingleLoopbackRequest { origin ->
      GatewayTransport().requestWithHeaders(
        origin = origin,
        path = "/api/side-chats/11111111-1111-4111-8111-111111111111",
        method = "DELETE",
        body = "",
        bearer = "test-owner-token",
        headers = mapOf("x-xopc-client-instance-id" to "mobile-android-12345678"),
      )
    }
    assertEquals("DELETE /api/side-chats/11111111-1111-4111-8111-111111111111 HTTP/1.1", captured.requestLine)
    assertEquals("application/json; charset=utf-8", captured.headers["content-type"])
    assertEquals("mobile-android-12345678", captured.headers["x-xopc-client-instance-id"])
  }

  @Test fun getRequestDoesNotSetContentType() {
    val captured = captureSingleLoopbackRequest { origin ->
      GatewayTransport().requestWithHeaders(
        origin = origin,
        path = "/api/side-chats",
        method = "GET",
        body = "",
        bearer = "test-owner-token",
        headers = mapOf("x-xopc-client-instance-id" to "mobile-android-12345678"),
      )
    }
    assertEquals("GET /api/side-chats HTTP/1.1", captured.requestLine)
    assertNull(captured.headers["content-type"])
  }

  @Test fun gatewayTransportParsesRetryAfterOn503Responses() {
    val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
    val origin = "http://127.0.0.1:${server.localPort}"
    val guardToken = "0123456789abcdef".repeat(4)
    val done = CountDownLatch(1)
    XopcLinkLoopback.register(origin, guardToken)
    val worker = Thread {
      try {
        server.accept().use { socket ->
          val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
          while (true) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) break
          }
          val responseBody = """{"code":"instance_waking","message":"Waking"}"""
          val response = "HTTP/1.1 503 Service Unavailable\r\n" +
            "Content-Type: application/json\r\n" +
            "Retry-After: 2\r\n" +
            "Content-Length: ${responseBody.length}\r\n" +
            "Connection: close\r\n\r\n$responseBody"
          socket.getOutputStream().write(response.toByteArray(Charsets.UTF_8))
          socket.getOutputStream().flush()
        }
      } finally {
        done.countDown()
      }
    }
    worker.isDaemon = true
    worker.start()
    try {
      val error = assertThrows(GatewayHttpException::class.java) {
        GatewayTransport().requestWithHeaders(
          origin = origin,
          path = "/api/models",
          method = "GET",
          body = "",
          bearer = "test-owner-token",
          headers = mapOf("x-xopc-client-kind" to "android"),
        )
      }
      assertTrue(done.await(5, TimeUnit.SECONDS))
      assertEquals(503, error.status)
      assertEquals("instance_waking", error.code)
      assertEquals(2_000L, error.retryAfterMs)
    } finally {
      XopcLinkLoopback.unregister(origin, guardToken)
      server.close()
    }
  }

  private data class CapturedHttpRequest(val requestLine: String, val headers: Map<String, String>)

  private fun captureSingleLoopbackRequest(block: (String) -> String): CapturedHttpRequest {
    val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
    val origin = "http://127.0.0.1:${server.localPort}"
    val guardToken = "0123456789abcdef".repeat(4)
    val result = AtomicReference<CapturedHttpRequest>()
    val done = CountDownLatch(1)
    XopcLinkLoopback.register(origin, guardToken)
    val worker = Thread {
      try {
        server.accept().use { socket ->
          val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
          val requestLine = reader.readLine().orEmpty()
          val headers = linkedMapOf<String, String>()
          while (true) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) break
            val idx = line.indexOf(':')
            if (idx > 0) {
              headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }
          }
          result.set(CapturedHttpRequest(requestLine, headers))
          val responseBody = """{"ok":true}"""
          val response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${responseBody.length}\r\nConnection: close\r\n\r\n$responseBody"
          socket.getOutputStream().write(response.toByteArray(Charsets.UTF_8))
          socket.getOutputStream().flush()
        }
      } finally {
        done.countDown()
      }
    }
    worker.isDaemon = true
    worker.start()
    try {
      assertEquals("""{"ok":true}""", block(origin))
      assertTrue(done.await(5, TimeUnit.SECONDS))
      return checkNotNull(result.get())
    } finally {
      XopcLinkLoopback.unregister(origin, guardToken)
      server.close()
    }
  }
}
