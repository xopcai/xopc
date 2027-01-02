package ai.xopc.mobile.gateway

import android.content.Context
import java.io.IOException
import java.io.InterruptedIOException
import java.lang.ref.WeakReference
import java.net.ConnectException
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.FutureTask
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

data class GatewayRoute(val id: String, val kind: String, val url: String)
data class GatewayProfile(
  val gatewayId: String,
  val name: String,
  val gatewayPublicKey: String,
  val deviceId: String,
  val routes: List<GatewayRoute>,
  val activeRouteId: String,
  val p2pLink: P2pLinkInvitation? = null,
  val pinnedRoute: Boolean = false,
  val kind: String = KIND_SELF_HOSTED,
  val cloudEmail: String? = null,
) {
  val isCloud: Boolean get() = kind == KIND_CLOUD

  companion object {
    const val KIND_SELF_HOSTED = "selfHosted"
    const val KIND_CLOUD = "cloud"
  }
}
data class GatewayProbe(val gatewayId: String, val status: String, val latencyMs: Long,
  val routeUrl: String, val checkedAt: Long, val version: String? = null,
  val p2pPath: XopcLinkPathSnapshot? = null)
internal data class RoutedGatewayResponse(val origin: String, val body: String)

data class VoiceGatewayAuth(val origin: String, val bearer: String)
private data class GatewayCatalog(val profiles: List<GatewayProfile>, val activeGatewayId: String)

private val HAPPY_EYEBALLS_EXECUTOR: ExecutorService = ThreadPoolExecutor(
  8,
  8,
  30L,
  TimeUnit.SECONDS,
  LinkedBlockingQueue(),
) { runnable ->
  Thread(runnable, "xopc-happy-eyeballs").apply { isDaemon = true }
}.apply { allowCoreThreadTimeOut(true) }

// Uses its own lightweight monitor so network-change invalidation on the main thread
// never contends with session-level locks held during disk/Keystore operations.
internal class RouteEvaluationGate {
  private var active: Any? = null

  @Synchronized
  fun begin(recovering: Boolean): Any? {
    if (!recovering && active != null) return null
    return Any().also { active = it }
  }

  @Synchronized
  fun isCurrent(ticket: Any): Boolean = ticket === active

  @Synchronized
  fun finish(ticket: Any) {
    if (isCurrent(ticket)) active = null
  }

  @Synchronized
  fun invalidate() { active = null }
}

internal fun routeProbeDelayMs(normalMs: Long, recovering: Boolean): Long =
  if (recovering) normalMs.coerceAtMost(350L) else normalMs

internal fun shouldRaceP2pWithFallback(routes: List<GatewayRoute>): Boolean =
  routes.size >= 2 && routes[0].kind == "p2p" && routes.drop(1).any { it.kind != "p2p" }

internal fun orderedCandidateRoutes(profile: GatewayProfile): List<GatewayRoute> {
  if (!profile.pinnedRoute) {
    val p2p = profile.routes.firstOrNull { it.kind == "p2p" }
    if (p2p != null) {
      return listOf(p2p) + profile.routes.filterNot { it.id == p2p.id }
    }
  }
  return profile.routes.sortedBy { if (it.id == profile.activeRouteId) 0 else 1 }
}

/**
 * Staggered Happy Eyeballs route racing: when a P2P route is preferred and an HTTPS fallback
 * route exists, start verifying P2P immediately and launch the first HTTPS fallback in parallel
 * after [staggerMs] if P2P has not finished yet. Returns whichever succeeds first and cancels the
 * slower in-flight probe.
 */
