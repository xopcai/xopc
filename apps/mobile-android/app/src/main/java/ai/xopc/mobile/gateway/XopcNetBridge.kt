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

  private data class Sample(val atMs: Long, val failed: Boolean)

  private val lock = Any()
  private var nativeHandle: Long = 0L
  private var nativeFailed = false
  private var environment = NetworkEnvironment.OTHER
  private var constrained = false
  private var ewmaRttMs: Double? = null
  private val samples = ArrayDeque<Sample>(MAX_SAMPLES)
  private var currentQuality = NetworkQuality.GOOD
  private var lastDowngradeAtMs = 0L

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
    if (nativeRes != null && nativeRes.optBoolean("ok")) {
      currentQuality = NetworkQuality.fromWire(nativeRes.optString("quality"))
      return currentQuality
    }
    val envChanged = environment != env
    environment = env
    constrained = isConstrained
    if (envChanged) {
      samples.clear()
      ewmaRttMs = null
      lastDowngradeAtMs = 0L
    }
    recomputeLocked(nowMs, immediateUpgrade = envChanged)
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
    currentQuality = NetworkQuality.GOOD
    lastDowngradeAtMs = 0L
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
