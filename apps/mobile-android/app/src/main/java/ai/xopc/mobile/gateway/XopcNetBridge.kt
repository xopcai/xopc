package ai.xopc.mobile.gateway

import java.util.ArrayDeque
import org.json.JSONObject

enum class NetworkQuality(val wireValue: String) {
  GOOD("good"),
  DEGRADED("degraded"),
  POOR("poor"),
  OFFLINE("offline");

  companion object {
    fun fromWire(value: String?): NetworkQuality = when (value?.trim()?.lowercase()) {
      "good" -> GOOD
      "degraded" -> DEGRADED
      "poor" -> POOR
      "offline" -> OFFLINE
      else -> GOOD
    }
  }
}

enum class RequestPriority(val wireValue: String) {
  P0_CRITICAL("p0_critical"),
  P1_VISIBLE("p1_visible"),
  P2_BACKGROUND("p2_background"),
}

enum class RouteTrafficBucket(val wireValue: String) {
  P2P_DIRECT("p2p_direct"),
  P2P_RELAY("p2p_relay"),
  FRP("frp"),
  TAILSCALE("tailscale"),
  CUSTOM_HTTPS("custom_https"),
  CLOUD("cloud"),
  OTHER("other");

  val isPublicRelay: Boolean get() = this == FRP || this == P2P_RELAY

  companion object {
    fun classify(routeKind: String, p2pPath: XopcLinkPathKind?): RouteTrafficBucket = when (routeKind.lowercase()) {
      "p2p", "xopc-link" -> if (p2pPath in setOf(
          XopcLinkPathKind.DIRECT_LAN,
          XopcLinkPathKind.DIRECT_IPV6,
          XopcLinkPathKind.DIRECT_IPV4,
        )
      ) P2P_DIRECT else P2P_RELAY
      "xopc-secure-link", "frp" -> FRP
      "tailscale" -> TAILSCALE
      "custom-https" -> CUSTOM_HTTPS
      "cloud" -> CLOUD
      else -> OTHER
    }
  }
}

data class RouteTrafficCounter(
  val requests: Long = 0L,
  val bytes: Long = 0L,
)

data class RouteTelemetrySnapshot(
  val buckets: Map<RouteTrafficBucket, RouteTrafficCounter>,
  val totalRequests: Long,
  val totalBytes: Long,
  val p2pDirectRequestRatio: Double,
  val publicRelayRequestRatio: Double,
)

data class P2pUpgradeDecision(
  val allowed: Boolean,
  val reason: String,
  val steadyP2pRttMs: Long?,
  val cooldownRemainingMs: Long,
)

data class ImageCompressionTarget(
  val maxDimension: Int,
  val targetBytes: Int,
  val quality: Int,
)

