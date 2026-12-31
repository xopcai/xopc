package ai.xopc.mobile.gateway

import android.content.Context
import android.net.ConnectivityManager
import java.io.IOException
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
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

  fun playerHeaders(url: String): Map<String, String> =
    mediaHeaders(url) + ("android-allow-cross-domain-redirect" to "0")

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

enum class XopcLinkPathKind(val wireValue: String) {
  DIRECT_LAN("direct_lan"),
  DIRECT_IPV6("direct_ipv6"),
  DIRECT_IPV4("direct_ipv4"),
  RELAY("relay"),
  UNKNOWN("unknown");

  companion object {
    fun fromWire(value: String?): XopcLinkPathKind = when (value?.trim()?.lowercase()) {
      "direct_lan", "directlan" -> DIRECT_LAN
      "direct_ipv6", "directipv6" -> DIRECT_IPV6
      "direct_ipv4", "directipv4" -> DIRECT_IPV4
      "relay" -> RELAY
      else -> UNKNOWN
    }
  }
}

data class XopcLinkPathEntry(
  val kind: XopcLinkPathKind,
  val selected: Boolean,
  val remoteAddr: String,
  val rttMs: Long,
)

data class XopcLinkPathSnapshot(
  val remoteEndpointId: String,
  val selectedKind: XopcLinkPathKind,
  val selectedRemoteAddr: String? = null,
  val rttMs: Long? = null,
  val paths: List<XopcLinkPathEntry> = emptyList(),
) {
  companion object {
    /** Parses the JSON envelope returned by `nativePeerPath`, or a bare snapshot object. */
    fun parse(rawJson: String?): XopcLinkPathSnapshot? {
      if (rawJson.isNullOrBlank()) return null
      val root = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
      val payload = if (root.has("ok")) {
        if (!root.optBoolean("ok") || root.isNull("path")) return null
        root.optJSONObject("path") ?: return null
      } else {
        root
      }
      val remoteEndpointId = payload.optString("remote_endpoint_id")
        .ifEmpty { payload.optString("remoteEndpointId") }
      val selectedKindRaw = payload.optString("selected_kind")
        .ifEmpty { payload.optString("selectedKind") }
      if (remoteEndpointId.isBlank() && selectedKindRaw.isBlank()) return null
      val selectedKind = XopcLinkPathKind.fromWire(selectedKindRaw)
      val selectedRemoteAddr = when {
        payload.has("selected_remote_addr") && !payload.isNull("selected_remote_addr") ->
          payload.optString("selected_remote_addr").takeIf { it.isNotBlank() }
        payload.has("selectedRemoteAddr") && !payload.isNull("selectedRemoteAddr") ->
          payload.optString("selectedRemoteAddr").takeIf { it.isNotBlank() }
        else -> null
      }
      val rttMs = when {
        payload.has("rtt_ms") && !payload.isNull("rtt_ms") ->
          runCatching { payload.getLong("rtt_ms") }.getOrNull()?.takeIf { it >= 0L }
        payload.has("rttMs") && !payload.isNull("rttMs") ->
          runCatching { payload.getLong("rttMs") }.getOrNull()?.takeIf { it >= 0L }
        else -> null
      }
      val pathsArray = payload.optJSONArray("paths")
      val entries = if (pathsArray != null) {
        (0 until pathsArray.length()).mapNotNull { index ->
          val item = pathsArray.optJSONObject(index) ?: return@mapNotNull null
          val addr = item.optString("remote_addr").ifEmpty { item.optString("remoteAddr") }
          val entryRtt = when {
            item.has("rtt_ms") && !item.isNull("rtt_ms") ->
              runCatching { item.getLong("rtt_ms") }.getOrDefault(0L)
            item.has("rttMs") && !item.isNull("rttMs") ->
              runCatching { item.getLong("rttMs") }.getOrDefault(0L)
            else -> 0L
          }
          XopcLinkPathEntry(
            kind = XopcLinkPathKind.fromWire(item.optString("kind")),
            selected = item.optBoolean("selected"),
            remoteAddr = addr,
            rttMs = entryRtt.coerceAtLeast(0L),
          )
        }
      } else {
        emptyList()
      }
      return XopcLinkPathSnapshot(
        remoteEndpointId = remoteEndpointId,
        selectedKind = selectedKind,
        selectedRemoteAddr = selectedRemoteAddr,
        rttMs = rttMs,
        paths = entries,
      )
    }
  }
}

