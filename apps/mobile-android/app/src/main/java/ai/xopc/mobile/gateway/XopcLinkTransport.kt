package ai.xopc.mobile.gateway

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import java.io.IOException
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject

internal val P2pLinkInvitation.routeOrigin: String get() = "xopc-p2p://$endpointId"

internal fun OkHttpClient.Builder.withLoopbackNoProxy(): OkHttpClient.Builder =
  proxySelector(XopcLinkLoopback.proxySelector())

internal object XopcLinkLoopback {
  const val GUARD_HEADER = "X-Xopc-Link-Guard"
  private val guards = ConcurrentHashMap<String, String>()

  fun register(origin: String, token: String) {
    val uri = URI(origin)
    require(uri.scheme == "http" && uri.host == "127.0.0.1" && uri.port in 1..65535 &&
      origin == "http://127.0.0.1:${uri.port}" && token.matches(Regex("[0-9a-f]{64}")))
    guards[origin] = token
  }

  fun unregister(origin: String, token: String) { guards.remove(origin, token) }

  fun guard(origin: String): String? = guards[origin]

  fun mediaHeaders(url: String): Map<String, String> = runCatching {
    val uri = URI(url)
    val scheme = uri.scheme ?: return emptyMap()
    val authority = uri.rawAuthority ?: return emptyMap()
    guard("$scheme://$authority")?.let { mapOf(GUARD_HEADER to it) }.orEmpty()
  }.getOrDefault(emptyMap())

  fun isLoopbackUrl(url: String): Boolean = mediaHeaders(url).isNotEmpty()

  fun proxySelector(delegate: () -> ProxySelector? = { ProxySelector.getDefault() }): ProxySelector =
    object : ProxySelector() {
      override fun select(uri: URI?): List<Proxy> {
        if (isDirectLoopbackHost(uri)) return listOf(Proxy.NO_PROXY)
        return delegate()?.select(uri) ?: listOf(Proxy.NO_PROXY)
      }

      override fun connectFailed(uri: URI?, sa: SocketAddress?, ioe: IOException?) {
        if (isDirectLoopbackHost(uri)) return
        delegate()?.connectFailed(uri, sa, ioe)
      }
    }

  private fun isDirectLoopbackHost(uri: URI?): Boolean {
    val host = uri?.host?.removeSurrounding("[", "]")?.lowercase() ?: return false
    return host == "127.0.0.1" || host == "::1" || host == "localhost"
  }

  fun socketRequest(origin: String, path: String): Request.Builder {
    val token = guard(origin)
    return if (token != null) {
      Request.Builder().url("ws://" + origin.removePrefix("http://") + path).header(GUARD_HEADER, token)
    } else {
      Request.Builder().url(PairingProtocol.secureOrigin(origin).replaceFirst("https://", "wss://") + path)
    }
  }
}

internal object AndroidXopcLinkNative {
  private val loadError: Throwable? = try {
    System.loadLibrary("xopc_link_mobile_ffi")
    null
  } catch (error: LinkageError) {
    error
  } catch (error: SecurityException) {
    error
  }

  val isAvailable: Boolean get() = loadError == null

  private inline fun <T> invokeNative(block: () -> T): T {
    loadError?.let { throw IllegalStateException("XOPC_LINK_UNAVAILABLE", it) }
    return try {
      block()
    } catch (error: LinkageError) {
      throw IllegalStateException("XOPC_LINK_UNAVAILABLE", error)
    }
  }

  fun start(context: Context, config: String, output: Array<String?>): Long =
    invokeNative { nativeStart(context, config, output) }

  fun ensurePeerProxy(handle: Long, request: String): String? =
    invokeNative { nativeEnsurePeerProxy(handle, request) }

  fun networkChanged(handle: Long) {
    invokeNative { nativeNetworkChanged(handle) }
  }

  fun generateSecret(): String? =
    invokeNative { nativeGenerateSecret() }

  fun close(handle: Long) {
    invokeNative { nativeClose(handle) }
  }

  external fun nativeStart(context: Context, config: String, output: Array<String?>): Long
  external fun nativeEnsurePeerProxy(handle: Long, request: String): String?
  external fun nativeNetworkChanged(handle: Long)
  external fun nativeGenerateSecret(): String?
  external fun nativeClose(handle: Long)
}

internal class XopcLinkTransport(private val context: Context, private val store: AndroidSecureStore) {
  private data class RuntimeKey(val relayUrl: String, val discoveryUrl: String)