data class AdaptiveNetworkPolicy(
  val quality: NetworkQuality,
  val pingIntervalMs: Long,
  val quickProbeTimeoutMs: Long,
  val remoteSilentFloorMs: Long,
  val tolerateProbeMiss: Boolean,
  val maxTotalConcurrency: Int,
  val maxP2Concurrency: Int,
  val pauseP2Background: Boolean,
  val interactiveDeadlineMs: Long,
  val uploadChunkBytes: Int,
  val imageTarget: ImageCompressionTarget,
) {
  companion object {
    fun forQuality(quality: NetworkQuality): AdaptiveNetworkPolicy = when (quality) {
      NetworkQuality.GOOD -> AdaptiveNetworkPolicy(
        quality = quality,
        pingIntervalMs = 15_000L,
        quickProbeTimeoutMs = 3_000L,
        remoteSilentFloorMs = 2_500L,
        tolerateProbeMiss = false,
        maxTotalConcurrency = 8,
        maxP2Concurrency = 4,
        pauseP2Background = false,
        interactiveDeadlineMs = 12_000L,
        uploadChunkBytes = 512 * 1024,
        imageTarget = ImageCompressionTarget(2048, 2 * 1024 * 1024, 85),
      )
      NetworkQuality.DEGRADED -> AdaptiveNetworkPolicy(
        quality = quality,
        pingIntervalMs = 15_000L,
        quickProbeTimeoutMs = 5_000L,
        remoteSilentFloorMs = 3_000L,
        tolerateProbeMiss = false,
        maxTotalConcurrency = 4,
        maxP2Concurrency = 1,
        pauseP2Background = false,
        interactiveDeadlineMs = 15_000L,
        uploadChunkBytes = 256 * 1024,
        imageTarget = ImageCompressionTarget(1600, 1024 * 1024, 74),
      )
      NetworkQuality.POOR -> AdaptiveNetworkPolicy(
        quality = quality,
        pingIntervalMs = 18_000L,
        quickProbeTimeoutMs = 8_000L,
        remoteSilentFloorMs = 4_000L,
        tolerateProbeMiss = true,
        maxTotalConcurrency = 2,
        maxP2Concurrency = 0,
        pauseP2Background = true,
        interactiveDeadlineMs = 15_000L,
        uploadChunkBytes = 128 * 1024,
        imageTarget = ImageCompressionTarget(1280, 400 * 1024, 64),
      )
      NetworkQuality.OFFLINE -> AdaptiveNetworkPolicy(
        quality = quality,
        pingIntervalMs = 25_000L,
        quickProbeTimeoutMs = 3_000L,
        remoteSilentFloorMs = 2_500L,
        tolerateProbeMiss = false,
        maxTotalConcurrency = 0,
        maxP2Concurrency = 0,
        pauseP2Background = true,
        interactiveDeadlineMs = 0L,
        uploadChunkBytes = 128 * 1024,
        imageTarget = ImageCompressionTarget(1280, 400 * 1024, 64),
      )
    }
  }
}

/**
 * Shared mobile network QoS & scheduling bridge backed by Rust `xopc-net-core` via JNI when the
 * native library is available, with an isomorphic JVM fallback for unit tests and preview builds.
 */
object XopcNetBridge {
  private const val WINDOW_MS = 30_000L
  private const val MAX_SAMPLES = 24
  private const val UPGRADE_STABLE_MS = 10_000L
  private const val ROUTE_CIRCUIT_FAILURE_THRESHOLD = 2
  private const val ROUTE_CIRCUIT_OPEN_MS = 15_000L
  private const val P2P_CELLULAR_OBSERVATION_WINDOW_MS = 2_000L
  private val P2P_PROMOTION_BACKOFF_MS = longArrayOf(30_000L, 60_000L, 180_000L, 300_000L)
  const val P2P_STABILITY_REQUIRED_PROBES = 2
  const val P2P_STABILITY_PROBE_INTERVAL_MS = 1_200L
  private const val P2P_MAX_REGRESSION_JITTER_MS = 180L
  private const val P2P_MAX_STEADY_RTT_MS = 1_200L
  private const val P2P_QUALITY_RATIO_MAX = 1.25
  private const val P2P_QUALITY_SLACK_MS = 40L
  private const val P2P_HTTPS_DEGRADED_RTT_MS = 400L
  private const val P2P_PREMATURE_FALLBACK_WINDOW_MS = 60_000L
  private const val P2P_STABLE_TENURE_RESET_MS = 300_000L
  private val P2P_ANTI_FLAP_BACKOFF_MS = longArrayOf(120_000L, 300_000L, 600_000L)

  private data class Sample(val atMs: Long, val failed: Boolean)
  private data class RouteCircuitState(
    var consecutiveFailures: Int = 0,
    var circuitOpenUntilMs: Long = 0L,
    var ewmaRttMs: Double? = null,
  )

  private val lock = Any()
  private var nativeHandle: Long = 0L
  private var nativeFailed = false
  private var environment = NetworkEnvironment.OTHER
  private var constrained = false
  private var ewmaRttMs: Double? = null
  private val samples = ArrayDeque<Sample>(MAX_SAMPLES)
  private val routeCircuits = HashMap<String, RouteCircuitState>()
  private val traffic = HashMap<RouteTrafficBucket, RouteTrafficCounter>()
  private var currentQuality = NetworkQuality.GOOD
  private var lastDowngradeAtMs = 0L
  private var lastP2pPromotedAtMs: Long? = null
  private var p2pFlapCount = 0
  private var p2pFlapCooldownUntilMs = 0L