internal interface XopcLinkNativeBridge {
  fun start(context: Context?, config: String, output: Array<String?>): Long
  fun ensurePeerProxy(handle: Long, request: String): String?
  fun peerPath(handle: Long, endpointId: String): String?
  fun networkChanged(handle: Long)
  fun generateSecret(): String?
  fun close(handle: Long)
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

  fun peerPath(handle: Long, endpointId: String): String? =
    invokeNative { nativePeerPath(handle, endpointId) }

  fun networkChanged(handle: Long) {
    invokeNative { nativeNetworkChanged(handle) }
  }

  fun generateSecret(): String? =
    invokeNative { nativeGenerateSecret() }

  fun close(handle: Long) {
    invokeNative { nativeClose(handle) }
  }

  fun voiceOpen(linkHandle: Long, config: String, output: Array<String?>): Long =
    invokeNative { nativeVoiceOpen(linkHandle, config, output) }

  fun voicePushCapture(
    voiceHandle: Long,
    streamId: Int,
    pcm: ShortArray,
    flags: Int,
    timestampMs: Int,
  ): Int = invokeNative { nativeVoicePushCapture(voiceHandle, streamId, pcm, flags, timestampMs) }

  fun voicePollPlayback(
    voiceHandle: Long,
    outPcm: ShortArray,
    outMeta: Array<String?>,
  ): Int = invokeNative { nativeVoicePollPlayback(voiceHandle, outPcm, outMeta) }

  fun voiceBargeInFade(voiceHandle: Long, streamId: Int, fadeMs: Int): Int =
    invokeNative { nativeVoiceBargeInFade(voiceHandle, streamId, fadeMs) }

  fun voiceUpdateEpoch(voiceHandle: Long, epoch: Int): Int =
    invokeNative { nativeVoiceUpdateEpoch(voiceHandle, epoch) }

  fun voiceGetStats(voiceHandle: Long): String? =
    invokeNative { nativeVoiceGetStats(voiceHandle) }

  fun voiceClose(voiceHandle: Long) {
    invokeNative { nativeVoiceClose(voiceHandle) }
  }

  fun netCreate(): Long = invokeNative { nativeNetCreate() }

  fun netCommand(netHandle: Long, commandJson: String): String? =
    invokeNative { nativeNetCommand(netHandle, commandJson) }

  fun netDestroy(netHandle: Long) {
    invokeNative { nativeNetDestroy(netHandle) }
  }

  external fun nativeStart(context: Context, config: String, output: Array<String?>): Long
  external fun nativeEnsurePeerProxy(handle: Long, request: String): String?
  external fun nativePeerPath(handle: Long, endpointId: String): String?
  external fun nativeNetworkChanged(handle: Long)
  external fun nativeGenerateSecret(): String?
  external fun nativeClose(handle: Long)
  external fun nativeVoiceOpen(linkHandle: Long, config: String, output: Array<String?>): Long
  external fun nativeVoicePushCapture(
    voiceHandle: Long,
    streamId: Int,
    pcm: ShortArray,
    flags: Int,
    timestampMs: Int,
  ): Int
  external fun nativeVoicePollPlayback(
    voiceHandle: Long,
    outPcm: ShortArray,
    outMeta: Array<String?>,
  ): Int
  external fun nativeVoiceBargeInFade(voiceHandle: Long, streamId: Int, fadeMs: Int): Int
  external fun nativeVoiceUpdateEpoch(voiceHandle: Long, epoch: Int): Int
  external fun nativeVoiceGetStats(voiceHandle: Long): String?
  external fun nativeVoiceClose(voiceHandle: Long)
  external fun nativeNetCreate(): Long
  external fun nativeNetCommand(netHandle: Long, commandJson: String): String?
  external fun nativeNetDestroy(netHandle: Long)
}

