package ai.xopc.mobile.gateway

import java.net.InetAddress
import java.net.URI
import kotlin.math.roundToLong

enum class NetworkStatus {
  UNKNOWN,
  OFFLINE,
  ONLINE,
}

enum class TransportPhase {
  AVAILABLE,
  OFFLINE,
  CONNECTING,
  BACKOFF,
  CONNECTED,
  BLOCKED,
}

enum class ConnectingStage {
  PREPARING,
  OPENING,
  SYNCHRONIZING,
}

enum class SubscriptionSyncState {
  EMPTY,
  CACHED,
  SYNCHRONIZING,
  LIVE,
}

enum class WakeupReason {
  APPLICATION_ACTIVE,
  APPLICATION_ACTIVE_PROBE,
  APPLICATION_ACTIVE_LONG,
  CREDENTIALS_CHANGED,
  NETWORK_CHANGED,
  RETRY_REQUESTED,
}

enum class RouteKind {
  LOOPBACK,
  LAN,
  REMOTE,
}

enum class BlockedReason {
  AUTHENTICATION,
  UNSUPPORTED,
  CONFIGURATION,
  PERMISSION,
}

data class TransportStateSnapshot(
  val desired: Boolean = false,
  val network: NetworkStatus = NetworkStatus.UNKNOWN,
  val phase: TransportPhase = TransportPhase.AVAILABLE,
  val stage: ConnectingStage? = null,
  val attempt: Int = 0,
  val failureCount: Int = 0,
  val generation: Long = 0L,
  val blockedReason: BlockedReason? = null,
  val lastError: String? = null,
  val retryAtMs: Long? = null,
) {
  fun toLegacyStatus(recovering: Boolean = attempt > 1 || failureCount > 0): String = when (phase) {
    TransportPhase.AVAILABLE, TransportPhase.BLOCKED -> "offline"
    TransportPhase.OFFLINE -> "network_offline"
    TransportPhase.CONNECTING -> if (recovering || failureCount > 0 || attempt > 1) "reconnecting" else "connecting"
    TransportPhase.BACKOFF -> "reconnecting"
    TransportPhase.CONNECTED -> "connected"
  }
}

data class ProbeSpec(
  val timeoutMs: Long,
  val toleratesMiss: Boolean,
  val runSilentSocketCheck: Boolean,
  val silentFloorMs: Long,
)

data class TopicSubscriptionState(
  val topic: String,
  val ownerGeneration: Long,
  val cursor: Long,
  val syncState: SubscriptionSyncState,
  val lastError: String? = null,
)

object BackoffPolicy {
  const val FIRST_SESSION_LOSS_MAX_MS: Long = 250L
  const val RETRY_BASE_DELAY_MS: Long = 1_000L
  const val FOREGROUND_RETRY_MAX_DELAY_MS: Long = 15_000L
  const val RETRY_MAX_DELAY_MS: Long = 300_000L
  const val BACKOFF_RESET_AFTER_MS: Long = 30_000L

  fun computeDelayMs(established: Boolean, failureCount: Int, randomUnit: Double, foreground: Boolean = false): Long {
    val u = randomUnit.coerceIn(0.0, 1.0)
    if (established && failureCount == 0) {
      return (FIRST_SESSION_LOSS_MAX_MS * (0.5 + u * 0.5)).roundToLong()
    }
    val shift = (failureCount.coerceAtLeast(0) + 1).coerceIn(1, 20)
    val maxDelay = if (foreground) FOREGROUND_RETRY_MAX_DELAY_MS else RETRY_MAX_DELAY_MS
    val ceiling = minOf(maxDelay, RETRY_BASE_DELAY_MS shl shift)
    val half = ceiling / 2.0
    return (half + half * u).roundToLong()
  }

  fun shouldResetOnConnectedDuration(connectedForMs: Long): Boolean =
    connectedForMs >= BACKOFF_RESET_AFTER_MS