  fun currentQuality(): NetworkQuality = synchronized(lock) { currentQuality }

  fun currentPolicy(): AdaptiveNetworkPolicy = AdaptiveNetworkPolicy.forQuality(currentQuality())

  fun updateOsState(
    env: NetworkEnvironment,
    isConstrained: Boolean = false,
    foreground: Boolean = true,
    nowMs: Long = System.currentTimeMillis(),
  ): NetworkQuality = synchronized(lock) {
    val nativeRes = tryNativeCommand(
      JSONObject()
        .put("cmd", "update_os_state")
        .put("environment", env.name.lowercase())
        .put("constrained", isConstrained)
        .put("foreground", foreground),
    )
    val envChanged = environment != env
    environment = env
    constrained = isConstrained
    if (envChanged) {
      samples.clear()
      ewmaRttMs = null
      lastDowngradeAtMs = 0L
      if (env != NetworkEnvironment.OFFLINE) {
        routeCircuits.clear()
        lastP2pPromotedAtMs = null
        p2pFlapCount = 0
        p2pFlapCooldownUntilMs = 0L
      }
    }
    if (nativeRes != null && nativeRes.optBoolean("ok")) {
      currentQuality = NetworkQuality.fromWire(nativeRes.optString("quality"))
      return currentQuality
    }
    recomputeLocked(nowMs, immediateUpgrade = envChanged)
  }

  fun recordRouteOutcome(
    routeId: String,
    rttMs: Long? = null,
    failed: Boolean = false,
    nowMs: Long = System.currentTimeMillis(),
  ): NetworkQuality = synchronized(lock) {
    val state = routeCircuits.getOrPut(routeId) { RouteCircuitState() }
    if (failed) {
      state.consecutiveFailures += 1
      if (state.consecutiveFailures >= ROUTE_CIRCUIT_FAILURE_THRESHOLD) {
        state.circuitOpenUntilMs = nowMs + ROUTE_CIRCUIT_OPEN_MS
      }
    } else {
      state.consecutiveFailures = 0
      state.circuitOpenUntilMs = 0L
      if (rttMs != null) {
        state.ewmaRttMs = state.ewmaRttMs?.let { it * 0.7 + rttMs * 0.3 } ?: rttMs.toDouble()
      }
    }
    recordSample(routeId = routeId, rttMs = rttMs, failed = failed, nowMs = nowMs)
  }

  fun isRouteCircuitOpen(
    routeId: String,
    nowMs: Long = System.currentTimeMillis(),
  ): Boolean = synchronized(lock) {
    (routeCircuits[routeId]?.circuitOpenUntilMs ?: 0L) > nowMs
  }

  fun realtimeStaggerMs(
    p2pRouteId: String,
    p2pWarm: Boolean,
    recovering: Boolean = false,
    nowMs: Long = System.currentTimeMillis(),
  ): Long = synchronized(lock) {
    if ((routeCircuits[p2pRouteId]?.circuitOpenUntilMs ?: 0L) > nowMs) return@synchronized 0L
    if (p2pWarm) return@synchronized if (currentQuality == NetworkQuality.POOR) 900L else 1_200L
    if (recovering || currentQuality == NetworkQuality.POOR) return@synchronized 700L
    if (environment == NetworkEnvironment.CELLULAR || currentQuality == NetworkQuality.DEGRADED) return@synchronized 900L
    1_200L
  }

  fun p2pObservationWindowMs(env: NetworkEnvironment? = null): Long = synchronized(lock) {
    val effective = env ?: environment
    if (effective == NetworkEnvironment.WIFI) 0L else P2P_CELLULAR_OBSERVATION_WINDOW_MS
  }

  fun nextP2pPromotionDelayMs(
    attempt: Int,
    nowMs: Long = System.currentTimeMillis(),
  ): Long = synchronized(lock) {
    val idx = attempt.coerceIn(0, P2P_PROMOTION_BACKOFF_MS.lastIndex)
    maxOf(P2P_PROMOTION_BACKOFF_MS[idx], p2pFlapCooldownRemainingMsLocked(nowMs))
  }

