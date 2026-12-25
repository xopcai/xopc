package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.formatGatewayRouteUrl
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class XopcLinkLoopbackTest {
  @Test
  fun mediaHeadersHandlesRegisteredLoopbackExternalAndUnescapedFileUris() {
    val origin = "http://127.0.0.1:49152"
    val token = "fedcba9876543210".repeat(4)
    XopcLinkLoopback.register(origin, token)
    try {
      assertEquals(
        mapOf(XopcLinkLoopback.GUARD_HEADER to token),
        XopcLinkLoopback.mediaHeaders("$origin/api/music-generation/sessions/s1/jobs/j1/audio?playbackTicket=abc"),
      )
      assertTrue(XopcLinkLoopback.isLoopbackUrl("$origin/api/media"))

      assertEquals(emptyMap<String, String>(), XopcLinkLoopback.mediaHeaders("https://gateway.xopc.ai/api/media"))
      assertFalse(XopcLinkLoopback.isLoopbackUrl("https://gateway.xopc.ai/api/media"))

      // Unescaped file:// URI with spaces and parentheses must not throw URISyntaxException.
      val unescapedFileUri = "file:///data/user/0/ai.xopc.xopc/cache/my song (1).mp3"
      assertEquals(emptyMap<String, String>(), XopcLinkLoopback.mediaHeaders(unescapedFileUri))
      assertFalse(XopcLinkLoopback.isLoopbackUrl(unescapedFileUri))
    } finally {
      XopcLinkLoopback.unregister(origin, token)
    }
  }

  @Test
  fun proxySelectorBypassesProxyForLoopbackAndDelegatesExternalHosts() {
    val corporateProxy = Proxy(Proxy.Type.HTTP, InetSocketAddress.createUnresolved("proxy.corp.example", 8080))
    var delegatedUris = 0
    val delegate = object : ProxySelector() {
      override fun select(uri: URI?): List<Proxy> {
        delegatedUris++
        return listOf(corporateProxy)
      }

      override fun connectFailed(uri: URI?, sa: SocketAddress?, ioe: IOException?) = Unit
    }

    val selector = XopcLinkLoopback.proxySelector { delegate }

    assertEquals(listOf(Proxy.NO_PROXY), selector.select(URI("http://127.0.0.1:49152/api/health")))
    assertEquals(listOf(Proxy.NO_PROXY), selector.select(URI("ws://127.0.0.1:49152/api/realtime/v1/ws")))
    assertEquals(listOf(Proxy.NO_PROXY), selector.select(URI("http://localhost:49152/api/health")))
    assertEquals(listOf(Proxy.NO_PROXY), selector.select(URI("http://[::1]:49152/api/health")))
    assertEquals(0, delegatedUris)

    assertEquals(listOf(corporateProxy), selector.select(URI("https://gateway.xopc.ai/api/health")))
    assertEquals(1, delegatedUris)
  }

  @Test
  fun nativeWrapperConvertsMissingLibraryIntoIllegalStateException() {
    if (!AndroidXopcLinkNative.isAvailable) {
      val error = assertThrows(IllegalStateException::class.java) {
        AndroidXopcLinkNative.generateSecret()
      }
      assertEquals("XOPC_LINK_UNAVAILABLE", error.message)
    }
  }

  @Test
  fun formatsP2pRouteUrlsCleanlyForGatewayProfiles() {
    val endpointId = "0123456789abcdef".repeat(4)
    assertEquals("XOPC Link · 01234567…abcdef", formatGatewayRouteUrl("xopc-p2p://$endpointId"))
    assertEquals("gw.xopc.ai", formatGatewayRouteUrl("https://gw.xopc.ai"))
  }
}