private object AndroidXopcLinkNativeBridge : XopcLinkNativeBridge {
  override fun start(context: Context?, config: String, output: Array<String?>): Long =
    AndroidXopcLinkNative.start(checkNotNull(context) { "XOPC_LINK_UNAVAILABLE" }, config, output)

  override fun ensurePeerProxy(handle: Long, request: String): String? =
    AndroidXopcLinkNative.ensurePeerProxy(handle, request)

  override fun peerPath(handle: Long, endpointId: String): String? =
    AndroidXopcLinkNative.peerPath(handle, endpointId)

  override fun networkChanged(handle: Long) = AndroidXopcLinkNative.networkChanged(handle)

  override fun generateSecret(): String? = AndroidXopcLinkNative.generateSecret()

  override fun close(handle: Long) = AndroidXopcLinkNative.close(handle)
}

internal class XopcLinkTransport internal constructor(
  private val context: Context?,
  private val store: AndroidSecureStore?,
  private val nativeBridge: XopcLinkNativeBridge = AndroidXopcLinkNativeBridge,
  private val secretProvider: (() -> String)? = null,
  private val debounceMs: Long = NETWORK_CHANGE_DEBOUNCE_MS,
  private val followUpDelayMs: Long = NETWORK_CHANGE_FOLLOW_UP_MS,
  private val scheduler: ScheduledExecutorService = createNetworkScheduler(),
) {
  constructor(context: Context, store: AndroidSecureStore) : this(
    context = context,
    store = store,
    nativeBridge = AndroidXopcLinkNativeBridge,
  )

  private data class RuntimeKey(val relayUrl: String, val discoveryUrl: String)

  private class ManagedRuntime(
    val handle: Long,
    val localId: String,
    val guard: String,
    private val nativeBridge: XopcLinkNativeBridge,
  ) {
    private val lock = ReentrantReadWriteLock()
    private var closed = false
    val proxies = ConcurrentHashMap<String, String>()
    val peerDirectAddrs = ConcurrentHashMap<String, List<String>>()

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
        peerDirectAddrs.clear()
        runCatching { nativeBridge.close(handle) }
      }
    }
  }

  private val connectivity = context?.getSystemService(ConnectivityManager::class.java)
  private val stateLock = Any()
  private val secretLock = Any()
  private val networkScheduleLock = Any()
  private val runtimes = LinkedHashMap<RuntimeKey, ManagedRuntime>()
  private val runtimeStartLocks = ConcurrentHashMap<RuntimeKey, Any>()
  private val peerProxyLocks = ConcurrentHashMap<Pair<RuntimeKey, String>, Any>()
  private var runtimeGeneration = 0L
  private var monitorRegistered = false
  private var networkScheduleGeneration = 0L
  private var pendingDebounceTask: ScheduledFuture<*>? = null
  private var pendingFollowUpTask: ScheduledFuture<*>? = null

  private val networkCallback = defaultPathCallback { scheduleNetworkChanged() }

  private fun normalizeSettings(peer: P2pLinkInvitation): Pair<RuntimeKey, Pair<String, String>> {
    val relayUrl = peer.relayUrl.trim()
    val discoveryUrl = peer.discoveryUrl?.trim()?.takeIf(String::isNotEmpty) ?: DEFAULT_DISCOVERY_URL
    val key = RuntimeKey(relayUrl.trimEnd('/'), discoveryUrl.trimEnd('/'))
    return key to (relayUrl to discoveryUrl)
  }

  private fun loadOrCreateSecret(): String = synchronized(secretLock) {
    secretProvider?.invoke()
      ?: store?.read("p2p-link.secret")
      ?: checkNotNull(nativeBridge.generateSecret()) {
        "XOPC_LINK_UNAVAILABLE"
      }.also {
        store?.write("p2p-link.secret", it)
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
      val started = nativeBridge.start(context, config.toString(), output)
      val created = try {
        val result = JSONObject(checkNotNull(output[0]) { "XOPC_LINK_UNAVAILABLE" })
        check(started != 0L && result.optBoolean("ok")) { "XOPC_LINK_UNAVAILABLE" }
        ManagedRuntime(
          handle = started,
          localId = result.getString("clientEndpointId"),
          guard = result.getString("localGuardToken"),
          nativeBridge = nativeBridge,
        )
      } catch (failure: Exception) {
        if (started != 0L) runCatching { nativeBridge.close(started) }
        throw failure
      }
      val installed = synchronized(stateLock) {
        if (runtimeGeneration != generation) {
          false
        } else {
          runtimes[key] = created
          if (!monitorRegistered && connectivity != null) {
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

  fun localEndpointId(
    relayUrl: String = DEFAULT_RELAY_URL,
    discoveryUrl: String = DEFAULT_DISCOVERY_URL,
  ): String = ensureRuntime(P2pLinkInvitation(endpointId = "", relayUrl = relayUrl, discoveryUrl = discoveryUrl)).second.localId

  fun prewarm(peer: P2pLinkInvitation) {
    runCatching { origin(peer) }
  }

  fun isPeerWarm(peer: P2pLinkInvitation): Boolean {
    val (key, _) = normalizeSettings(peer)
    val runtime = synchronized(stateLock) { runtimes[key] } ?: return false
    if (!runtime.proxies.containsKey(peer.endpointId)) return false
    return peerPath(peer) != null
  }

  fun origin(peer: P2pLinkInvitation): String {
    val (key, runtime) = ensureRuntime(peer)
    runtime.proxies[peer.endpointId]?.let { cached ->
      if (runtime.peerDirectAddrs[peer.endpointId] == peer.directAddrs) return cached
    }
    val peerLock = peerProxyLocks.computeIfAbsent(key to peer.endpointId) { Any() }
    return synchronized(peerLock) {
      runtime.proxies[peer.endpointId]?.let { cached ->
        if (runtime.peerDirectAddrs[peer.endpointId] == peer.directAddrs) return@synchronized cached
      }
      runtime.withHandle { handle ->
        val request = JSONObject()
          .put("endpointId", peer.endpointId)
          .put("relayUrl", peer.relayUrl.trim())
        if (peer.directAddrs.isNotEmpty()) {
          val addrs = JSONArray()
          peer.directAddrs.forEach { addr ->
            val trimmed = addr.trim()
            if (trimmed.isNotEmpty()) addrs.put(trimmed)
          }
          if (addrs.length() > 0) request.put("directAddrs", addrs)
        }
        val rawResult = nativeBridge.ensurePeerProxy(handle, request.toString())
        val result = JSONObject(checkNotNull(rawResult) { "XOPC_LINK_UNAVAILABLE" })
        check(result.optBoolean("ok")) { "XOPC_LINK_UNAVAILABLE" }
        result.getString("localBaseUrl").also { localBaseUrl ->
          XopcLinkLoopback.register(localBaseUrl, runtime.guard)
          runtime.proxies[peer.endpointId] = localBaseUrl
          runtime.peerDirectAddrs[peer.endpointId] = peer.directAddrs
        }
      }
    }
  }

  /**
   * Invalidates a cached loopback proxy for [peer] so the next [origin] call transparently
   * recreates the local `127.0.0.1` listener after a `ConnectException`.
   */
  fun invalidatePeerProxy(peer: P2pLinkInvitation, failedOrigin: String? = null): Boolean {
    val (key, _) = normalizeSettings(peer)
    val runtime = synchronized(stateLock) { runtimes[key] } ?: return false
    val peerLock = peerProxyLocks.computeIfAbsent(key to peer.endpointId) { Any() }
    return synchronized(peerLock) {
      val removed = if (failedOrigin != null) {
        if (runtime.proxies.remove(peer.endpointId, failedOrigin)) failedOrigin else null
      } else {
        runtime.proxies.remove(peer.endpointId)
      }
      if (removed != null) {
        runtime.peerDirectAddrs.remove(peer.endpointId)
        XopcLinkLoopback.unregister(removed, runtime.guard)
        true
      } else {
        false
      }
    }
  }

  /** Queries the current live path snapshot (direct LAN/IPv6/IPv4 vs relay + RTT) for [peer]. */
  fun peerPath(peer: P2pLinkInvitation): XopcLinkPathSnapshot? {
    val (key, _) = normalizeSettings(peer)
    val runtime = synchronized(stateLock) { runtimes[key] } ?: return null
    val raw = runCatching {
      runtime.withHandle { handle -> nativeBridge.peerPath(handle, peer.endpointId) }
    }.getOrNull() ?: return null
    return XopcLinkPathSnapshot.parse(raw)
  }

  /**
   * Opens a Voice Protocol v4 QUIC-Opus media bridge bound to the active XOPC Link runtime handle
   * for [peer]. Throws [IllegalStateException] when the native runtime is unavailable or open fails.
   */
  fun openVoiceMediaBridge(
    peer: P2pLinkInvitation,
    config: XopcVoiceOpenConfig,
    voiceNativeBridge: XopcVoiceNativeBridge = AndroidXopcVoiceNativeBridge,
  ): XopcVoiceMediaBridge {
    val (_, runtime) = ensureRuntime(peer)
    return runtime.withHandle { handle ->
      XopcVoiceMediaBridge.open(
        linkHandle = handle,
        config = config,
        nativeBridge = voiceNativeBridge,
      )
    }
  }

  /** Triggers an immediate network re-probe followed by a 1.5s stabilization follow-up probe. */
  fun reprobeNetwork() {
    val gen = synchronized(networkScheduleLock) {
      pendingDebounceTask?.cancel(false)
      pendingDebounceTask = null
      pendingFollowUpTask?.cancel(false)
      pendingFollowUpTask = null
      ++networkScheduleGeneration
    }
    notifyNetworkChanged()
    scheduleFollowUpProbe(gen)
  }

  fun close() {
    synchronized(networkScheduleLock) {
      networkScheduleGeneration++
      pendingDebounceTask?.cancel(false)
      pendingDebounceTask = null
      pendingFollowUpTask?.cancel(false)
      pendingFollowUpTask = null
    }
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

  internal fun scheduleNetworkChanged() {
    synchronized(networkScheduleLock) {
      if (scheduler.isShutdown) return
      val gen = ++networkScheduleGeneration
      pendingDebounceTask?.cancel(false)
      pendingFollowUpTask?.cancel(false)
      pendingFollowUpTask = null
      pendingDebounceTask = runCatching {
        scheduler.schedule({
          runDebouncedNetworkProbe(gen)
        }, debounceMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
      }.getOrNull()
    }
  }

  private fun runDebouncedNetworkProbe(gen: Long) {
    if (synchronized(networkScheduleLock) { gen != networkScheduleGeneration }) return
    notifyNetworkChanged()
    scheduleFollowUpProbe(gen)
  }

  private fun scheduleFollowUpProbe(gen: Long) {
    synchronized(networkScheduleLock) {
      if (scheduler.isShutdown || gen != networkScheduleGeneration) return
      pendingFollowUpTask = runCatching {
        scheduler.schedule({
          if (synchronized(networkScheduleLock) { gen == networkScheduleGeneration }) {
            notifyNetworkChanged()
          }
        }, followUpDelayMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
      }.getOrNull()
    }
  }

  private fun notifyNetworkChanged() {
    val snapshot = synchronized(stateLock) { runtimes.values.toList() }
    for (runtime in snapshot) {
      runCatching {
        runtime.withHandle { handle -> nativeBridge.networkChanged(handle) }
      }
    }
  }

  internal companion object {
    const val DEFAULT_RELAY_URL = "https://relay.xopc.ai/"
    const val DEFAULT_DISCOVERY_URL = "https://discovery.xopc.ai/pkarr"
    const val NETWORK_CHANGE_DEBOUNCE_MS = 350L
    const val NETWORK_CHANGE_FOLLOW_UP_MS = 1_500L

    private fun createNetworkScheduler(): ScheduledExecutorService =
      ScheduledThreadPoolExecutor(1) { runnable ->
        Thread(runnable, "xopc-link-network").apply { isDaemon = true }
      }.apply {
        setKeepAliveTime(30L, TimeUnit.SECONDS)
        allowCoreThreadTimeOut(true)
        removeOnCancelPolicy = true
      }
  }
}