  fun shouldAttemptP2pPromotion(
    foreground: Boolean,
    busy: Boolean,
    nowMs: Long = System.currentTimeMillis(),
  ): Boolean = synchronized(lock) {
    foreground &&
      environment != NetworkEnvironment.OFFLINE &&
      !constrained &&
      !busy &&
      p2pFlapCooldownRemainingMsLocked(nowMs) == 0L
  }

  fun routeEwmaRttMs(routeId: String): Long? = synchronized(lock) {
    routeCircuits[routeId]?.ewmaRttMs?.let { kotlin.math.round(it).toLong() }
  }

  fun recordP2pPromoted(nowMs: Long = System.currentTimeMillis()) = synchronized(lock) {
    lastP2pPromotedAtMs = nowMs
    tryNativeCommand(JSONObject().put("cmd", "record_p2p_promoted"))
  }

  fun recordP2pFallback(nowMs: Long = System.currentTimeMillis()): Long = synchronized(lock) {
    val promotedAt = lastP2pPromotedAtMs
    lastP2pPromotedAtMs = null
    if (promotedAt != null) {
      val tenure = (nowMs - promotedAt).coerceAtLeast(0L)
      if (tenure < P2P_PREMATURE_FALLBACK_WINDOW_MS) {
        p2pFlapCount += 1
        val idx = (p2pFlapCount - 1).coerceIn(0, P2P_ANTI_FLAP_BACKOFF_MS.lastIndex)
        p2pFlapCooldownUntilMs = nowMs + P2P_ANTI_FLAP_BACKOFF_MS[idx]
      } else if (tenure >= P2P_STABLE_TENURE_RESET_MS) {
        p2pFlapCount = 0
        p2pFlapCooldownUntilMs = 0L
      }
    }
    tryNativeCommand(JSONObject().put("cmd", "record_p2p_fallback"))
    p2pFlapCooldownRemainingMsLocked(nowMs)
  }

  fun p2pFlapCooldownRemainingMs(nowMs: Long = System.currentTimeMillis()): Long = synchronized(lock) {
    p2pFlapCooldownRemainingMsLocked(nowMs)
  }

  private fun p2pFlapCooldownRemainingMsLocked(nowMs: Long): Long =
    (p2pFlapCooldownUntilMs - nowMs).coerceAtLeast(0L)