internal fun <T> raceRoutesStaggered(
  routes: List<GatewayRoute>,
  staggerMs: Long = GatewaySession.HAPPY_EYEBALLS_STAGGER_MS,
  executor: ExecutorService = HAPPY_EYEBALLS_EXECUTOR,
  isFatal: (Exception) -> Boolean = { false },
  attempt: (GatewayRoute) -> T,
): T {
  require(routes.isNotEmpty()) { "NO_VERIFIED_ROUTE" }
  if (!shouldRaceP2pWithFallback(routes)) {
    var last: Exception = IllegalStateException("NO_VERIFIED_ROUTE")
    for (route in routes) {
      try {
        return attempt(route)
      } catch (error: Exception) {
        if (isFatal(error)) throw error
        last = error
      }
    }
    throw last
  }

  val primary = routes[0]
  val fallbackIndex = routes.indexOfFirst { it.kind != "p2p" }
  val fallback = routes[fallbackIndex]
  val remaining = routes.filterIndexed { index, _ -> index != 0 && index != fallbackIndex }

  val completion = ExecutorCompletionService<Result<T>>(executor)
  var primaryFuture: Future<Result<T>>? = null
  var fallbackFuture: Future<Result<T>>? = null
  var last: Exception = IllegalStateException("NO_VERIFIED_ROUTE")

  fun runAttempt(route: GatewayRoute): Result<T> = try {
    Result.success(attempt(route))
  } catch (error: Exception) {
    Result.failure(error)
  }

  try {
    primaryFuture = completion.submit { runAttempt(primary) }
    val early = completion.poll(staggerMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
    if (early != null) {
      val result = early.get()
      if (result.isSuccess) return result.getOrThrow()
      val error = (result.exceptionOrNull() as? Exception)
        ?: IllegalStateException("NO_VERIFIED_ROUTE", result.exceptionOrNull())
      if (isFatal(error)) throw error
      last = error
      // Primary failed fast before staggerMs elapsed; try fallback immediately.
      try {
        return attempt(fallback)
      } catch (fallbackError: Exception) {
        if (isFatal(fallbackError)) throw fallbackError
        last = fallbackError
      }
    } else {
      // Primary is still pending after staggerMs; launch HTTPS fallback in parallel.
      fallbackFuture = completion.submit { runAttempt(fallback) }
      var pending = 2
      while (pending > 0) {
        val done = completion.take()
        pending--
        val result = done.get()
        if (result.isSuccess) {
          primaryFuture.cancel(true)
          fallbackFuture.cancel(true)
          return result.getOrThrow()
        }
        val error = (result.exceptionOrNull() as? Exception)
          ?: IllegalStateException("NO_VERIFIED_ROUTE", result.exceptionOrNull())
        if (isFatal(error)) {
          primaryFuture.cancel(true)
          fallbackFuture.cancel(true)
          throw error
        }
        last = error
      }
    }

    for (route in remaining) {
      try {
        return attempt(route)
      } catch (error: Exception) {
        if (isFatal(error)) throw error
        last = error
      }
    }
    throw last
  } catch (interrupted: InterruptedException) {
    Thread.currentThread().interrupt()
    throw interrupted
  } finally {
    primaryFuture?.cancel(true)
    fallbackFuture?.cancel(true)
  }
}

/** One verified Gateway session shared by Assistant and Conversations. All calls are blocking: use an IO dispatcher. */
class GatewaySession internal constructor(
  private val context: Context,
  private val http: GatewayHttp,
  private val identity: DeviceIdentity,
  private val store: AndroidSecureStore,
  private val linkTransport: XopcLinkTransport,
  private val happyEyeballsStaggerMs: Long = HAPPY_EYEBALLS_STAGGER_MS,
  private val registerAsPrimary: Boolean = true,
  internal val cloudAuth: CloudAuthClient = CloudAuthClient(),
  private val cloudWakeDelaysMs: LongArray = CLOUD_WAKE_BACKOFF_MS,
  private val transientRetryDelaysMs: LongArray = TRANSIENT_RETRY_BACKOFF_MS,
) {
  init {
    if (registerAsPrimary) {
      primarySessionRef = WeakReference(this)
    }
  }

  constructor(
    context: Context,
    http: GatewayHttp = GatewayTransport(),
    identity: DeviceIdentity = DeviceIdentity(),
    store: AndroidSecureStore = AndroidSecureStore(context),
    cloudAuth: CloudAuthClient = CloudAuthClient(),
  ) : this(
    context,
    http,
    identity,
    store,
    XopcLinkTransport(context.applicationContext, store),
    cloudAuth = cloudAuth,
  )

  internal fun deviceCapabilityAllowed(profile: GatewayProfile, tool: String): Boolean =
    store.read(capabilityKey(profile, tool)) == "allowed"

  internal fun allowDeviceCapability(profile: GatewayProfile, tool: String) {
    if (currentProfile() != profile) throw SecurityException()
    store.write(capabilityKey(profile, tool), "allowed")
  }

  private fun capabilityKey(profile: GatewayProfile, tool: String) =
    "device-capability." + DeviceRequestProof.digest("${profile.gatewayPublicKey}\n${profile.deviceId}\n$tool".toByteArray())

  internal fun clarificationRecord(key: String): String? = store.read(clarificationScope(key))
  internal fun writeClarificationRecord(key: String, value: String?) {
    val scoped = clarificationScope(key)
    if (value == null) store.remove(scoped) else store.write(scoped, value)
  }
  private fun clarificationScope(key: String): String {
    val current = currentProfile() ?: error("NOT_PAIRED")
    return clarificationRecordKey("${current.gatewayId}.${current.deviceId}", key)
  }
  private val verifiedRoutes = ConcurrentHashMap<String, Long>()
  private val lastP2pBootstrapAttemptMs = ConcurrentHashMap<String, Long>()
  private val lastP2pBootstrapUnavailableMs = ConcurrentHashMap<String, Long>()
  private val tokenLock = Any()
  private val routeEvaluations = RouteEvaluationGate()
  @Volatile private var clockOffsetMs: Long = 0
  @Volatile private var networkEnvironment: NetworkEnvironment = NetworkEnvironment.OTHER
  @Volatile private var lastProactiveEvaluationMs: Long = 0L

  internal fun nowMs(): Long = (System.currentTimeMillis() + clockOffsetMs).coerceAtLeast(0L)

  fun updateNetworkEnvironment(environment: NetworkEnvironment) {
    routeEvaluations.invalidate()
    networkEnvironment = environment
    XopcNetBridge.updateOsState(environment)
    GatewayHttpClients.evictIdleConnections()
  }

  fun currentNetworkEnvironment(): NetworkEnvironment = networkEnvironment

  internal fun effectiveHappyEyeballsStaggerMs(): Long =
    if (happyEyeballsStaggerMs != HAPPY_EYEBALLS_STAGGER_MS) {
      happyEyeballsStaggerMs
    } else {
      networkEnvironment.happyEyeballsStaggerMs
    }

  /**
   * Make-before-break smart route evaluation on network switches or transport failures.
   * Returns true if the active route switched to a newly verified better/healthy route.
   */
  fun evaluateBestRoute(
    environment: NetworkEnvironment = networkEnvironment,
    forceFailover: Boolean = false,
    skipP2pReprobe: Boolean = false,
  ): Boolean {
    if (environment == NetworkEnvironment.OFFLINE) return false
    val (current, ticket) = synchronized(this) {
      val current = profile ?: return false
      if (current.routes.size < 2) return false
      if (!forceFailover) {
        if (current.pinnedRoute) return false
        val now = System.currentTimeMillis()
        if (now - lastProactiveEvaluationMs < PROACTIVE_ROUTE_SWITCH_COOLDOWN_MS) return false
      }
      val ticket = routeEvaluations.begin(forceFailover) ?: return false
      if (!forceFailover) lastProactiveEvaluationMs = System.currentTimeMillis()
      current to ticket
    }

    try {
      val previousRouteId = current.activeRouteId
      val p2pRoute = current.routes.firstOrNull { it.kind == "p2p" }
      val peer = current.p2pLink
      if (!forceFailover && p2pRoute != null && peer != null) {
        if (previousRouteId == p2pRoute.id) {
          // Currently on P2P: verify health first without shaking a working tunnel.
          val healthy = runCatching {
            val bearer = token()
            val origin = verifyRoute(current, p2pRoute, bearer)
            withLoopbackHealing(current, origin) { http.request(origin, "/api/health", "GET", "", bearer) }
            true
          }.getOrDefault(false)
          if (healthy) return false
          XopcNetBridge.recordP2pFallback()
          if (!skipP2pReprobe) reprobeP2pNetwork()
        } else {
          // Respect anti-flapping cooldown before probing P2P again.
          if (XopcNetBridge.p2pFlapCooldownRemainingMs() > 0L) return false
          // Stability-gated make-before-break evaluation: require 2 consecutive clean P2P probes
          // separated by the stability interval (overlapping with cellular hole-punch observation)
          // and verify steady P2P RTT is competitive with the active HTTPS route before promoting.
          if (!skipP2pReprobe) reprobeP2pNetwork()
          val canUpgrade = runCatching {
            val bearer = token()
            val probe1Start = System.currentTimeMillis()
            val origin1 = verifyRoute(current, p2pRoute, bearer)
            withLoopbackHealing(current, origin1) { http.request(origin1, "/api/health", "GET", "", bearer) }
            val rtt1 = (System.currentTimeMillis() - probe1Start).coerceAtLeast(1L)
            XopcNetBridge.recordRouteOutcome(p2pRoute.id, rttMs = rtt1, failed = false)

            val observeStart = System.currentTimeMillis()
            var pathKind = linkTransport.peerPath(peer)?.selectedKind
            var isDirect = pathKind in DIRECT_P2P_PATH_KINDS
            if (environment != NetworkEnvironment.WIFI && !isDirect) {
              val windowMs = XopcNetBridge.p2pObservationWindowMs(environment)
              val deadline = observeStart + windowMs
              while (!isDirect && System.currentTimeMillis() < deadline) {
                Thread.sleep(400L)
                pathKind = linkTransport.peerPath(peer)?.selectedKind
                isDirect = pathKind in DIRECT_P2P_PATH_KINDS
              }
            }
            if (environment != NetworkEnvironment.WIFI && !isDirect) {
              return@runCatching false
            }
            val elapsedObserve = System.currentTimeMillis() - observeStart
            val remainingStabilityMs = XopcNetBridge.P2P_STABILITY_PROBE_INTERVAL_MS - elapsedObserve
            if (remainingStabilityMs > 0L) {
              Thread.sleep(remainingStabilityMs)
            }

            val probe2Start = System.currentTimeMillis()
            val origin2 = verifyRoute(current, p2pRoute, bearer)
            withLoopbackHealing(current, origin2) { http.request(origin2, "/api/health", "GET", "", bearer) }
            val rtt2 = (System.currentTimeMillis() - probe2Start).coerceAtLeast(1L)
            XopcNetBridge.recordRouteOutcome(p2pRoute.id, rttMs = rtt2, failed = false)

            val finalPath = linkTransport.peerPath(peer)?.selectedKind ?: pathKind
            XopcNetBridge.evaluateP2pUpgradeGate(
              env = environment,
              p2pRouteId = p2pRoute.id,
              p2pPath = finalPath,
              probeRttsMs = listOf(rtt1, rtt2),
              activeHttpsRouteId = previousRouteId,
            ).allowed
          }.getOrElse { error ->
            if (error is InterruptedException) {
              Thread.currentThread().interrupt()
              throw error
            }
            XopcNetBridge.recordRouteOutcome(p2pRoute.id, failed = true)
            false
          }
          if (!canUpgrade) return false
          return persistEvaluatedRoute(current, ticket, p2pRoute.id)
        }
      }

      if (!synchronized(this) { profile === current && routeEvaluations.isCurrent(ticket) }) return false
      val (winner, _) = runCatching {
        probeStatusRoute(current, recovering = forceFailover)
      }.getOrNull() ?: return false
      return persistEvaluatedRoute(current, ticket, winner.id)
    } finally {
      synchronized(this) { routeEvaluations.finish(ticket) }
    }
  }

  private fun persistEvaluatedRoute(current: GatewayProfile, ticket: Any, routeId: String): Boolean =
    synchronized(this) {
      if (profile !== current || !routeEvaluations.isCurrent(ticket) || current.activeRouteId == routeId) return false
      val updated = current.copy(activeRouteId = routeId, pinnedRoute = false)
      val catalog = readCatalog()
      writeCatalog(catalog.copy(profiles = catalog.profiles.map {
        if (it.gatewayId == current.gatewayId) updated else it
      }))
      store.write("profile", profileJson(updated).toString())
      profile = updated
      true
    }

  fun disconnect() {
    verifiedRoutes.clear()
    linkTransport.close()
  }

  /** Returns the resolved loopback proxy origin for the active P2P route (for make-before-break handoff). */
  internal fun resolvePreferredP2pOrigin(expectedGatewayId: String): String? {
    val current = synchronized(this) { profile } ?: return null
    if (current.gatewayId != expectedGatewayId || current.isCloud) return null
    val active = current.routes.firstOrNull { it.id == current.activeRouteId } ?: return null
    if (active.kind != "p2p" || current.p2pLink == null) return null
    val bearer = token()
    return verifyRoute(current, active, bearer)
  }

  /** Returns the live XOPC Link path snapshot for the active Gateway when using its P2P route. */
  fun activeP2pPathSnapshot(): XopcLinkPathSnapshot? {
    val active = synchronized(this) { profile } ?: return null
    val peer = active.p2pLink ?: return null
    val activeRoute = active.routes.firstOrNull { it.id == active.activeRouteId }
    if (activeRoute?.kind != "p2p") return null
    return linkTransport.peerPath(peer)
  }

  /** Forces an immediate P2P network re-probe followed by a 1.5s stabilization follow-up probe. */
  fun reprobeP2pNetwork() {
    linkTransport.reprobeNetwork()
  }

  /** Warms the embedded Iroh runtime and peer loopback proxy in background for the active profile. */
  fun prewarmP2pIfAvailable() {
    val peer = synchronized(this) { profile?.takeIf { !it.isCloud }?.p2pLink } ?: return
    linkTransport.prewarm(peer)
  }

  /**
   * Silent P2P upgrade & LAN directAddrs sync for already-paired self-hosted gateways.
   * Registers this device's Iroh EndpointId via `POST /api/p2p-link/peers/register`, verifies
   * the Ed25519-signed `p2p-link-bootstrap-v1` payload, and persists the upgraded P2P route.
   */
  fun bootstrapP2pIfNeeded(force: Boolean = false): Boolean {
    val current = synchronized(this) { profile } ?: return false
    if (current.isCloud || !AndroidXopcLinkNative.isAvailable) return false
    val now = System.currentTimeMillis()
    if (!force) {
      val unavailableAt = lastP2pBootstrapUnavailableMs[current.gatewayId] ?: 0L
      if (unavailableAt > 0L && now - unavailableAt < P2P_BOOTSTRAP_UNAVAILABLE_COOLDOWN_MS) return false
      val attemptedAt = lastP2pBootstrapAttemptMs[current.gatewayId] ?: 0L
      if (attemptedAt > 0L && now - attemptedAt < P2P_BOOTSTRAP_TRANSIENT_COOLDOWN_MS) return false
    }
    lastP2pBootstrapAttemptMs[current.gatewayId] = now
    val localEndpointId = runCatching {
      val existing = current.p2pLink
      if (existing != null) linkTransport.endpointId(existing) else linkTransport.localEndpointId()
    }.getOrNull() ?: return false

    val rawReply = runCatching {
      request(
        path = "/api/p2p-link/peers/register",
        method = "POST",
        body = JSONObject().put("endpointId", localEndpointId).toString(),
        expectedGatewayId = current.gatewayId,
      )
    }.getOrNull() ?: return false

    val reply = runCatching { JSONObject(rawReply) }.getOrNull() ?: return false
    if (!reply.optBoolean("ok")) return false
    if (!reply.optBoolean("available")) {
      lastP2pBootstrapUnavailableMs[current.gatewayId] = System.currentTimeMillis()
      return false
    }
    val signedPayload = reply.optString("signedPayload")
    val signature = reply.optString("signature")
    if (signedPayload.isBlank() || signature.isBlank()) return false

    val payload = runCatching {
      val verified = PairingProtocol.verifyEnvelope(
        PairingProtocol.decodeBase64Url(current.gatewayPublicKey),
        SignedEnvelope(signedPayload, signature),
      )
      JSONObject(verified.toString(Charsets.UTF_8))
    }.getOrNull() ?: return false

    val gatewayEndpointId = payload.optString("gatewayEndpointId").trim().lowercase()
    val issuedAt = payload.optLong("issuedAt", 0L)
    val relayArray = payload.optJSONArray("relayUrls")
    val relayUrl = runCatching {
      PairingProtocol.secureHttpsUrl(relayArray?.optString(0)?.trim().orEmpty())
    }.getOrNull() ?: return false
    val discoveryUrl = payload.optString("discoveryUrl").trim().takeIf(String::isNotEmpty)?.let {
      runCatching { PairingProtocol.secureHttpsUrl(it) }.getOrNull()
    }
    if (payload.optString("purpose") != "p2p-link-bootstrap-v1" ||
      payload.optString("gatewayId") != current.gatewayId ||
      payload.optString("deviceId") != current.deviceId ||
      !gatewayEndpointId.matches(Regex("[0-9a-f]{64}")) ||
      kotlin.math.abs(nowMs() - issuedAt) > 300_000L
    ) {
      return false
    }
    val directAddrs = buildList {
      val arr = payload.optJSONArray("directAddrs")
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val addr = arr.optString(i).trim()
          if (addr.isNotEmpty() && addr !in this) add(addr)
        }
      }
    }
    val nextPeer = P2pLinkInvitation(
      endpointId = gatewayEndpointId,
      relayUrl = relayUrl,
      discoveryUrl = discoveryUrl,
      directAddrs = directAddrs,
    )
    val p2pRoute = GatewayRoute("p2p", "p2p", nextPeer.routeOrigin)
    current.p2pLink?.takeIf { it.endpointId != nextPeer.endpointId }?.let { stalePeer ->
      linkTransport.invalidatePeerProxy(stalePeer)
    }
    val updated = synchronized(this) {
      val active = profile
      if (active == null || active.gatewayId != current.gatewayId) return@synchronized null
      val nextRoutes = listOf(p2pRoute) + active.routes.filterNot { it.kind == "p2p" }
      val nextProfile = active.copy(routes = nextRoutes, p2pLink = nextPeer)
      val catalog = readCatalog()
      writeCatalog(catalog.copy(profiles = catalog.profiles.map {
        if (it.gatewayId == nextProfile.gatewayId) nextProfile else it
      }))
      store.write("profile", profileJson(nextProfile).toString())
      profile = nextProfile
      nextProfile
    } ?: return false
    lastP2pBootstrapUnavailableMs.remove(updated.gatewayId)
    linkTransport.prewarm(nextPeer)
    return true
  }

  /**
   * Returns `true` only when the active Gateway route is a P2P XOPC Link session and the native
   * QUIC FFI library is loaded, so non-P2P/cloud sessions default to `["websocket-pcm"]`.
   */
  fun supportsP2pQuicVoice(): Boolean {
    if (!AndroidXopcLinkNative.isAvailable) return false
    val active = synchronized(this) { profile } ?: return false
    if (active.isCloud || active.p2pLink == null) return false
    val activeRoute = active.routes.firstOrNull { it.id == active.activeRouteId }
    return activeRoute?.kind == "p2p"
  }

  fun voiceAuth(): VoiceGatewayAuth {
    val (current, route) = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      val expected = scopedGatewayId.get()
      check(expected == null || active.gatewayId == expected) { "GATEWAY_CHANGED" }
      val selected = active.routes.firstOrNull { it.id == active.activeRouteId }
        ?: throw IllegalStateException("NO_VERIFIED_ROUTE")
      active to selected
    }
    val bearer = token()
    return VoiceGatewayAuth(verifyRoute(current, route, bearer), bearer)
  }

  fun cancelVoiceCall(call: VoiceCallConnection, body: String) {
    // A retired ticket must not hold the lock for authentication on a new route.
    http.cancelVoiceCall(call.origin, call.bearer, body)
  }

  fun uploadNoteMedia(path: String, name: String, mimeType: String, bytes: ByteArray,
    mutationId: String, durationSeconds: Int? = null): String {
    val active = synchronized(this) { profile ?: throw IllegalStateException("NOT_PAIRED") }
    val reqHeaders = headersFor(active, emptyMap())
    var auth = voiceAuth()
    return executeWithResilience(active, retryTransient = true) {
      try {
        withLoopbackHealing(active, auth.origin) {
          http.uploadMultipartWithHeaders(auth.origin, path, auth.bearer, name, mimeType, bytes,
            mutationId, durationSeconds, reqHeaders)
        }
      } catch (failure: GatewayHttpException) {
        if (!isGatewayAuth401(failure)) throw failure
        synchronized(tokenLock) { invalidateAccessTokenLocked(active, auth.bearer) }
        auth = voiceAuth()
        withLoopbackHealing(active, auth.origin) {
          http.uploadMultipartWithHeaders(auth.origin, path, auth.bearer, name, mimeType, bytes,
            mutationId, durationSeconds, reqHeaders)
        }
      }
    }
  }
  internal fun writeProductMedia(path: String, method: String, contentType: String,
    parts: List<ByteArray>, headers: Map<String, String> = emptyMap()): String {
    val expected = scopedGatewayId.get()
    val active = synchronized(this) {
      val current = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(expected == null || current.gatewayId == expected) { "GATEWAY_CHANGED" }
      current
    }
    val reqHeaders = headersFor(active, headers)
    fun auth(): VoiceGatewayAuth {
      check(expected == null || profile?.gatewayId == expected) { "GATEWAY_CHANGED" }
      return voiceAuth()
    }
    var currentAuth = auth()
    return executeWithResilience(active, retryTransient = false) {
      try {
        withLoopbackHealing(active, currentAuth.origin) {
          http.writeProductMedia(currentAuth.origin, path, method, currentAuth.bearer, contentType, parts, reqHeaders)
        }
      } catch (error: GatewayHttpException) {
        if (!isGatewayAuth401(error)) throw error
        synchronized(tokenLock) {
          if (expected == null || profile?.gatewayId == expected) {
            invalidateAccessTokenLocked(active, currentAuth.bearer)
          }
        }
        currentAuth = auth()
        withLoopbackHealing(active, currentAuth.origin) {
          http.writeProductMedia(currentAuth.origin, path, method, currentAuth.bearer, contentType, parts, reqHeaders)
        }
      }
    }
  }

  internal fun writeProductMediaFile(
    path: String,
    method: String,
    contentType: String,
    prefix: ByteArray,
    file: java.io.File,
    suffix: ByteArray,
    headers: Map<String, String> = emptyMap(),
  ): String {
    val expected = scopedGatewayId.get()
    val active = synchronized(this) {
      val current = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(expected == null || current.gatewayId == expected) { "GATEWAY_CHANGED" }
      current
    }
    val reqHeaders = headersFor(active, headers)
    fun auth(): VoiceGatewayAuth {
      check(expected == null || profile?.gatewayId == expected) { "GATEWAY_CHANGED" }
      return voiceAuth()
    }
    var currentAuth = auth()
    return executeWithResilience(active, retryTransient = false) {
      try {
        withLoopbackHealing(active, currentAuth.origin) {
          http.writeProductMediaFile(
            currentAuth.origin, path, method, currentAuth.bearer,
            contentType, prefix, file, suffix, reqHeaders,
          )
        }
      } catch (error: GatewayHttpException) {
        if (!isGatewayAuth401(error)) throw error
        synchronized(tokenLock) {
          if (expected == null || profile?.gatewayId == expected) {
            invalidateAccessTokenLocked(active, currentAuth.bearer)
          }
        }
        currentAuth = auth()
        withLoopbackHealing(active, currentAuth.origin) {
          http.writeProductMediaFile(
            currentAuth.origin, path, method, currentAuth.bearer,
            contentType, prefix, file, suffix, reqHeaders,
          )
        }
      }
    }
  }

  fun transcribeAudio(bytes: ByteArray, language: String): String {
    val active = synchronized(this) { profile ?: throw IllegalStateException("NOT_PAIRED") }
    val reqHeaders = headersFor(active, emptyMap())
    var auth = voiceAuth()
    val raw = executeWithResilience(active, retryTransient = false) {
      try {
        withLoopbackHealing(active, auth.origin) {
          http.transcribeAudioWithHeaders(auth.origin, auth.bearer, bytes, language, reqHeaders)
        }
      } catch (failure: GatewayHttpException) {
        if (!isGatewayAuth401(failure)) throw failure
        synchronized(tokenLock) { invalidateAccessTokenLocked(active, auth.bearer) }
        auth = voiceAuth()
        withLoopbackHealing(active, auth.origin) {
          http.transcribeAudioWithHeaders(auth.origin, auth.bearer, bytes, language, reqHeaders)
        }
      }
    }
    val result = JSONObject(raw)
    require(result.optBoolean("ok") && result.optJSONObject("payload")?.optString("text")?.isNotBlank() == true) {
      "EMPTY_TRANSCRIPTION"
    }
    return result.getJSONObject("payload").getString("text").trim()
  }
  @Volatile private var profile: GatewayProfile? = null
  @Volatile private var accessToken: String? = null
  @Volatile private var accessExpiresAt: Long = 0
  private val scopedGatewayId = ThreadLocal<String?>()

  fun request(path: String, method: String = "GET", body: String = "",
    headers: Map<String, String> = emptyMap(), expectedGatewayId: String? = null): String =
    requestWithOrigin(path, method, body, headers, expectedGatewayId).body

  /**
   * Races `xopc-link` (P2P) against an HTTPS fallback (`xopc-secure-link` / `tailscale` / `custom-https`)
   * with a P2P-first dynamic stagger (from `XopcNetBridge`, 0ms when P2P circuit is open, 900-1200ms
   * when healthy/warm) so realtime reconnects prefer P2P without stalling behind a dead P2P route.
   */
  internal fun raceHealthRoute(
    expectedGatewayId: String? = null,
    staggerMs: Long? = null,
  ): RoutedGatewayResponse {
    val requiredGatewayId = expectedGatewayId ?: scopedGatewayId.get()
    val (current, routes) = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(requiredGatewayId == null || active.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
      active to orderedCandidateRoutes(active)
    }
    if (!shouldRaceP2pWithFallback(routes)) {
      return requestWithOrigin("/api/health", "GET", "", expectedGatewayId = requiredGatewayId)
    }
    val p2pRoute = routes[0]
    val p2pTripped = staggerMs == null && XopcNetBridge.isRouteCircuitOpen(p2pRoute.id)
    val effectiveRoutes = if (p2pTripped) routes.drop(1) + p2pRoute else routes
    val effectiveStaggerMs = staggerMs ?: run {
      val warm = current.p2pLink?.let { linkTransport.isPeerWarm(it) } == true
      XopcNetBridge.realtimeStaggerMs(p2pRoute.id, p2pWarm = warm, recovering = false)
    }
    var bearer = token()
    val startedAt = System.currentTimeMillis()
    val (winningRoute, response) = raceRoutesStaggered(
      routes = effectiveRoutes,
      staggerMs = effectiveStaggerMs,
    ) { route ->
      try {
        var origin = verifyRoute(current, route, bearer)
        val body = try {
          withLoopbackHealing(current, origin) {
            http.requestWithHeaders(origin, "/api/health", "GET", "", bearer, emptyMap())
          }
        } catch (error: GatewayHttpException) {
          if (!isGatewayAuth401(error)) throw error
          bearer = synchronized(tokenLock) {
            check(requiredGatewayId == null || profile?.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
            invalidateAccessTokenLocked(current, bearer)
            token()
          }
          origin = verifyRoute(current, route, bearer)
          withLoopbackHealing(current, origin) {
            http.requestWithHeaders(origin, "/api/health", "GET", "", bearer, emptyMap())
          }
        }
        route to RoutedGatewayResponse(origin, body)
      } catch (error: Exception) {
        if (route.kind == "p2p" && error !is GatewayHttpException) {
          XopcNetBridge.recordRouteOutcome(route.id, failed = true)
        }
        throw error
      }
    }
    val elapsedMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
    XopcNetBridge.recordRouteOutcome(winningRoute.id, rttMs = elapsedMs, failed = false)
    if (winningRoute.id != current.activeRouteId) synchronized(this) {
      val active = profile
      if (active === current) {
        val updated = current.copy(activeRouteId = winningRoute.id)
        val catalog = readCatalog()
        writeCatalog(catalog.copy(profiles = catalog.profiles.map {
          if (it.gatewayId == updated.gatewayId) updated else it
        }))
        store.write("profile", profileJson(updated).toString())
        profile = updated
      }
    }
    return response
  }

  /**
   * Executes a request strictly on a previously verified `origin` so ticket issuance and WebSocket
   * upgrade stay bound to the same winning route without racing against concurrent route updates.
   */
  internal fun webSocketHeaders(origin: String, path: String, ticket: String): Map<String, String> {
    val active = synchronized(this) { profile }
    if (active?.isCloud == true) {
      return XopcClientMetadata.headers() + ("Authorization" to "Bearer ${token()}")
    }
    return XopcClientMetadata.headers() + ("X-Xopc-Proof" to DeviceRequestProof.connection(origin, path, ticket))
  }

  private fun cloudOriginFor(target: GatewayProfile): String =
    PairingProtocol.secureOrigin(
      target.routes.firstOrNull { it.id == target.activeRouteId }?.url
        ?: target.routes.firstOrNull()?.url
        ?: DEFAULT_CLOUD_ORIGIN,
    )

  private fun headersFor(target: GatewayProfile, headers: Map<String, String>): Map<String, String> =
    XopcClientMetadata.headers() + headers

  private fun invalidateAccessTokenLocked(current: GatewayProfile, failedBearer: String) {
    if (accessToken == failedBearer) {
      accessToken = null
      accessExpiresAt = 0L
    }
    if (current.isCloud) {
      synchronized(refreshLockFor(current.gatewayId)) {
        if (store.read("access.${current.gatewayId}") == failedBearer) {
          store.remove("access.${current.gatewayId}")
          store.remove("access-exp.${current.gatewayId}")
        }
      }
    }
  }

  private fun isSafeToRetryTransient(method: String, path: String, headers: Map<String, String>): Boolean {
    if (method == "GET") return true
    if (headers.containsKey("Idempotency-Key")) return true
    if (method == "POST") {
      val clean = path.substringBefore('?')
      if (clean == "/api/realtime/tickets" ||
        clean == "/api/endpoint-tools/principals" ||
        clean == "/api/assistant" ||
        clean.matches(Regex("/api/files/spaces/[^/]+/upload"))) {
        return true
      }
    }
    return false
  }

  private fun isTransientHttpError(error: GatewayHttpException): Boolean {
    if (error.status !in setOf(408, 502, 503, 504)) return false
    val code = error.code?.lowercase() ?: return true
    return code in TRANSIENT_HTTP_ERROR_CODES
  }

  private fun <T> executeWithResilience(
    current: GatewayProfile,
    retryTransient: Boolean,
    block: () -> T,
  ): T {
    if (!current.isCloud && !retryTransient) return block()
    var wakeAttempt = 0
    var transientAttempt = 0
    var beganWake = false
    try {
      while (true) {
        try {
          val result = block()
          if (current.isCloud) {
            if (beganWake) {
              CloudRuntimeStatus.endWake(succeeded = true)
              beganWake = false
            } else {
              CloudRuntimeStatus.clearWaking()
            }
            CloudRuntimeStatus.clearInsufficientCredits()
          }
          return result
        } catch (error: GatewayHttpException) {
          if (current.isCloud) {
            if (isInsufficientCreditsResponse(error.status, error.code, error.body)) {
              CloudRuntimeStatus.markInsufficientCredits()
              beganWake = false
              throw error
            }
            if (isCloudInviteRequiredResponse(error.status, error.code, error.body)) {
              val revoked = error.code?.lowercase() == "access_revoked" ||
                error.body?.lowercase()?.contains("access_revoked") == true
              CloudRuntimeStatus.markInviteRequired(revoked = revoked)
              beganWake = false
              throw error
            }
            if (isCloudWakingResponse(error.status, error.code, error.body, error.retryAfterMs) &&
              wakeAttempt < cloudWakeDelaysMs.size && !Thread.currentThread().isInterrupted) {
              if (!beganWake) {
                CloudRuntimeStatus.beginWake()
                beganWake = true
              }
              val delayMs = if (cloudWakeDelaysMs === CLOUD_WAKE_BACKOFF_MS && error.retryAfterMs != null) {
                error.retryAfterMs.coerceIn(400L, 4_000L)
              } else {
                cloudWakeDelaysMs[wakeAttempt]
              }
              wakeAttempt++
              if (delayMs > 0L) Thread.sleep(delayMs)
              continue
            }
          }
          if (retryTransient && isTransientHttpError(error) &&
            transientAttempt < transientRetryDelaysMs.size &&
            networkEnvironment != NetworkEnvironment.OFFLINE &&
            !Thread.currentThread().isInterrupted) {
            val delayMs = transientRetryDelaysMs[transientAttempt++]
            if (delayMs > 0L) Thread.sleep(delayMs)
            continue
          }
          throw error
        } catch (error: IOException) {
          if (error is InterruptedIOException && Thread.currentThread().isInterrupted) throw error
          if (retryTransient &&
            transientAttempt < transientRetryDelaysMs.size &&
            networkEnvironment != NetworkEnvironment.OFFLINE &&
            !Thread.currentThread().isInterrupted) {
            val delayMs = transientRetryDelaysMs[transientAttempt++]
            if (delayMs > 0L) Thread.sleep(delayMs)
            continue
          }
          throw error
        }
      }
    } finally {
      if (beganWake) {
        CloudRuntimeStatus.endWake(succeeded = false)
      }
    }
  }

  @Synchronized
  fun startCloudSocialSignIn(
    provider: String,
    origin: String = DEFAULT_CLOUD_ORIGIN,
    redirectUri: String = "${ai.xopc.mobile.BuildConfig.AUTH_CALLBACK_SCHEME}://auth/callback",
  ): CloudSocialAuthRequest {
    val req = cloudAuth.createSocialSignInRequest(
      origin = origin,
      provider = provider,
      redirectUri = redirectUri,
    )
    val pending = JSONObject()
      .put("provider", req.provider)
      .put("state", req.state)
      .put("codeVerifier", req.codeVerifier)
      .put("redirectUri", req.redirectUri)
      .put("origin", PairingProtocol.secureOrigin(origin))
      .put("createdAtMs", System.currentTimeMillis())
      .toString()
    store.write("cloud.pending_social_oauth", pending)
    return req
  }

  @Synchronized
  fun hasPendingCloudSocialSignIn(): Boolean {
    val raw = store.read("cloud.pending_social_oauth") ?: return false
    val json = runCatching { JSONObject(raw) }.getOrNull() ?: return false
    val createdAt = json.optLong("createdAtMs", 0L)
    if (createdAt <= 0L || System.currentTimeMillis() - createdAt > 10 * 60_000L) {
      store.remove("cloud.pending_social_oauth")
      return false
    }
    return json.optString("provider").isNotBlank() && json.optString("state").isNotBlank()
  }

  fun completeCloudSocialSignIn(
    providerHint: String?,
    callbackUri: String,
    deviceName: String? = null,
  ): CloudTokens {
    val raw = synchronized(this) {
      val current = store.read("cloud.pending_social_oauth")
      store.remove("cloud.pending_social_oauth")
      current
    }
    val pending = raw?.let { runCatching { JSONObject(it) }.getOrNull() }
    val createdAt = pending?.optLong("createdAtMs", 0L) ?: 0L
    val isFresh = createdAt > 0L && System.currentTimeMillis() - createdAt <= 10 * 60_000L
    if (pending == null || !isFresh) {
      throw CloudAuthException(400, "STATE_EXPIRED", "OAuth sign-in session expired or missing")
    }
    val provider = pending.optString("provider").takeIf(String::isNotBlank)
      ?: throw CloudAuthException(400, "INVALID_CALLBACK", "Missing OAuth provider")
    val expectedState = pending.optString("state").takeIf(String::isNotBlank)
      ?: throw CloudAuthException(400, "STATE_MISMATCH", "Missing expected OAuth state")
    val codeVerifier = pending.optString("codeVerifier").takeIf(String::isNotBlank)
    val redirectUri = pending.optString("redirectUri").takeIf(String::isNotBlank)
    val origin = pending.optString("origin").takeIf(String::isNotBlank) ?: DEFAULT_CLOUD_ORIGIN
    return cloudAuth.completeSocialSignIn(
      origin = origin,
      provider = provider,
      callbackUri = callbackUri,
      expectedState = expectedState,
      codeVerifier = codeVerifier,
      redirectUri = redirectUri,
      deviceName = deviceName,
    )
  }

  @Synchronized
  fun activateCloudSession(
    tokens: CloudTokens,
    email: String,
    origin: String = DEFAULT_CLOUD_ORIGIN,
    displayName: String? = null,
  ): GatewayProfile {
    val secureOrigin = PairingProtocol.secureOrigin(origin)
    val gatewayId = cloudProfileGatewayId(secureOrigin)
    val normalizedEmail = email.trim().lowercase()
    val profileName = displayName?.trim()?.takeIf(String::isNotEmpty)
      ?: tokens.displayName?.trim()?.takeIf(String::isNotEmpty)
      ?: "XOPC Cloud"
    val route = GatewayRoute(id = "cloud", kind = "cloud", url = secureOrigin)
    val result = GatewayProfile(
      gatewayId = gatewayId,
      name = profileName,
      gatewayPublicKey = "",
      deviceId = "cloud-android",
      routes = listOf(route),
      activeRouteId = route.id,
      p2pLink = null,
      pinnedRoute = false,
      kind = GatewayProfile.KIND_CLOUD,
      cloudEmail = normalizedEmail,
    )
    store.write("access.$gatewayId", tokens.accessToken)
    store.write("access-exp.$gatewayId", tokens.accessTokenExpiresAt.toString())
    store.write("refresh.$gatewayId", tokens.refreshToken)
    val catalog = readCatalog()
    writeCatalog(GatewayCatalog(listOf(result) + catalog.profiles.filterNot { it.gatewayId == gatewayId }, gatewayId))
    store.write("profile", profileJson(result).toString())
    profile = result
    synchronized(tokenLock) {
      accessToken = tokens.accessToken
      accessExpiresAt = tokens.accessTokenExpiresAt
    }
    CloudRuntimeStatus.reset()
    val embeddedBootstrap = tokens.bootstrap
    if (embeddedBootstrap != null) {
      // Server already computed bootstrap and fired async prewarm when eligible.
      CloudRuntimeStatus.updateBootstrap(embeddedBootstrap)
    } else {
      val bootstrap = runCatching { cloudAuth.bootstrap(secureOrigin, tokens.accessToken) }.getOrNull()
      if (bootstrap != null) {
        CloudRuntimeStatus.updateBootstrap(bootstrap)
      }
      if (bootstrap?.accessAllowed != false) {
        cloudAuth.prewarm(secureOrigin, tokens.accessToken)
      }
    }
    return result
  }

  @Volatile private var lastCloudPrewarmAtMs: Long = 0L

  /**
   * Fires a non-blocking Cloud Cell prewarm (`/api/cloud/prewarm?wait=false`) when the active
   * profile is Cloud, throttled to once every 8 seconds so cold launch and foreground resume
   * begin waking a hibernated Cell immediately instead of waiting for API 503 retries.
   */
  fun prewarmCloudIfNeeded() {
    val active = synchronized(this) { profile } ?: return
    if (!active.isCloud) return
    val now = System.currentTimeMillis()
    if (now - lastCloudPrewarmAtMs < 8_000L) return
    lastCloudPrewarmAtMs = now
    runCatching {
      val bearer = token()
      if (bearer.isNotBlank()) {
        cloudAuth.prewarm(cloudOriginFor(active), bearer)
      }
    }
  }

  private fun storedCloudProfile(): GatewayProfile? = synchronized(this) {
    profile?.takeIf { it.isCloud } ?: readCatalog().profiles.firstOrNull { it.isCloud }
  }

  private fun cloudBearerFor(
    target: GatewayProfile,
    forceRefresh: Boolean = false,
    failedBearer: String? = null,
  ): String {
    val isActive = synchronized(this) { profile?.gatewayId == target.gatewayId }
    if (isActive) {
      if (forceRefresh) {
        return synchronized(tokenLock) {
          val toInvalidate = failedBearer ?: accessToken
          if (toInvalidate != null) invalidateAccessTokenLocked(target, toInvalidate)
          token()
        }
      }
      return token()
    }
    val origin = cloudOriginFor(target)
    if (!forceRefresh) {
      val cached = store.read("access.${target.gatewayId}")?.takeIf(String::isNotBlank)
      val expiresAt = store.read("access-exp.${target.gatewayId}")?.toLongOrNull() ?: 0L
      if (cached != null && (expiresAt == 0L || expiresAt - System.currentTimeMillis() > 60_000L)) {
        return cached
      }
    }
    return synchronized(refreshLockFor(target.gatewayId)) {
      val cached = store.read("access.${target.gatewayId}")?.takeIf(String::isNotBlank)
      val expiresAt = store.read("access-exp.${target.gatewayId}")?.toLongOrNull() ?: 0L
      if (cached != null && (expiresAt == 0L || expiresAt - System.currentTimeMillis() > 30_000L) &&
          (!forceRefresh || (failedBearer != null && cached != failedBearer))) {
        return@synchronized cached
      }
      val refreshToken = store.read("refresh.${target.gatewayId}")?.takeIf(String::isNotBlank)
        ?: throw IllegalStateException("NOT_PAIRED")
      try {
        val refreshed = cloudAuth.refresh(origin, refreshToken)
        store.write("access.${target.gatewayId}", refreshed.accessToken)
        store.write("access-exp.${target.gatewayId}", refreshed.accessTokenExpiresAt.toString())
        store.write("refresh.${target.gatewayId}", refreshed.refreshToken)
        refreshed.accessToken
      } catch (error: CloudAuthException) {
        if (error.status in setOf(401, 403)) throw IllegalStateException("DEVICE_AUTH_DENIED", error)
        throw error
      }
    }
  }

  private fun <T> withStoredCloudBearer(target: GatewayProfile, block: (origin: String, bearer: String) -> T): T {
    val origin = cloudOriginFor(target)
    val bearer = cloudBearerFor(target, forceRefresh = false)
    return try {
      block(origin, bearer)
    } catch (error: CloudAuthException) {
      if (error.status != 401) throw error
      val refreshed = cloudBearerFor(target, forceRefresh = true, failedBearer = bearer)
      try {
        block(origin, refreshed)
      } catch (retryError: CloudAuthException) {
        if (retryError.status in setOf(401, 403)) throw IllegalStateException("DEVICE_AUTH_DENIED", retryError)
        throw retryError
      }
    }
  }

  fun refreshCloudBootstrap(): CloudBootstrap? {
    val target = storedCloudProfile() ?: return null
    val bootstrap = withStoredCloudBearer(target) { origin, bearer ->
      cloudAuth.bootstrap(origin, bearer)
    }
    CloudRuntimeStatus.updateBootstrap(bootstrap)
    return bootstrap
  }

  fun fetchCloudCompanionDevices(): List<CloudCompanionDevice> {
    val target = storedCloudProfile() ?: return emptyList()
    return withStoredCloudBearer(target) { origin, bearer ->
      cloudAuth.fetchCompanionDevices(origin, bearer)
    }
  }

  fun setCloudCompanionPaused(deviceId: String, paused: Boolean) {
    val target = storedCloudProfile() ?: throw IllegalStateException("NOT_PAIRED")
    withStoredCloudBearer(target) { origin, bearer ->
      cloudAuth.setCompanionPaused(origin, bearer, deviceId, paused)
    }
  }

  fun redeemCloudInvite(code: String): CloudBootstrap? {
    val target = storedCloudProfile() ?: throw IllegalStateException("NOT_PAIRED")
    withStoredCloudBearer(target) { origin, bearer ->
      cloudAuth.redeemInviteCode(origin, bearer, code)
    }
    CloudRuntimeStatus.clearInviteRequired()
    val updated = refreshCloudBootstrap()
    if (updated?.accessAllowed != false && synchronized(this) { profile?.gatewayId == target.gatewayId }) {
      runCatching { cloudAuth.prewarm(cloudOriginFor(target), cloudBearerFor(target)) }
    }
    return updated
  }

  fun joinCloudWaitlist(note: String? = null): CloudBootstrap? {
    val target = storedCloudProfile() ?: throw IllegalStateException("NOT_PAIRED")
    withStoredCloudBearer(target) { origin, bearer ->
      cloudAuth.joinWaitlist(origin, bearer, note)
    }
    return refreshCloudBootstrap()
  }

  fun deleteCloudAccount(gatewayId: String): GatewayProfile? {
    val target = synchronized(this) {
      readCatalog().profiles.firstOrNull { it.gatewayId == gatewayId }
        ?: throw IllegalStateException("NOT_PAIRED")
    }
    require(target.isCloud) { "NOT_CLOUD_PROFILE" }
    withStoredCloudBearer(target) { origin, bearer ->
      cloudAuth.deleteAccount(origin, bearer)
    }
    return removeProfile(gatewayId, skipCloudLogout = true)
  }

  internal fun requestOnOrigin(
    origin: String,
    path: String,
    method: String,
    body: String,
    headers: Map<String, String> = emptyMap(),
    expectedGatewayId: String? = null,
  ): RoutedGatewayResponse {
    val requiredGatewayId = expectedGatewayId ?: scopedGatewayId.get()
    val current = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(requiredGatewayId == null || active.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
      active
    }
    val reqHeaders = headersFor(current, headers)
    var bearer = token()
    val result = executeWithResilience(current, retryTransient = isSafeToRetryTransient(method, path, reqHeaders)) {
      try {
        withLoopbackHealing(current, origin) {
          http.requestWithHeaders(origin, path, method, body, bearer, reqHeaders)
        }
      } catch (error: GatewayHttpException) {
        if (!isGatewayAuth401(error)) throw error
        bearer = synchronized(tokenLock) {
          check(requiredGatewayId == null || profile?.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
          invalidateAccessTokenLocked(current, bearer)
          token()
        }
        withLoopbackHealing(current, origin) {
          http.requestWithHeaders(origin, path, method, body, bearer, reqHeaders)
        }
      }
    }
    return RoutedGatewayResponse(origin, result)
  }

  internal fun requestWithOrigin(path: String, method: String, body: String,
    headers: Map<String, String> = emptyMap(), expectedGatewayId: String? = null): RoutedGatewayResponse {
    val requiredGatewayId = expectedGatewayId ?: scopedGatewayId.get()
    val (current, routes) = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(requiredGatewayId == null || active.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
      val p2pRoute = active.routes.firstOrNull { it.kind == "p2p" }
      val p2pOpen = p2pRoute != null && XopcNetBridge.isRouteCircuitOpen(p2pRoute.id)
      val candidateOrder = when {
        p2pOpen -> active.routes.filterNot { it.kind == "p2p" } + listOfNotNull(p2pRoute)
        !active.pinnedRoute && p2pRoute != null -> orderedCandidateRoutes(active)
        else -> active.routes.sortedBy { if (it.id == active.activeRouteId) 0 else 1 }
      }
      active to candidateOrder
    }
    val reqHeaders = headersFor(current, headers)
    val bearerRef = java.util.concurrent.atomic.AtomicReference(token())
    val retrySingleRouteTransient = routes.size == 1 && isSafeToRetryTransient(method, path, reqHeaders)

    fun executeOnRoute(route: GatewayRoute): Pair<GatewayRoute, RoutedGatewayResponse> {
      val startedAt = System.currentTimeMillis()
      var activeBearer = bearerRef.get()
      var origin = verifyRoute(current, route, activeBearer)
      val result = executeWithResilience(current, retryTransient = retrySingleRouteTransient) {
        try {
          withLoopbackHealing(current, origin) {
            http.requestWithHeaders(origin, path, method, body, activeBearer, reqHeaders)
          }
        } catch (error: GatewayHttpException) {
          if (!isGatewayAuth401(error)) throw error
          activeBearer = synchronized(tokenLock) {
            check(requiredGatewayId == null || profile?.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
            invalidateAccessTokenLocked(current, activeBearer)
            token()
          }
          bearerRef.set(activeBearer)
          origin = verifyRoute(current, route, activeBearer)
          withLoopbackHealing(current, origin) {
            http.requestWithHeaders(origin, path, method, body, activeBearer, reqHeaders)
          }
        }
      }
      val elapsedMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
      XopcNetBridge.recordRouteOutcome(route.id, rttMs = elapsedMs, failed = false)
      val p2pPath = if (route.kind == "p2p") current.p2pLink?.let { linkTransport.peerPath(it)?.selectedKind } else null
      XopcNetBridge.recordTraffic(route.kind, p2pPath, (body.length + result.length).toLong())
      return route to RoutedGatewayResponse(origin, result)
    }

    fun persistWinningRoute(winningRoute: GatewayRoute) {
      if (winningRoute.id != current.activeRouteId) synchronized(this) {
        val active = profile
        if (active === current) {
          val updated = current.copy(activeRouteId = winningRoute.id)
          val catalog = readCatalog()
          writeCatalog(catalog.copy(profiles = catalog.profiles.map {
            if (it.gatewayId == updated.gatewayId) updated else it
          }))
          store.write("profile", profileJson(updated).toString())
          profile = updated
        }
      }
    }

    if (method == "GET" && shouldRaceP2pWithFallback(routes)) {
      val (winningRoute, response) = raceRoutesStaggered(
        routes = routes,
        staggerMs = effectiveHappyEyeballsStaggerMs(),
        isFatal = { error -> error is GatewayHttpException && error.status < 500 && error.status != 408 },
        attempt = { route ->
          try {
            executeOnRoute(route)
          } catch (error: Exception) {
            if (error !is GatewayHttpException && networkEnvironment != NetworkEnvironment.OFFLINE) {
              XopcNetBridge.recordRouteOutcome(route.id, failed = true)
            }
            throw error
          }
        },
      )
      persistWinningRoute(winningRoute)
      return response
    }

    var last: Exception = IllegalStateException("NO_VERIFIED_ROUTE")
    for (route in routes) {
      try {
        val (winningRoute, response) = executeOnRoute(route)
        persistWinningRoute(winningRoute)
        return response
      } catch (error: Exception) {
        last = error
        if (error !is GatewayHttpException && networkEnvironment != NetworkEnvironment.OFFLINE) {
          XopcNetBridge.recordRouteOutcome(route.id, failed = true)
        }
        // Only JSON upload chunks have idempotent offset acknowledgements across routes.
        val retryChunk = method == "POST" && path.matches(Regex("/api/files/spaces/[^/]+/upload")) &&
          (error is java.io.IOException || error is GatewayHttpException && error.status >= 500)
        if (!retryChunk && (method != "GET" || (error is GatewayHttpException && error.status < 500))) throw error
      }
    }
    throw last
  }

  fun requestBytes(path: String): ByteArray = readMedia { origin, bearer, headers ->
    http.requestBytesWithHeaders(origin, path, bearer, headers)
  }

  internal fun mediaPlaybackUrl(path: String, expectedGatewayId: String? = null): String {
    val gatewayId = expectedGatewayId ?: scopedGatewayId.get() ?: synchronized(this) { checkNotNull(profile).gatewayId }
    val body = JSONObject().put("path", path).toString()
    val response = JSONObject(request("/api/media/playback-ticket", "POST", body, expectedGatewayId = gatewayId))
    val playbackPath = response.getString("path")
    val separator = if ('?' in path) '&' else '?'
    val prefix = "$path${separator}playbackTicket="
    require(playbackPath.startsWith(prefix) &&
      playbackPath.removePrefix(prefix).matches(Regex("[A-Za-z0-9_-]{43}"))) { "INVALID_PLAYBACK_URL" }
    val (current, route) = synchronized(this) {
      val active = checkNotNull(profile)
      check(active.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
      active to active.routes.first { it.id == active.activeRouteId }
    }
    val origin = verifyRoute(current, route)
    return origin.trimEnd('/') + playbackPath
  }

  fun downloadGeneratedMedia(path: String, destination: java.io.File, expectedGatewayId: String? = null) {
    readMedia(expectedGatewayId) { origin, bearer, headers ->
      http.downloadMediaWithHeaders(origin, path, bearer, destination, headers)
    }
  }

  internal fun downloadNoteRecording(path: String, destination: java.io.File) =
    readMedia { origin, bearer, headers ->
      http.downloadMediaWithHeaders(origin, path, bearer, destination, headers)
    }

  private fun <T> readMedia(
    expectedGatewayId: String? = null,
    request: (String, String, Map<String, String>) -> T,
  ): T {
    val requiredGatewayId = expectedGatewayId ?: scopedGatewayId.get()
    val (current, routes) = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(requiredGatewayId == null || active.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
      val p2pRoute = active.routes.firstOrNull { it.kind == "p2p" }
      val p2pOpen = p2pRoute != null && XopcNetBridge.isRouteCircuitOpen(p2pRoute.id)
      val candidateOrder = when {
        p2pOpen -> active.routes.filterNot { it.kind == "p2p" } + listOfNotNull(p2pRoute)
        !active.pinnedRoute && p2pRoute != null -> orderedCandidateRoutes(active)
        else -> active.routes.sortedBy { if (it.id == active.activeRouteId) 0 else 1 }
      }
      active to candidateOrder
    }
    val reqHeaders = headersFor(current, emptyMap())
    var access = token()
    var last: Exception = IllegalStateException("NO_VERIFIED_ROUTE")
    val retrySingleRouteTransient = routes.size == 1
    for (route in routes) {
      try {
        var origin = verifyRoute(current, route, access)
        val result = executeWithResilience(current, retryTransient = retrySingleRouteTransient) {
          try {
            withLoopbackHealing(current, origin) { request(origin, access, reqHeaders) }
          } catch (error: GatewayHttpException) {
            if (!isGatewayAuth401(error)) throw error
            access = synchronized(tokenLock) {
              check(requiredGatewayId == null || profile?.gatewayId == requiredGatewayId) { "GATEWAY_CHANGED" }
              invalidateAccessTokenLocked(current, access)
              token()
            }
            origin = verifyRoute(current, route, access)
            withLoopbackHealing(current, origin) { request(origin, access, reqHeaders) }
          }
        }
        val bytes = when (result) {
          is ByteArray -> result.size.toLong()
          else -> 0L
        }
        val p2pPath = if (route.kind == "p2p") current.p2pLink?.let { linkTransport.peerPath(it)?.selectedKind } else null
        XopcNetBridge.recordTraffic(route.kind, p2pPath, bytes)
        return result
      } catch (error: Exception) {
        last = error
        if (error !is GatewayHttpException && networkEnvironment != NetworkEnvironment.OFFLINE) {
          XopcNetBridge.recordRouteOutcome(route.id, failed = true)
        }
        if (error is GatewayHttpException && error.status < 500) throw error
      }
    }
    throw last
  }

  /** Generate a bounded speech segment without holding the session lock during playback generation. */
  fun requestSpeech(
    text: String,
    language: String,
    audioOnlyContext: Boolean = false,
    chunkIndex: Int = 0,
  ): ByteArray {
    require(text.isNotBlank() && text.length <= 240) { "INVALID_SPEECH_TEXT" }
    require(language == "zh-CN" || language == "en-US") { "INVALID_SPEECH_LANGUAGE" }
    val (current, selected) = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      val route = active.routes.firstOrNull { it.id == active.activeRouteId }
        ?: throw IllegalStateException("NO_VERIFIED_ROUTE")
      active to route
    }
    val reqHeaders = headersFor(current, emptyMap())
    var bearer = token()
    var origin = verifyRoute(current, selected, bearer)
    val payload = JSONObject().put("text", text).put("language", language)
    if (audioOnlyContext) {
      payload.put("audioOnlyContext", true).put("chunkIndex", chunkIndex)
    }
    val body = payload.toString()
    return executeWithResilience(current, retryTransient = false) {
      try {
        withLoopbackHealing(current, origin) {
          http.postBytesWithHeaders(origin, "/api/voice/speech", body, bearer, reqHeaders)
        }
      } catch (error: GatewayHttpException) {
        if (!isGatewayAuth401(error)) throw error
        val (refreshedProfile, refreshedRoute) = synchronized(this) {
          val active = profile ?: throw IllegalStateException("NOT_PAIRED")
          check(active.gatewayId == current.gatewayId) { "GATEWAY_CHANGED" }
          val route = active.routes.firstOrNull { it.id == active.activeRouteId }
            ?: throw IllegalStateException("NO_VERIFIED_ROUTE")
          active to route
        }
        bearer = synchronized(tokenLock) {
          invalidateAccessTokenLocked(refreshedProfile, bearer)
          token()
        }
        origin = verifyRoute(refreshedProfile, refreshedRoute, bearer)
        withLoopbackHealing(refreshedProfile, origin) {
          http.postBytesWithHeaders(origin, "/api/voice/speech", body, bearer, reqHeaders)
        }
      }
    }
  }

  fun token(): String = synchronized(tokenLock) {
    val current = profile ?: throw IllegalStateException("NOT_PAIRED")
    val now = System.currentTimeMillis() + clockOffsetMs
    accessToken?.let { if (accessExpiresAt > now + 30_000) return@synchronized it }
    if (current.isCloud) {
      val savedAccess = store.read("access.${current.gatewayId}")
      val savedExp = store.read("access-exp.${current.gatewayId}")?.toLongOrNull() ?: 0L
      if (!savedAccess.isNullOrBlank() && savedExp > System.currentTimeMillis() + 30_000) {
        accessToken = savedAccess
        accessExpiresAt = savedExp
        return@synchronized savedAccess
      }
      return@synchronized synchronized(refreshLockFor(current.gatewayId)) {
        refreshCloudAccessToken(current)
      }
    }
    // Refresh tokens rotate one-shot: isolated probe/activation sessions of the same Gateway must never
    // present the same token concurrently, or the Gateway revokes the device.
    synchronized(refreshLockFor(current.gatewayId)) { refreshAccessToken(current) }
  }

  private fun refreshCloudAccessToken(current: GatewayProfile): String {
    val savedAccess = store.read("access.${current.gatewayId}")
    val savedExp = store.read("access-exp.${current.gatewayId}")?.toLongOrNull() ?: 0L
    if (!savedAccess.isNullOrBlank() && savedExp > System.currentTimeMillis() + 30_000) {
      accessToken = savedAccess
      accessExpiresAt = savedExp
      return savedAccess
    }
    val refreshKey = "refresh.${current.gatewayId}"
    val savedRefresh = store.read(refreshKey) ?: throw IllegalStateException("NOT_PAIRED")
    val origin = cloudOriginFor(current)
    return try {
      val tokens = cloudAuth.refresh(origin, savedRefresh)
      store.write("access.${current.gatewayId}", tokens.accessToken)
      store.write("access-exp.${current.gatewayId}", tokens.accessTokenExpiresAt.toString())
      store.write(refreshKey, tokens.refreshToken)
      accessToken = tokens.accessToken
      accessExpiresAt = tokens.accessTokenExpiresAt
      tokens.accessToken
    } catch (error: CloudAuthException) {
      if (error.status in setOf(401, 403)) throw IllegalStateException("DEVICE_AUTH_DENIED", error)
      throw error
    }
  }

  private fun refreshAccessToken(current: GatewayProfile): String {
    val refreshKey = "refresh.${current.gatewayId}"
    val saved = store.read(refreshKey) ?: throw IllegalStateException("NOT_PAIRED")
    val attemptKey = "refresh-attempt.${current.gatewayId}"
    val attempt = store.read(attemptKey)?.let(::JSONObject) ?: JSONObject()
      .put("refreshToken", saved).put("nextRefreshToken", identity.refreshToken())
      .put("requestId", UUID.randomUUID().toString())
      .also { store.write(attemptKey, it.toString()) }
    require(attempt.getString("refreshToken") == saved) { "REFRESH_ATTEMPT_MISMATCH" }
    val next = attempt.getString("nextRefreshToken")
    val requestId = attempt.getString("requestId")
    val credentialId = saved.removePrefix("xopc_rt_").substringBefore('_')
    UUID.fromString(credentialId)
    val sortedRoutes = orderedCandidateRoutes(current)
    var last: Exception = IllegalStateException("NO_VERIFIED_ROUTE")
    val raceP2p = shouldRaceP2pWithFallback(sortedRoutes)
    val preVerified = if (raceP2p) {
      try {
        raceRoutesStaggered(
          routes = sortedRoutes,
          staggerMs = effectiveHappyEyeballsStaggerMs(),
          attempt = { route -> route to verifyRoute(current, route) },
        )
      } catch (error: Exception) {
        last = error
        null
      }
    } else {
      null
    }
    val refreshRoutes = when {
      preVerified != null -> listOf(preVerified.first) + sortedRoutes.filterNot { it.id == preVerified.first.id }
      raceP2p -> emptyList()
      else -> sortedRoutes
    }
    for (route in refreshRoutes) {
      try {
        val origin = if (preVerified != null && preVerified.first.id == route.id) {
          preVerified.second
        } else {
          verifyRoute(current, route)
        }
        val timestamp = System.currentTimeMillis() + clockOffsetMs
        val nonce = identity.nonce()
        val body = JSONObject().put("refreshToken", saved).put("nextRefreshToken", next)
          .put("requestId", requestId).put("timestamp", timestamp).put("nonce", nonce)
          .put("requestProofVersion", 1)
          .put("signature", identity.sign(DeviceProof.refresh(credentialId, timestamp, nonce, requestId, next) + "\nrequest-proof:1"))
        val raw = withLoopbackHealing(current, origin) {
          http.request(origin, "/api/device-auth/refresh", "POST", body.toString())
        }
        val proof = verifiedJson(PairingProtocol.decodeBase64Url(current.gatewayPublicKey), raw)
        val expiresAt = proof.getLong("expiresAt")
        val tokens = proof.getJSONObject("tokens")
        val checkedAt = System.currentTimeMillis() + clockOffsetMs
        require(proof.getString("purpose") == "device-refresh-v3" && proof.getString("gatewayId") == current.gatewayId &&
          proof.getString("nonce") == nonce && proof.getString("requestId") == requestId &&
          expiresAt > checkedAt && expiresAt <= checkedAt + 60_000 &&
          tokens.getString("refreshToken") == next && tokens.getLong("refreshTokenExpiresAt") > checkedAt &&
          tokens.getLong("accessTokenExpiresAt") > checkedAt) { "GATEWAY_IDENTITY_MISMATCH" }
        val access = tokens.getString("accessToken")
        require(access.isNotBlank()) { "GATEWAY_IDENTITY_MISMATCH" }
        store.write(refreshKey, next)
        store.remove(attemptKey)
        require(proof.getInt("requestProofVersion") == 1) { "GATEWAY_IDENTITY_MISMATCH" }
        DeviceRequestProof.register(access, current.gatewayId,
          current.routes.filterNot { it.kind == "p2p" } + route.copy(url = origin), identity, clockOffsetMs)
        accessToken = access
        accessExpiresAt = tokens.getLong("accessTokenExpiresAt")
        return access
      } catch (error: Exception) {
        if (error is GatewayHttpException && error.status in setOf(401, 403)) throw IllegalStateException("DEVICE_AUTH_DENIED", error)
        last = error
      }
    }
    throw IllegalStateException("NO_VERIFIED_ROUTE", last)
  }

  @Synchronized
  fun restore(onConfirmationCode: (String) -> Unit = {}): GatewayProfile? {
    val catalog = readCatalog()
    val restored = catalog.profiles.firstOrNull { it.gatewayId == catalog.activeGatewayId }
    if (restored != null) {
      if (!restored.isCloud) {
        val pin = store.read("identity.${restored.gatewayId}")
        require(pin == restored.gatewayPublicKey) { "GATEWAY_IDENTITY_MISMATCH" }
      }
      profile = restored
    }
    val pending = store.read("pairing")
    return if (pending != null) pair(JSONObject(pending).getString("link"), onConfirmationCode) else profile
  }

  fun currentProfile(): GatewayProfile? = profile

  internal fun <T> withActiveGateway(gatewayId: String, request: () -> T): T {
    synchronized(this) { check(profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" } }
    val previous = scopedGatewayId.get()
    scopedGatewayId.set(gatewayId)
    return try {
      request()
    } finally {
      if (previous == null) scopedGatewayId.remove() else scopedGatewayId.set(previous)
    }
  }

  @Synchronized
  fun savedProfiles(): List<GatewayProfile> = readCatalog().profiles

  /** Checks the candidate without publishing it as the active Gateway. */
  fun probeProfile(gatewayId: String): GatewayProbe {
    // Concurrent probes of one Gateway (page re-open, retry taps) share a single in-flight probe.
    val task = FutureTask<GatewayProbe> { probeProfileOnce(gatewayId) }
    val existing = probeTasks.putIfAbsent(gatewayId, task)
    if (existing != null) return awaitProbe(existing)
    try {
      task.run()
      return awaitProbe(task)
    } finally {
      probeTasks.remove(gatewayId, task)
    }
  }

  private fun awaitProbe(task: FutureTask<GatewayProbe>): GatewayProbe = try {
    task.get()
  } catch (error: ExecutionException) {
    throw (error.cause as? Exception ?: error)
  }

  private fun probeProfileOnce(gatewayId: String): GatewayProbe {
    val target = synchronized(this) {
      readCatalog().profiles.firstOrNull { it.gatewayId == gatewayId }
        ?: throw IllegalStateException("NOT_PAIRED")
    }
    if (!target.isCloud) {
      require(store.read("identity.$gatewayId") == target.gatewayPublicKey) { "GATEWAY_IDENTITY_MISMATCH" }
    }
    val candidate = GatewaySession(
      context, http, identity, store, linkTransport,
      happyEyeballsStaggerMs = happyEyeballsStaggerMs,
      registerAsPrimary = false,
      cloudAuth = cloudAuth,
      cloudWakeDelaysMs = cloudWakeDelaysMs,
      transientRetryDelaysMs = transientRetryDelaysMs,
    ).also { it.profile = target }
    return candidate.statusProbe()
  }

  fun activate(gatewayId: String): GatewayProfile {
    val target = synchronized(this) {
      val catalog = readCatalog()
      val found = catalog.profiles.firstOrNull { it.gatewayId == gatewayId }
        ?: throw IllegalStateException("NOT_PAIRED")
      if (profile?.gatewayId == gatewayId) return@activate profile!!
      found
    }
    if (!target.isCloud) {
      require(store.read("identity.$gatewayId") == target.gatewayPublicKey) { "GATEWAY_IDENTITY_MISMATCH" }
    }
    val candidate = GatewaySession(
      context, http, identity, store, linkTransport,
      happyEyeballsStaggerMs = happyEyeballsStaggerMs,
      registerAsPrimary = false,
      cloudAuth = cloudAuth,
      cloudWakeDelaysMs = cloudWakeDelaysMs,
      transientRetryDelaysMs = transientRetryDelaysMs,
    ).also { it.profile = target }
    candidate.statusProbe()
    if (target.isCloud) {
      candidate.accessToken?.let { cloudAuth.prewarm(cloudOriginFor(target), it) }
    }
    val verified = candidate.profile ?: throw IllegalStateException("NOT_PAIRED")
    return synchronized(this) {
      val catalog = readCatalog()
      require(catalog.profiles.any { it.gatewayId == gatewayId }) { "NOT_PAIRED" }
      writeCatalog(catalog.copy(profiles = catalog.profiles.map {
        if (it.gatewayId == gatewayId) verified else it }, activeGatewayId = gatewayId))
      store.write("profile", profileJson(verified).toString())
      profile = verified
      synchronized(tokenLock) {
        accessToken = candidate.accessToken
        accessExpiresAt = candidate.accessExpiresAt
      }
      if (!verified.isCloud) {
        CloudRuntimeStatus.clearTransientSessionState()
      }
      verified
    }
  }

  @Synchronized
  fun renameProfile(gatewayId: String, name: String): GatewayProfile {
    val normalized = name.trim().take(80)
    require(normalized.isNotEmpty()) { "INVALID_GATEWAY_NAME" }
    val catalog = readCatalog()
    require(catalog.profiles.any { it.gatewayId == gatewayId }) { "NOT_PAIRED" }
    val updated = catalog.profiles.map { if (it.gatewayId == gatewayId) it.copy(name = normalized) else it }
    writeCatalog(catalog.copy(profiles = updated))
    if (profile?.gatewayId == gatewayId) {
      profile = updated.first { it.gatewayId == gatewayId }
      store.write("profile", profileJson(profile!!).toString())
    }
    return updated.first { it.gatewayId == gatewayId }
  }

  fun removeProfile(gatewayId: String, skipCloudLogout: Boolean = false): GatewayProfile? {
    var cloudLogoutOrigin: String? = null
    var cloudLogoutAccess: String? = null
    var cloudLogoutRefresh: String? = null
    val nextProfile = synchronized(this) {
      val catalog = readCatalog()
      val removed = catalog.profiles.firstOrNull { it.gatewayId == gatewayId }
        ?: throw IllegalStateException("NOT_PAIRED")
      if (removed.isCloud && !skipCloudLogout) {
        cloudLogoutOrigin = cloudOriginFor(removed)
        cloudLogoutAccess = store.read("access.$gatewayId")
        cloudLogoutRefresh = store.read("refresh.$gatewayId")
      }
      val remaining = catalog.profiles.filterNot { it.gatewayId == gatewayId }
      val nextId = if (catalog.activeGatewayId == gatewayId) remaining.firstOrNull()?.gatewayId.orEmpty()
        else catalog.activeGatewayId
      writeCatalog(GatewayCatalog(remaining, nextId))
      if (profile?.gatewayId == gatewayId) {
        profile = remaining.firstOrNull { it.gatewayId == nextId }
        synchronized(tokenLock) {
          accessToken = null
          accessExpiresAt = 0
        }
        if (profile == null) store.remove("profile") else store.write("profile", profileJson(profile!!).toString())
      }
      if (removed.isCloud) CloudRuntimeStatus.reset()
      store.remove("access.$gatewayId")
      store.remove("access-exp.$gatewayId")
      store.remove("refresh.$gatewayId")
      store.remove("refresh-attempt.$gatewayId")
      store.remove("main-chat.$gatewayId")
      profile
    }
    cloudLogoutOrigin?.let { cloudAuth.logout(it, cloudLogoutAccess, cloudLogoutRefresh) }
    if (nextProfile == null) disconnect()
    return nextProfile
  }

  fun selectRoute(gatewayId: String, routeId: String): GatewayProbe {
    val route = synchronized(this) {
      val current = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(current.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
      current.routes.firstOrNull { it.id == routeId }
        ?: throw IllegalArgumentException("NO_VERIFIED_ROUTE")
    }
    val probe = statusProbe(listOf(route))
    synchronized(this) {
      val current = profile ?: throw IllegalStateException("NOT_PAIRED")
      check(current.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
      val selected = current.copy(activeRouteId = route.id, pinnedRoute = route.kind != "p2p")
      val catalog = readCatalog()
      writeCatalog(catalog.copy(profiles = catalog.profiles.map {
        if (it.gatewayId == gatewayId) selected else it }))
      store.write("profile", profileJson(selected).toString())
      profile = selected
    }
    return probe
  }

  private fun statusProbe(allowedRoutes: List<GatewayRoute>? = null): GatewayProbe {
    val current = profile ?: throw IllegalStateException("NOT_PAIRED")
    if (current.isCloud) {
      val started = System.currentTimeMillis()
      val origin = cloudOriginFor(current)
      val bearer = token()
      val boot = try {
        cloudAuth.bootstrap(origin, bearer)
      } catch (error: CloudAuthException) {
        if (error.status != 401) throw error
        val refreshed = synchronized(tokenLock) {
          invalidateAccessTokenLocked(current, bearer)
          token()
        }
        try {
          cloudAuth.bootstrap(origin, refreshed)
        } catch (retryError: CloudAuthException) {
          if (retryError.status in setOf(401, 403)) throw IllegalStateException("DEVICE_AUTH_DENIED", retryError)
          throw retryError
        }
      }
      CloudRuntimeStatus.updateBootstrap(boot)
      return GatewayProbe(
        gatewayId = current.gatewayId,
        status = "ok",
        latencyMs = (System.currentTimeMillis() - started).coerceAtLeast(0L),
        routeUrl = origin,
        checkedAt = System.currentTimeMillis(),
        version = "cloud",
      )
    }
    val (winningRoute, result) = probeStatusRoute(current, allowedRoutes)
    if (allowedRoutes == null) synchronized(this) {
      check(profile === current) { "GATEWAY_CHANGED" }
      if (winningRoute.id != current.activeRouteId) profile = current.copy(activeRouteId = winningRoute.id)
    }
    return result
  }

  private fun probeStatusRoute(
    current: GatewayProfile,
    allowedRoutes: List<GatewayRoute>? = null,
    recovering: Boolean = false,
  ): Pair<GatewayRoute, GatewayProbe> {
    val started = System.currentTimeMillis()
    val token = token()
    val routes = allowedRoutes ?: orderedCandidateRoutes(current)
    val probeRoute: (GatewayRoute) -> Pair<GatewayRoute, GatewayProbe> = { route ->
      val origin = verifyRoute(current, route, token)
      val raw = withLoopbackHealing(current, origin) {
        http.request(origin, "/api/status", "GET", "", token)
      }
      val payload = JSONObject(raw)
      val status = payload.getString("status")
      require(status.isNotBlank()) { "INVALID_GATEWAY_STATUS" }
      val version = (payload.opt("version") as? String)?.trim()?.takeIf { it.isNotEmpty() }
      val p2pPath = if (route.kind == "p2p") current.p2pLink?.let { linkTransport.peerPath(it) } else null
      route to GatewayProbe(
        current.gatewayId,
        status,
        System.currentTimeMillis() - started,
        route.url,
        System.currentTimeMillis(),
        version,
        p2pPath,
      )
    }
    return if (allowedRoutes == null && shouldRaceP2pWithFallback(routes)) {
      raceRoutesStaggered(
        routes = routes,
        staggerMs = routeProbeDelayMs(effectiveHappyEyeballsStaggerMs(), recovering),
        attempt = probeRoute,
      )
    } else {
      var last: Exception = IllegalStateException("NO_VERIFIED_ROUTE")
      var matched: Pair<GatewayRoute, GatewayProbe>? = null
      for (route in routes) {
        try {
          matched = probeRoute(route)
          break
        } catch (error: Exception) {
          last = error
        }
      }
      matched ?: throw last
    }
  }

  fun activeVerifiedOrigin(): String {
    val (current, route) = synchronized(this) {
      val active = profile ?: throw IllegalStateException("NOT_PAIRED")
      val selected = active.routes.firstOrNull { it.id == active.activeRouteId }
        ?: throw IllegalStateException("NO_VERIFIED_ROUTE")
      active to selected
    }
    return verifyRoute(current, route, token())
  }

  fun mainConversationId(): String? {
    val gatewayId = profile?.gatewayId ?: return null
    return store.read("main-chat.$gatewayId")?.takeIf { it.matches(Regex("[0-9a-fA-F-]{36}")) }
  }

  fun saveMainConversationId(conversationId: String) {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val gatewayId = profile?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    store.write("main-chat.$gatewayId", conversationId)
  }

  fun clearMainConversationId(conversationId: String) {
    val gatewayId = profile?.gatewayId ?: return
    val key = "main-chat.$gatewayId"
    if (store.read(key) == conversationId) store.remove(key)
  }

  @Synchronized
  fun pair(link: String, onConfirmationCode: (String) -> Unit = {}): GatewayProfile {
    val saved = store.read("pairing")?.let(::JSONObject)
    val invitation = PairingProtocol.readInvitation(link, if (saved == null) System.currentTimeMillis() else 0)
    val gatewayId = invitation.gatewayId.toString()
    val pin = store.read("identity.$gatewayId")
    require(pin == null || pin == encode(invitation.gatewayPublicKey)) { "GATEWAY_IDENTITY_MISMATCH" }
    val current = readCatalog().profiles.firstOrNull { it.gatewayId == gatewayId }
    require(current == null || current.gatewayPublicKey == encode(invitation.gatewayPublicKey)) {
      "GATEWAY_IDENTITY_MISMATCH"
    }
    val journal = if (saved != null) {
      require(saved.getString("link") == link.trim()) { "PAIRING_ALREADY_PENDING" }
      saved
    } else {
      val endpoint = invitation.p2pLink?.let { peer ->
        runCatching { linkTransport.endpointId(peer) }.getOrNull()
      }
      val origin = probe(invitation, endpoint != null)
      JSONObject()
        .put("link", link.trim()).put("origin", origin).put("p2pEndpointId", endpoint)
        .put("requestId", UUID.randomUUID().toString())
        .put("idempotencyKey", UUID.randomUUID().toString())
        .put("initialRefreshToken", identity.refreshToken())
        .also { store.write("pairing", it.toString()) }
    }
    var response = pairingRequest(invitation, journal, "request")
    var request = response.getJSONObject("request")
    while (request.getString("status") == "pending") {
      onConfirmationCode(request.getString("confirmationCode"))
      if (System.currentTimeMillis() >= request.getLong("expiresAt")) {
        store.remove("pairing")
        throw IllegalStateException("PAIRING_EXPIRED")
      }
      Thread.sleep(1_500)
      response = pairingRequest(invitation, journal, "status")
      request = response.getJSONObject("request")
    }
    if (request.getString("status") !in setOf("approved", "completed")) {
      store.remove("pairing")
      throw IllegalStateException("PAIRING_${request.getString("status").uppercase()}")
    }
    response = pairingRequest(invitation, journal, "complete")
    request = response.getJSONObject("request")
    require(request.getString("status") == "completed") { "INVALID_PAIRING_RESPONSE" }
    val peer = invitation.p2pLink?.takeIf { journal.has("p2pEndpointId") }
    val routes = parseRoutes(response.getJSONArray("routes")) +
      listOfNotNull(peer?.let { GatewayRoute("p2p", "p2p", it.routeOrigin) })
    val origin = journal.getString("origin")
    require(routes.any { it.url == origin } && routes.map { it.id }.distinct().size == routes.size) { "INVALID_ROUTES" }
    val result = GatewayProfile(
      gatewayId, response.getJSONObject("gateway").getString("name"), encode(invitation.gatewayPublicKey),
      request.getString("deviceId"), routes, routes.first { it.url == origin }.id, peer,
    )
    store.write("identity.$gatewayId", result.gatewayPublicKey)
    store.write("refresh.$gatewayId", journal.getString("initialRefreshToken"))
    val catalog = readCatalog()
    writeCatalog(GatewayCatalog(listOf(result) + catalog.profiles.filterNot { it.gatewayId == gatewayId }, gatewayId))
    store.write("profile", profileJson(result).toString())
    store.remove("pairing")
    profile = result
    synchronized(tokenLock) {
      accessToken = null
      accessExpiresAt = 0
    }
    CloudRuntimeStatus.clearTransientSessionState()
    return result
  }

  @Synchronized
  fun cancelPairing() {
    val journal = store.read("pairing")?.let(::JSONObject) ?: return
    val invitation = PairingProtocol.readInvitation(journal.getString("link"), 0)
    pairingRequest(invitation, journal, "cancel")
    store.remove("pairing")
  }

  private fun probe(invitation: PairingInvitation, useP2p: Boolean): String {
    val peer = invitation.p2pLink?.takeIf { useP2p }
    val candidateRoutes = listOfNotNull(peer?.let { GatewayRoute("p2p", "p2p", it.routeOrigin) }) +
      invitation.origins.mapIndexed { idx, url -> GatewayRoute("https-$idx", "https", url) }
    val isFatal: (Exception) -> Boolean = { error ->
      error.message == "GATEWAY_IDENTITY_MISMATCH" ||
        (error is GatewayHttpException && error.status < 500 && error.status !in setOf(404, 408, 425, 429))
    }
    return try {
      raceRoutesStaggered(
        routes = candidateRoutes,
        staggerMs = effectiveHappyEyeballsStaggerMs(),
        isFatal = isFatal,
      ) { candidate ->
        val origin = resolveOrigin(candidate.url, peer)
        val raw = withLoopbackHealing(peer, origin) {
          http.request(origin, "/api/device-pairing/probe", "POST", JSONObject().put("pairingId", invitation.pairingId.toString()).toString())
        }
        val proof = verifiedJson(invitation.gatewayPublicKey, raw)
        require(proof.getString("gatewayId") == invitation.gatewayId.toString() &&
          proof.getString("pairingId") == invitation.pairingId.toString() &&
          kotlin.math.abs(System.currentTimeMillis() - proof.getLong("issuedAt")) <= 300_000) { "GATEWAY_IDENTITY_MISMATCH" }
        candidate.url
      }
    } catch (error: Exception) {
      if (isFatal(error)) throw error
      throw IllegalStateException("NO_VERIFIED_ROUTE", error)
    }
  }

  private fun pairingRequest(invitation: PairingInvitation, journal: JSONObject, action: String): JSONObject {
    val requestId = journal.getString("requestId")
    val body = PairingProofBody(
      gatewayId = invitation.gatewayId.toString(), requestId = requestId, pairingToken = invitation.pairingToken,
      timestamp = System.currentTimeMillis(), nonce = identity.nonce(),
      device = if (action == "request") identity.publicKey() else null,
      p2pEndpointId = journal.optString("p2pEndpointId").takeIf { it.isNotEmpty() },
      idempotencyKey = if (action == "complete") journal.getString("idempotencyKey") else null,
      initialRefreshToken = if (action == "complete") journal.getString("initialRefreshToken") else null,
    )
    val json = JSONObject()
      .put("gatewayId", body.gatewayId).put("requestId", body.requestId).put("pairingToken", body.pairingToken)
      .put("timestamp", body.timestamp).put("nonce", body.nonce)
    body.device?.let { key -> json.put("device", JSONObject().put("displayName", body.displayName).put("platform", "android")
      .put("p2pEndpointId", body.p2pEndpointId)
      .put("publicKeyJwk", JSONObject().put("kty", key.kty).put("crv", key.crv).put("x", key.x).put("y", key.y))) }
    body.idempotencyKey?.let { json.put("idempotencyKey", it) }
    body.initialRefreshToken?.let { json.put("initialRefreshToken", it) }
    json.put("signature", identity.sign(DeviceProof.pairing(action, body)))
    val path = if (action == "request") "/api/device-pairing/requests" else "/api/device-pairing/requests/$requestId/$action"
    val origin = resolveOrigin(journal.getString("origin"), invitation.p2pLink)
    val rawResult = withLoopbackHealing(invitation.p2pLink, origin) {
      http.request(origin, path, "POST", json.toString())
    }
    val result = verifiedJson(invitation.gatewayPublicKey, rawResult)
    require(result.getJSONObject("gateway").getString("id") == body.gatewayId && result.getString("nonce") == body.nonce &&
      result.getJSONObject("request").getString("requestId") == requestId) { "GATEWAY_IDENTITY_MISMATCH" }
    return result
  }

  private fun verifiedJson(publicKey: ByteArray, raw: String): JSONObject {
    val envelope = JSONObject(raw)
    return JSONObject(PairingProtocol.verifyEnvelope(publicKey,
      SignedEnvelope(envelope.getString("signedPayload"), envelope.getString("signature"))).toString(Charsets.UTF_8))
  }

  private fun resolveOrigin(route: String, peer: P2pLinkInvitation?): String =
    if (peer?.routeOrigin == route) linkTransport.origin(peer) else PairingProtocol.secureOrigin(route)

  private fun verifyRoute(current: GatewayProfile, route: GatewayRoute, bearer: String? = null): String {
    if (current.isCloud) return PairingProtocol.secureOrigin(route.url)
    val origin = resolveOrigin(route.url, current.p2pLink)
    val cacheKey = "${current.gatewayId}:${current.gatewayPublicKey}:$origin"
    val valid = (verifiedRoutes[cacheKey] ?: 0L) > System.currentTimeMillis()
    if (!valid) verifyIdentity(current, origin, cacheKey)
    if (bearer != null && route.kind == "p2p") {
      DeviceRequestProof.register(bearer, current.gatewayId, listOf(route.copy(url = origin)), identity, clockOffsetMs)
    }
    return origin
  }

  private fun verifyIdentity(current: GatewayProfile, origin: String, cacheKey: String) {
    val nonce = identity.nonce()
    val body = JSONObject().put("nonce", nonce).toString()
    val raw = withLoopbackHealing(current, origin) {
      http.request(origin, "/api/gateway-identity/challenge", "POST", body)
    }
    val proof = verifiedJson(PairingProtocol.decodeBase64Url(current.gatewayPublicKey), raw)
    val now = System.currentTimeMillis()
    val serverTime = proof.optLong("serverTime", now)
    val expiry = proof.getLong("expiresAt")
    require(proof.getString("purpose") == "gateway-route-v1" && proof.getString("gatewayId") == current.gatewayId &&
      proof.getString("nonce") == nonce && expiry > serverTime && expiry <= serverTime + 60_000) { "GATEWAY_IDENTITY_MISMATCH" }
    clockOffsetMs = serverTime - now
    verifiedRoutes[cacheKey] = now + 30_000
  }

  private fun isConnectException(error: Throwable): Boolean {
    var cursor: Throwable? = error
    while (cursor != null) {
      if (cursor is ConnectException) return true
      cursor = cursor.cause
    }
    return false
  }

  private inline fun <T> withLoopbackHealing(
    current: GatewayProfile?,
    origin: String,
    block: () -> T,
  ): T = withLoopbackHealing(
    peer = current?.p2pLink,
    origin = origin,
    gatewayId = current?.gatewayId,
    publicKey = current?.gatewayPublicKey,
    block = block,
  )

  private inline fun <T> withLoopbackHealing(
    peer: P2pLinkInvitation?,
    origin: String,
    gatewayId: String? = null,
    publicKey: String? = null,
    block: () -> T,
  ): T = try {
    block()
  } catch (error: Exception) {
    if (peer != null && isConnectException(error) && XopcLinkLoopback.guard(origin) != null) {
      if (gatewayId != null && publicKey != null) {
        verifiedRoutes.remove("$gatewayId:$publicKey:$origin")
      }
      linkTransport.invalidatePeerProxy(peer, origin)
    }
    throw error
  }

  private fun parseRoutes(value: JSONArray, peer: P2pLinkInvitation? = null): List<GatewayRoute> {
    require(value.length() <= 8 + if (peer == null) 0 else 1) { "INVALID_ROUTES" }
    val routes = (0 until value.length()).map { index ->
      val route = value.getJSONObject(index)
      val id = route.getString("id")
      require(id.isNotBlank() && id.length <= 80) { "INVALID_ROUTES" }
      val kind = route.getString("kind")
      val url = route.getString("url")
      if (kind == "p2p") {
        require(id == "p2p" && peer?.routeOrigin == url) { "INVALID_ROUTES" }
        GatewayRoute(id, kind, url)
      } else {
        require(kind in setOf("xopc-secure-link", "tailscale", "custom-https", "cloud")) { "INVALID_ROUTES" }
        GatewayRoute(id, kind, PairingProtocol.secureOrigin(url))
      }
    }
    require(routes.map { it.id }.toSet().size == routes.size) { "INVALID_ROUTES" }
    return routes
  }

  private fun profileJson(value: GatewayProfile): JSONObject = JSONObject()
    .put("gatewayId", value.gatewayId).put("name", value.name).put("gatewayPublicKey", value.gatewayPublicKey)
    .put("deviceId", value.deviceId).put("activeRouteId", value.activeRouteId)
    .put("pinnedRoute", value.pinnedRoute)
    .put("kind", value.kind)
    .apply { if (!value.cloudEmail.isNullOrBlank()) put("cloudEmail", value.cloudEmail) }
    .put("p2pLink", value.p2pLink?.let {
      JSONObject()
        .put("endpointId", it.endpointId)
        .put("relayUrl", it.relayUrl)
        .put("discoveryUrl", it.discoveryUrl)
        .apply {
          if (it.directAddrs.isNotEmpty()) {
            put("directAddrs", JSONArray().also { arr -> it.directAddrs.forEach(arr::put) })
          }
        }
    })
    .put("routes", JSONArray().also { array -> value.routes.forEach { route ->
      array.put(JSONObject().put("id", route.id).put("kind", route.kind).put("url", route.url))
    } })

  private fun readCatalog(): GatewayCatalog {
    val raw = store.read("gateway-catalog") ?: return GatewayCatalog(emptyList(), "")
    val json = JSONObject(raw)
    val items = json.getJSONArray("profiles")
    require(items.length() <= 20) { "INVALID_PROFILE" }
    val profiles = (0 until items.length()).map { parseProfile(items.getJSONObject(it)) }
    require(profiles.map { it.gatewayId }.distinct().size == profiles.size) { "INVALID_PROFILE" }
    val activeId = json.getString("activeGatewayId")
    require(activeId.isEmpty() || profiles.any { it.gatewayId == activeId }) { "INVALID_PROFILE" }
    return GatewayCatalog(profiles, activeId)
  }

  private fun writeCatalog(catalog: GatewayCatalog) {
    store.write("gateway-catalog", JSONObject().put("activeGatewayId", catalog.activeGatewayId)
      .put("profiles", JSONArray().also { rows -> catalog.profiles.forEach { rows.put(profileJson(it)) } }).toString())
  }

  private fun parseProfile(value: JSONObject): GatewayProfile {
    val kind = value.optString("kind", GatewayProfile.KIND_SELF_HOSTED)
      .takeIf { it in setOf(GatewayProfile.KIND_SELF_HOSTED, GatewayProfile.KIND_CLOUD) }
      ?: GatewayProfile.KIND_SELF_HOSTED
    val cloudEmail = value.optString("cloudEmail").takeIf(String::isNotBlank)
    val peer = value.optJSONObject("p2pLink")?.let {
      val addrs = buildList {
        val arr = it.optJSONArray("directAddrs")
        if (arr != null) {
          for (i in 0 until arr.length()) {
            val addr = arr.optString(i).trim()
            if (addr.isNotEmpty()) add(addr)
          }
        }
      }
      P2pLinkInvitation(
        it.getString("endpointId"),
        it.getString("relayUrl"),
        it.optString("discoveryUrl").takeIf(String::isNotEmpty),
        addrs,
      )
    }
    val routes = parseRoutes(value.getJSONArray("routes"), peer)
    val gatewayId = value.getString("gatewayId")
    UUID.fromString(gatewayId)
    val key = value.optString("gatewayPublicKey", "")
    if (kind != GatewayProfile.KIND_CLOUD) {
      require(PairingProtocol.decodeBase64Url(key).size == 32) { "INVALID_GATEWAY_KEY" }
    }
    val activeRouteId = value.getString("activeRouteId")
    require(routes.any { it.id == activeRouteId }) { "INVALID_ROUTES" }
    val pinnedRoute = value.optBoolean("pinnedRoute", false)
    return GatewayProfile(
      gatewayId, value.getString("name"), key, value.getString("deviceId"),
      routes, activeRouteId, peer, pinnedRoute, kind, cloudEmail,
    )
  }

  private fun encode(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  companion object {
    internal const val HAPPY_EYEBALLS_STAGGER_MS = 1_800L
    internal const val PROACTIVE_ROUTE_SWITCH_COOLDOWN_MS = 10_000L
    private const val P2P_BOOTSTRAP_UNAVAILABLE_COOLDOWN_MS = 6L * 3_600_000L
    private const val P2P_BOOTSTRAP_TRANSIENT_COOLDOWN_MS = 15L * 60_000L
    private val DIRECT_P2P_PATH_KINDS = setOf(
      XopcLinkPathKind.DIRECT_LAN,
      XopcLinkPathKind.DIRECT_IPV6,
      XopcLinkPathKind.DIRECT_IPV4,
    )
    internal val CLOUD_WAKE_BACKOFF_MS = longArrayOf(
      600L, 1_000L, 1_500L, 2_000L, 2_500L, 3_000L, 3_000L, 3_500L, 4_000L, 4_000L,
    )
    internal val TRANSIENT_RETRY_BACKOFF_MS = longArrayOf(250L, 750L)
    private val TRANSIENT_HTTP_ERROR_CODES = setOf(
      "upstream_unavailable",
      "bad_gateway",
      "service_unavailable",
      "gateway_timeout",
      "temporary_unavailable",
      "request_timeout",
      "upstream_timeout",
      "cell_unavailable",
      "instance_waking",
      "cell_waking",
      "cell_quiescing",
      "service_waking",
    )
    private val NON_GATEWAY_AUTH_401_CODES = setOf(
      "hosted_share_auth_required",
      "SHARE_AUTH_REQUIRED",
      "INVALID_ENDPOINT",
    )

    internal fun isNonGatewayAuth401(error: GatewayHttpException): Boolean =
      error.status == 401 && error.code in NON_GATEWAY_AUTH_401_CODES

    internal fun isGatewayAuth401(error: GatewayHttpException): Boolean =
      error.status == 401 && !isNonGatewayAuth401(error)
    @Volatile private var primarySessionRef: WeakReference<GatewaySession>? = null
    private val refreshLocks = ConcurrentHashMap<String, Any>()
    private val probeTasks = ConcurrentHashMap<String, FutureTask<GatewayProbe>>()

    internal fun refreshLockFor(gatewayId: String): Any = refreshLocks.computeIfAbsent(gatewayId) { Any() }

    internal fun activeP2pPathSnapshot(gatewayId: String): XopcLinkPathSnapshot? {
      val session = primarySessionRef?.get() ?: return null
      if (session.currentProfile()?.gatewayId != gatewayId) return null
      return session.activeP2pPathSnapshot()
    }

    internal fun reprobeActiveP2pNetwork() {
      primarySessionRef?.get()?.reprobeP2pNetwork()
    }
  }
}