  fun resetsRetryBackoff(reason: WakeupReason): Boolean = when (reason) {
    WakeupReason.APPLICATION_ACTIVE,
    WakeupReason.APPLICATION_ACTIVE_PROBE,
    WakeupReason.APPLICATION_ACTIVE_LONG,
    WakeupReason.NETWORK_CHANGED,
    WakeupReason.RETRY_REQUESTED -> true
    WakeupReason.CREDENTIALS_CHANGED -> false
  }
}

object ProbePlan {
  const val CONNECTION_PROBE_TIMEOUT_MS: Long = 15_000L
  const val QUICK_CONNECTION_PROBE_TIMEOUT_MS: Long = 3_000L
  const val LONG_RESUME_PROBE_TIMEOUT_MS: Long = 1_500L
  const val SILENT_SOCKET_CHECK_AFTER_MS: Long = 500L
  const val SILENT_SOCKET_RECHECK_EVERY_MS: Long = 1_000L
  const val REMOTE_SILENT_SOCKET_AFTER_MS: Long = 2_500L
  const val FRAME_CHECK_EVERY_MS: Long = 100L

  fun specFor(
    reason: WakeupReason,
    routeKind: RouteKind,
    reportedNetwork: NetworkStatus? = null,
    isP2pLink: Boolean = false,
  ): ProbeSpec? {
    val answersQuickly = routeKind == RouteKind.LOOPBACK || routeKind == RouteKind.LAN
    val remoteFloor = if (answersQuickly) 0L else REMOTE_SILENT_SOCKET_AFTER_MS
    return when (reason) {
      WakeupReason.APPLICATION_ACTIVE -> ProbeSpec(
        timeoutMs = CONNECTION_PROBE_TIMEOUT_MS,
        toleratesMiss = true,
        runSilentSocketCheck = false,
        silentFloorMs = 0L,
      )
      WakeupReason.APPLICATION_ACTIVE_PROBE -> ProbeSpec(
        timeoutMs = if (answersQuickly || isP2pLink) QUICK_CONNECTION_PROBE_TIMEOUT_MS else CONNECTION_PROBE_TIMEOUT_MS,
        toleratesMiss = false,
        runSilentSocketCheck = true,
        silentFloorMs = remoteFloor,
      )
      WakeupReason.APPLICATION_ACTIVE_LONG -> ProbeSpec(
        timeoutMs = if (answersQuickly) LONG_RESUME_PROBE_TIMEOUT_MS else QUICK_CONNECTION_PROBE_TIMEOUT_MS,
        toleratesMiss = false,
        runSilentSocketCheck = true,
        silentFloorMs = remoteFloor,
      )
      WakeupReason.RETRY_REQUESTED -> ProbeSpec(
        timeoutMs = QUICK_CONNECTION_PROBE_TIMEOUT_MS,
        toleratesMiss = false,
        runSilentSocketCheck = true,
        silentFloorMs = remoteFloor,
      )
      WakeupReason.NETWORK_CHANGED -> {
        val timeout = if (reportedNetwork == NetworkStatus.OFFLINE || answersQuickly || isP2pLink) {
          QUICK_CONNECTION_PROBE_TIMEOUT_MS
        } else {
          CONNECTION_PROBE_TIMEOUT_MS
        }
        ProbeSpec(
          timeoutMs = timeout,
          toleratesMiss = false,
          runSilentSocketCheck = true,
          silentFloorMs = remoteFloor,
        )
      }
      WakeupReason.CREDENTIALS_CHANGED -> null
    }
  }
}

object ConnectionStateMachine {
  private val authCodes = setOf(
    "DEVICE_AUTH_DENIED",
    "INVALID_REALTIME_TICKET",
    "NOT_PAIRED",
    "GATEWAY_IDENTITY_MISMATCH",
    "UNAUTHORIZED",
  )

  private val unsupportedCodes = setOf(
    "GATEWAY_UPDATE_REQUIRED",
    "CLIENT_UPDATE_REQUIRED",
  )