  fun evaluateP2pUpgradeGate(
    env: NetworkEnvironment? = null,
    p2pRouteId: String,
    p2pPath: XopcLinkPathKind?,
    probeRttsMs: List<Long>,
    activeHttpsRouteId: String? = null,
    activeHttpsRttMs: Long? = null,
    nowMs: Long = System.currentTimeMillis(),
  ): P2pUpgradeDecision = synchronized(lock) {
    val effectiveEnv = env ?: environment
    val cooldown = p2pFlapCooldownRemainingMsLocked(nowMs)
    if (cooldown > 0L) {
      return@synchronized P2pUpgradeDecision(false, "anti_flap_cooldown", null, cooldown)
    }
    if ((routeCircuits[p2pRouteId]?.circuitOpenUntilMs ?: 0L) > nowMs) {
      return@synchronized P2pUpgradeDecision(false, "p2p_circuit_open", null, 0L)
    }
    val isDirect = p2pPath in setOf(
      XopcLinkPathKind.DIRECT_LAN,
      XopcLinkPathKind.DIRECT_IPV6,
      XopcLinkPathKind.DIRECT_IPV4,
    )
    if (effectiveEnv != NetworkEnvironment.WIFI && !isDirect) {
      return@synchronized P2pUpgradeDecision(false, "cellular_non_direct", null, 0L)
    }
    if (probeRttsMs.size < P2P_STABILITY_REQUIRED_PROBES) {
      return@synchronized P2pUpgradeDecision(false, "insufficient_probes", probeRttsMs.lastOrNull(), 0L)
    }
    val first = probeRttsMs[probeRttsMs.size - 2]
    val steady = probeRttsMs[probeRttsMs.size - 1]
    val allowedRegression = maxOf(P2P_MAX_REGRESSION_JITTER_MS, first)
    if (steady > first + allowedRegression) {
      return@synchronized P2pUpgradeDecision(false, "unstable_jitter", steady, 0L)
    }
    val baselineHttps = activeHttpsRttMs
      ?: activeHttpsRouteId?.let { routeCircuits[it]?.ewmaRttMs?.let { rtt -> kotlin.math.round(rtt).toLong() } }
    val httpsDegraded = currentQuality == NetworkQuality.POOR ||
      (baselineHttps != null && baselineHttps >= P2P_HTTPS_DEGRADED_RTT_MS)
    if (baselineHttps != null && baselineHttps > 0L) {
      val maxAllowed = if (httpsDegraded) {
        baselineHttps + P2P_QUALITY_SLACK_MS
      } else {
        maxOf(
          kotlin.math.round(baselineHttps.toDouble() * P2P_QUALITY_RATIO_MAX).toLong(),
          baselineHttps + P2P_QUALITY_SLACK_MS,
        )
      }
      if (steady > maxAllowed) {
        return@synchronized P2pUpgradeDecision(false, "slower_than_https", steady, 0L)
      }
    } else if (steady > P2P_MAX_STEADY_RTT_MS && currentQuality != NetworkQuality.POOR) {
      return@synchronized P2pUpgradeDecision(false, "p2p_rtt_too_high", steady, 0L)
    }
    val reason = when {
      httpsDegraded -> "rescue_degraded_https"
      isDirect -> "stable_direct_p2p"
      else -> "stable_wifi_p2p"
    }
    P2pUpgradeDecision(true, reason, steady, 0L)
  }

  fun recordTraffic(routeKind: String, p2pPath: XopcLinkPathKind?, bytes: Long) = synchronized(lock) {
    val bucket = RouteTrafficBucket.classify(routeKind, p2pPath)
    val prev = traffic[bucket] ?: RouteTrafficCounter()
    traffic[bucket] = RouteTrafficCounter(
      requests = prev.requests + 1L,
      bytes = prev.bytes + bytes.coerceAtLeast(0L),
    )
    tryNativeCommand(
      JSONObject()
        .put("cmd", "record_traffic")
        .put("routeKind", when (routeKind.lowercase()) {
          "p2p", "xopc-link" -> "p2p"
          "xopc-secure-link", "frp" -> "xopc-secure-link"
          "tailscale" -> "tailscale"
          "cloud" -> "cloud"
          else -> "custom-https"
        })
        .apply { if (p2pPath != null) put("p2pPath", p2pPath.wireValue) }
        .put("bytes", bytes.coerceAtLeast(0L)),
    )
  }

  fun telemetrySnapshot(): RouteTelemetrySnapshot = synchronized(lock) {
    var totalReq = 0L
    var totalBytes = 0L
    var directReq = 0L
    var publicRelayReq = 0L
    for ((bucket, counter) in traffic) {
      totalReq += counter.requests
      totalBytes += counter.bytes
      if (bucket == RouteTrafficBucket.P2P_DIRECT) directReq += counter.requests
      if (bucket.isPublicRelay) publicRelayReq += counter.requests
    }
    val denom = if (totalReq == 0L) 1.0 else totalReq.toDouble()
    RouteTelemetrySnapshot(
      buckets = HashMap(traffic),
      totalRequests = totalReq,
      totalBytes = totalBytes,
      p2pDirectRequestRatio = if (totalReq == 0L) 0.0 else directReq.toDouble() / denom,
      publicRelayRequestRatio = if (totalReq == 0L) 0.0 else publicRelayReq.toDouble() / denom,
    )
  }

