package ai.xopc.mobile.gateway

import okhttp3.Interceptor
import okhttp3.Response

data class XopcLinkPeerProxy(
  val localBaseUrl: String,
  val localWsUrl: String,
  val localGuardToken: String,
)

enum class XopcLinkPathKind(val wireName: String) {
  DIRECT_LAN("direct_lan"),
  DIRECT_IPV6("direct_ipv6"),
  DIRECT_IPV4("direct_ipv4"),
  RELAY("relay"),
  UNKNOWN("unknown");

  companion object {
    fun fromWire(value: String?): XopcLinkPathKind =
      entries.firstOrNull { it.wireName == value } ?: UNKNOWN
  }
}

data class XopcLinkPathSnapshot(
  val remoteEndpointId: String,
  val selectedKind: XopcLinkPathKind,
  val selectedRemoteAddr: String?,
  val rttMs: Long?,
)

/**
 * Contract for the embedded userspace Iroh QUIC transport on Android (no VpnService required).
 * Implementations bind `libxopc_link_mobile_ffi.so` built via `native/xopc-link/scripts/build-mobile.sh android`.
 */
interface XopcLinkNativeBridge {
  val isAvailable: Boolean
  fun start(secretKeyHex: String, relayUrls: List<String>, discoveryUrl: String?): Pair<String, String>
  fun ensurePeerProxy(peer: P2pLinkInvitation): XopcLinkPeerProxy
  fun notifyNetworkChanged()
  fun peerPathSnapshot(endpointId: String): XopcLinkPathSnapshot?
  fun close()
}

/**
 * OkHttp interceptor that attaches the per-launch 256-bit `X-Xopc-Link-Guard` token
 * strictly to local loopback (`127.0.0.1`) proxy requests so same-device apps cannot reuse the port.
 */
class XopcLinkLocalGuardInterceptor(
  private val guardTokenProvider: () -> String?,
) : Interceptor {
  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    val token = guardTokenProvider()
    if (token.isNullOrEmpty() || request.url.host != "127.0.0.1") {
      return chain.proceed(request)
    }
    val guarded = request.newBuilder()
      .header(LOCAL_GUARD_HEADER, token)
      .build()
    return chain.proceed(guarded)
  }

  companion object {
    const val LOCAL_GUARD_HEADER = "X-Xopc-Link-Guard"
    const val DEFAULT_RELAY_URL = "https://relay.xopc.ai/"
    const val DEFAULT_DISCOVERY_URL = "https://discovery.xopc.ai/pkarr"
  }
}