  fun extractHost(origin: String?): String? {
    val raw = origin?.trim()?.takeIf(String::isNotEmpty) ?: return null
    val parsed = runCatching { URI(raw).host }.getOrNull()
    val host = parsed ?: runCatching { URI("https://$raw").host }.getOrNull() ?: return null
    return host.removeSurrounding("[", "]").lowercase()
  }

  fun isP2pLinkOrigin(origin: String?): Boolean {
    val raw = origin?.trim()?.takeIf(String::isNotEmpty) ?: return false
    if (raw.startsWith("xopc-p2p://", ignoreCase = true)) return true
    val normalized = raw.trimEnd('/')
    if (XopcLinkLoopback.guard(normalized) != null) return true
    val uri = runCatching { URI(raw) }.getOrNull() ?: return false
    val scheme = uri.scheme ?: return false
    val authority = uri.rawAuthority ?: return false
    return XopcLinkLoopback.guard("$scheme://$authority") != null
  }

  fun isLoopbackOrigin(origin: String?): Boolean {
    if (isP2pLinkOrigin(origin)) return false
    val host = extractHost(origin) ?: return false
    return host == "localhost" ||
      host.endsWith(".localhost") ||
      host == "127.0.0.1" ||
      host == "::1" ||
      host == "0:0:0:0:0:0:0:1" ||
      host.startsWith("127.")
  }

  fun classifyRouteKind(origin: String?): RouteKind {
    if (isP2pLinkOrigin(origin)) return RouteKind.REMOTE
    val host = extractHost(origin) ?: return RouteKind.REMOTE
    if (isLoopbackOrigin(origin)) return RouteKind.LOOPBACK
    if (host.endsWith(".local")) return RouteKind.LAN
    val ipv4 = host.split('.').mapNotNull { it.toIntOrNull() }
    if (ipv4.size == 4 && ipv4.all { it in 0..255 }) {
      val (a, b) = ipv4[0] to ipv4[1]
      if (a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 169 && b == 254)) {
        return RouteKind.LAN
      }
      return RouteKind.REMOTE
    }
    if (':' in host) {
      val addr = runCatching { InetAddress.getByName(host) }.getOrNull()
      if (addr != null) {
        if (addr.isLoopbackAddress) return RouteKind.LOOPBACK
        if (addr.isSiteLocalAddress || addr.isLinkLocalAddress) return RouteKind.LAN
      }
    }
    return RouteKind.REMOTE
  }

  fun resolveNetworkStatus(reported: NetworkStatus, origin: String?): NetworkStatus =
    if (reported == NetworkStatus.OFFLINE && isLoopbackOrigin(origin)) NetworkStatus.UNKNOWN
    else reported

  fun classifyCloseCode(code: Int?): BlockedReason? = when (code) {
    4401, 4403 -> BlockedReason.AUTHENTICATION
    4409 -> BlockedReason.UNSUPPORTED
    4400, 1009 -> BlockedReason.CONFIGURATION
    else -> null
  }

  fun classifyErrorCode(code: String?): BlockedReason? = when (code) {
    in authCodes -> BlockedReason.AUTHENTICATION
    in unsupportedCodes -> BlockedReason.UNSUPPORTED
    else -> null
  }

  fun classifyBlockedReason(error: Throwable?, closeCode: Int? = null): BlockedReason? {
    classifyCloseCode(closeCode)?.let { return it }
    var current: Throwable? = error
    val seen = HashSet<Throwable>()
    while (current != null && seen.add(current)) {
      if (current is GatewayHttpException) {
        when (current.status) {
          401, 403 -> return BlockedReason.AUTHENTICATION
          426 -> return BlockedReason.UNSUPPORTED
        }
        classifyErrorCode(current.code)?.let { return it }
      }
      classifyErrorCode(current.message)?.let { return it }
      current = current.cause
    }
    return null
  }
}