  fun recordSample(
    routeId: String? = null,
    rttMs: Long? = null,
    failed: Boolean = false,
    nowMs: Long = System.currentTimeMillis(),
  ): NetworkQuality = synchronized(lock) {
    val cmd = JSONObject()
      .put("cmd", "record_sample")
      .put("failed", failed)
    if (routeId != null) cmd.put("routeId", routeId)
    if (rttMs != null) cmd.put("rttMs", rttMs)
    val nativeRes = tryNativeCommand(cmd)
    if (nativeRes != null && nativeRes.optBoolean("ok")) {
      currentQuality = NetworkQuality.fromWire(nativeRes.optString("quality"))
      return currentQuality
    }
    pruneLocked(nowMs)
    if (samples.size >= MAX_SAMPLES) samples.removeFirst()
    samples.addLast(Sample(nowMs, failed))
    if (!failed && rttMs != null) {
      ewmaRttMs = ewmaRttMs?.let { it * 0.7 + rttMs * 0.3 } ?: rttMs.toDouble()
    }
    recomputeLocked(nowMs, immediateUpgrade = false)
  }

  fun shouldDeferBackgroundWork(): Boolean = currentPolicy().pauseP2Background

  internal fun resetForTests() = synchronized(lock) {
    if (nativeHandle > 0L) {
      runCatching { AndroidXopcLinkNative.netDestroy(nativeHandle) }
      nativeHandle = 0L
    }
    nativeFailed = false
    environment = NetworkEnvironment.OTHER
    constrained = false
    ewmaRttMs = null
    samples.clear()
    routeCircuits.clear()
    traffic.clear()
    currentQuality = NetworkQuality.GOOD
    lastDowngradeAtMs = 0L
    lastP2pPromotedAtMs = null
    p2pFlapCount = 0
    p2pFlapCooldownUntilMs = 0L
  }

  private fun tryNativeCommand(payload: JSONObject): JSONObject? {
    if (nativeFailed || !AndroidXopcLinkNative.isAvailable) return null
    return try {
      if (nativeHandle == 0L) {
        nativeHandle = AndroidXopcLinkNative.netCreate()
        if (nativeHandle <= 0L) {
          nativeFailed = true
          return null
        }
      }
      val raw = AndroidXopcLinkNative.netCommand(nativeHandle, payload.toString()) ?: return null
      JSONObject(raw)
    } catch (_: Throwable) {
      nativeFailed = true
      null
    }
  }

  private fun pruneLocked(nowMs: Long) {
    while (samples.isNotEmpty() && nowMs - samples.first().atMs > WINDOW_MS) {
      samples.removeFirst()
    }
  }

  private fun failureRateLocked(nowMs: Long): Double {
    pruneLocked(nowMs)
    if (samples.isEmpty()) return 0.0
    val failed = samples.count { it.failed }
    return failed.toDouble() / samples.size.toDouble()
  }

  private fun rank(quality: NetworkQuality): Int = when (quality) {
    NetworkQuality.GOOD -> 3
    NetworkQuality.DEGRADED -> 2
    NetworkQuality.POOR -> 1
    NetworkQuality.OFFLINE -> 0
  }

  private fun recomputeLocked(nowMs: Long, immediateUpgrade: Boolean): NetworkQuality {
    val raw = when {
      environment == NetworkEnvironment.OFFLINE -> NetworkQuality.OFFLINE
      constrained -> NetworkQuality.POOR
      else -> {
        val rtt = ewmaRttMs ?: 0.0
        val failRate = failureRateLocked(nowMs)
        when {
          rtt > 800.0 || failRate > 0.10 -> NetworkQuality.POOR
          rtt >= 250.0 || failRate >= 0.02 -> NetworkQuality.DEGRADED
          else -> NetworkQuality.GOOD
        }
      }
    }
    if (raw == NetworkQuality.OFFLINE || currentQuality == NetworkQuality.OFFLINE || immediateUpgrade) {
      currentQuality = raw
      if (rank(raw) < rank(NetworkQuality.GOOD)) lastDowngradeAtMs = nowMs
    } else if (rank(raw) < rank(currentQuality)) {
      currentQuality = raw
      lastDowngradeAtMs = nowMs
    } else if (rank(raw) > rank(currentQuality) && nowMs - lastDowngradeAtMs >= UPGRADE_STABLE_MS) {
      currentQuality = raw
    }
    return currentQuality
  }
}