  private class ManagedRuntime(
    val handle: Long,
    val localId: String,
    val guard: String,
  ) {
    private val lock = ReentrantReadWriteLock()
    private var closed = false
    val proxies = ConcurrentHashMap<String, String>()

    fun <T> withHandle(block: (Long) -> T): T = lock.read {
      check(!closed) { "XOPC_LINK_CLOSED" }
      block(handle)
    }

    fun close() {
      lock.write {
        if (closed) return
        closed = true
        proxies.values.forEach { XopcLinkLoopback.unregister(it, guard) }
        proxies.clear()
        runCatching { AndroidXopcLinkNative.close(handle) }
      }
    }
  }

  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val stateLock = Any()
  private val secretLock = Any()
  private val runtimes = LinkedHashMap<RuntimeKey, ManagedRuntime>()
  private val runtimeStartLocks = ConcurrentHashMap<RuntimeKey, Any>()
  private val peerProxyLocks = ConcurrentHashMap<Pair<RuntimeKey, String>, Any>()
  private var runtimeGeneration = 0L
  private var monitorRegistered = false
  private val networkChangedPending = AtomicBoolean(false)
  private val networkExecutor = ThreadPoolExecutor(
    1,
    1,
    30L,
    TimeUnit.SECONDS,
    LinkedBlockingQueue(),
  ) { runnable ->
    Thread(runnable, "xopc-link-network").apply { isDaemon = true }
  }.apply { allowCoreThreadTimeOut(true) }

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = dispatchNetworkChanged()
    override fun onLost(network: Network) = dispatchNetworkChanged()
  }

  private fun normalizeSettings(peer: P2pLinkInvitation): Pair<RuntimeKey, Pair<String, String>> {
    val relayUrl = peer.relayUrl.trim()
    val discoveryUrl = peer.discoveryUrl?.trim()?.takeIf(String::isNotEmpty) ?: DEFAULT_DISCOVERY_URL
    val key = RuntimeKey(relayUrl.trimEnd('/'), discoveryUrl.trimEnd('/'))
    return key to (relayUrl to discoveryUrl)
  }

  private fun loadOrCreateSecret(): String = synchronized(secretLock) {
    store.read("p2p-link.secret") ?: checkNotNull(AndroidXopcLinkNative.generateSecret()) {
      "XOPC_LINK_UNAVAILABLE"
    }.also {
      store.write("p2p-link.secret", it)
    }
  }

  private fun ensureRuntime(peer: P2pLinkInvitation): Pair<RuntimeKey, ManagedRuntime> {
    val (key, selected) = normalizeSettings(peer)
    synchronized(stateLock) { runtimes[key] }?.let { return key to it }
    val startLock = runtimeStartLocks.computeIfAbsent(key) { Any() }
    return synchronized(startLock) {
      synchronized(stateLock) { runtimes[key] }?.let { return@synchronized key to it }
      val generation = synchronized(stateLock) { runtimeGeneration }
      val secret = loadOrCreateSecret()
      val config = JSONObject().put("secretKeyHex", secret)
        .put("relayUrls", JSONArray().put(selected.first)).put("discoveryUrl", selected.second)
      val output = arrayOfNulls<String>(1)
      val started = AndroidXopcLinkNative.start(context, config.toString(), output)
      val created = try {
        val result = JSONObject(checkNotNull(output[0]) { "XOPC_LINK_UNAVAILABLE" })
        check(started != 0L && result.optBoolean("ok")) { "XOPC_LINK_UNAVAILABLE" }
        ManagedRuntime(
          handle = started,
          localId = result.getString("clientEndpointId"),
          guard = result.getString("localGuardToken"),
        )
      } catch (failure: Exception) {
        if (started != 0L) runCatching { AndroidXopcLinkNative.close(started) }
        throw failure
      }
      val installed = synchronized(stateLock) {
        if (runtimeGeneration != generation) {
          false
        } else {
          runtimes[key] = created
          if (!monitorRegistered) {
            monitorRegistered = runCatching {
              checkNotNull(connectivity).registerDefaultNetworkCallback(networkCallback)
            }.isSuccess
          }
          true
        }
      }
      if (!installed) {
        created.close()
        throw IllegalStateException("XOPC_LINK_CLOSED")
      }
      key to created
    }
  }

  fun endpointId(peer: P2pLinkInvitation): String = ensureRuntime(peer).second.localId

  fun origin(peer: P2pLinkInvitation): String {
    val (key, runtime) = ensureRuntime(peer)
    runtime.proxies[peer.endpointId]?.let { return it }
    val peerLock = peerProxyLocks.computeIfAbsent(key to peer.endpointId) { Any() }
    return synchronized(peerLock) {
      runtime.proxies[peer.endpointId]?.let { return@synchronized it }
      runtime.withHandle { handle ->
        val request = JSONObject()
          .put("endpointId", peer.endpointId)
          .put("relayUrl", peer.relayUrl.trim())
        val rawResult = AndroidXopcLinkNative.ensurePeerProxy(handle, request.toString())
        val result = JSONObject(checkNotNull(rawResult) { "XOPC_LINK_UNAVAILABLE" })
        check(result.optBoolean("ok")) { "XOPC_LINK_UNAVAILABLE" }
        result.getString("localBaseUrl").also { localBaseUrl ->
          XopcLinkLoopback.register(localBaseUrl, runtime.guard)
          runtime.proxies[peer.endpointId] = localBaseUrl
        }
      }
    }
  }

  fun close() {
    val toClose: List<ManagedRuntime>
    val shouldUnregister: Boolean
    synchronized(stateLock) {
      runtimeGeneration++
      toClose = runtimes.values.toList()
      runtimes.clear()
      shouldUnregister = monitorRegistered
      monitorRegistered = false
    }
    if (shouldUnregister) {
      runCatching { connectivity?.unregisterNetworkCallback(networkCallback) }
    }
    toClose.forEach { it.close() }
  }

  private fun dispatchNetworkChanged() {
    if (!networkChangedPending.compareAndSet(false, true)) return
    runCatching {
      networkExecutor.execute {
        networkChangedPending.set(false)
        notifyNetworkChanged()
      }
    }.onFailure {
      networkChangedPending.set(false)
    }
  }

  private fun notifyNetworkChanged() {
    val snapshot = synchronized(stateLock) { runtimes.values.toList() }
    for (runtime in snapshot) {
      runCatching {
        runtime.withHandle { handle -> AndroidXopcLinkNative.networkChanged(handle) }
      }
    }
  }

  private companion object {
    const val DEFAULT_DISCOVERY_URL = "https://discovery.xopc.ai/pkarr"
  }
}