internal class AtomicTopicCursorRegistry {
  private var nextOwnerGeneration = 0L
  private val entries = LinkedHashMap<String, TopicSubscriptionState>()

  @Synchronized
  fun subscribe(topic: String, afterSeq: Long? = null): Long {
    val owner = ++nextOwnerGeneration
    val existing = entries[topic]
    val cursor = (afterSeq ?: existing?.cursor ?: 0L).coerceAtLeast(0L)
    entries[topic] = TopicSubscriptionState(
      topic = topic,
      ownerGeneration = owner,
      cursor = cursor,
      syncState = SubscriptionSyncState.SYNCHRONIZING,
      lastError = null,
    )
    return owner
  }

  @Synchronized
  fun unsubscribe(topic: String) {
    entries.remove(topic)
  }

  @Synchronized
  fun markSubscribed(topic: String, cursor: Long, ownerGeneration: Long? = null): Boolean {
    val existing = entries[topic] ?: return false
    if (ownerGeneration != null && existing.ownerGeneration != ownerGeneration) {
      return false
    }
    entries[topic] = TopicSubscriptionState(
      topic = topic,
      ownerGeneration = existing.ownerGeneration,
      cursor = cursor.coerceAtLeast(0L),
      syncState = SubscriptionSyncState.LIVE,
      lastError = null,
    )
    return true
  }

  @Synchronized
  fun markError(
    topic: String,
    error: String,
    hasCachedData: Boolean = false,
    ownerGeneration: Long? = null,
  ): Boolean {
    val existing = entries[topic] ?: return false
    if (ownerGeneration != null && existing.ownerGeneration != ownerGeneration) {
      return false
    }
    val nextSync = if (hasCachedData || existing.cursor > 0L) {
      SubscriptionSyncState.CACHED
    } else {
      SubscriptionSyncState.EMPTY
    }
    entries[topic] = existing.copy(syncState = nextSync, lastError = error)
    return true
  }

  @Synchronized
  fun markGap(
    topic: String,
    recoverable: Boolean,
    hasCachedData: Boolean = false,
    ownerGeneration: Long? = null,
  ): Boolean {
    val existing = entries[topic] ?: return false
    if (ownerGeneration != null && existing.ownerGeneration != ownerGeneration) {
      return false
    }
    val nextCursor = if (recoverable) existing.cursor else 0L
    val nextSync = if (hasCachedData || nextCursor > 0L) {
      SubscriptionSyncState.CACHED
    } else {
      SubscriptionSyncState.EMPTY
    }
    entries[topic] = existing.copy(
      cursor = nextCursor,
      syncState = nextSync,
      lastError = "REALTIME_GAP",
    )
    return true
  }

  @Synchronized
  fun markDisconnected(hasCachedData: (String) -> Boolean = { false }) {
    for ((topic, entry) in entries.entries) {
      val sync = if (entry.cursor > 0L || hasCachedData(topic)) {
        SubscriptionSyncState.CACHED
      } else {
        SubscriptionSyncState.EMPTY
      }
      entries[topic] = entry.copy(syncState = sync)
    }
  }

  @Synchronized
  fun canCommit(topic: String, seq: Long, ownerGeneration: Long): Boolean {
    val existing = entries[topic] ?: return false
    return existing.ownerGeneration == ownerGeneration && seq > existing.cursor
  }

  @Synchronized
  fun commit(topic: String, seq: Long, ownerGeneration: Long): Boolean {
    val existing = entries[topic] ?: return false
    if (existing.ownerGeneration != ownerGeneration || seq <= existing.cursor) {
      return false
    }
    entries[topic] = existing.copy(cursor = seq)
    return true
  }

  @Synchronized
  fun snapshot(topic: String): TopicSubscriptionState? = entries[topic]

  @Synchronized
  fun allSnapshots(): Map<String, TopicSubscriptionState> = entries.toMap()

  @Synchronized
  fun clear() {
    entries.clear()
  }
}
