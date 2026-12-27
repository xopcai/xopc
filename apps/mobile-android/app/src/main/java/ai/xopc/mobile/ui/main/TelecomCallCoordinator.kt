package ai.xopc.mobile.ui.main

import android.content.Context
import android.net.Uri
import android.os.Build
import android.telecom.DisconnectCause
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal enum class TelecomAudioEndpointType {
  EARPIECE,
  SPEAKER,
  BLUETOOTH,
  WIRED_HEADSET,
  STREAMING,
  UNKNOWN,
}

internal data class TelecomAudioEndpoint(
  val id: String,
  val name: String,
  val type: TelecomAudioEndpointType,
)

internal fun mapTelecomEndpointToRoute(type: TelecomAudioEndpointType): String = when (type) {
  TelecomAudioEndpointType.BLUETOOTH -> "bluetooth"
  TelecomAudioEndpointType.WIRED_HEADSET -> "headset"
  TelecomAudioEndpointType.SPEAKER -> "speaker"
  TelecomAudioEndpointType.EARPIECE -> "earpiece"
  TelecomAudioEndpointType.STREAMING, TelecomAudioEndpointType.UNKNOWN -> "system"
}

internal fun mapCallEndpointCompatType(type: Int): TelecomAudioEndpointType = when (type) {
  CallEndpointCompat.TYPE_BLUETOOTH -> TelecomAudioEndpointType.BLUETOOTH
  CallEndpointCompat.TYPE_WIRED_HEADSET -> TelecomAudioEndpointType.WIRED_HEADSET
  CallEndpointCompat.TYPE_SPEAKER -> TelecomAudioEndpointType.SPEAKER
  CallEndpointCompat.TYPE_EARPIECE -> TelecomAudioEndpointType.EARPIECE
  CallEndpointCompat.TYPE_STREAMING -> TelecomAudioEndpointType.STREAMING
  else -> TelecomAudioEndpointType.UNKNOWN
}

/**
 * Selects the best target [TelecomAudioEndpoint] for a speaker toggle:
 * - `speaker == true` -> built-in speakerphone
 * - `speaker == false` -> Bluetooth > Wired Headset > Earpiece
 */
internal fun selectTelecomEndpointForSpeaker(
  endpoints: List<TelecomAudioEndpoint>,
  speaker: Boolean,
): TelecomAudioEndpoint? {
  if (endpoints.isEmpty()) return null
  if (speaker) {
    return endpoints.firstOrNull { it.type == TelecomAudioEndpointType.SPEAKER }
  }
  return endpoints.firstOrNull { it.type == TelecomAudioEndpointType.BLUETOOTH }
    ?: endpoints.firstOrNull { it.type == TelecomAudioEndpointType.WIRED_HEADSET }
    ?: endpoints.firstOrNull { it.type == TelecomAudioEndpointType.EARPIECE }
}

internal interface TelecomCallCallbacks {
  fun onAudioRouteChanged(route: String, isSpeaker: Boolean) {}
  fun onSystemMuteChanged(muted: Boolean) {}
  fun onSystemHold() {}
  fun onSystemResume() {}
  fun onSystemDisconnect(causeCode: Int) {}
}

internal interface TelecomActiveSession {
  suspend fun setActive(): Boolean
  suspend fun setInactive(): Boolean
  suspend fun requestEndpoint(endpoint: TelecomAudioEndpoint): Boolean
  suspend fun disconnect(causeCode: Int)
}

internal interface TelecomBackendCallbacks {
  fun onCurrentEndpointChanged(endpoint: TelecomAudioEndpoint)
  fun onAvailableEndpointsChanged(endpoints: List<TelecomAudioEndpoint>)
  fun onMuteChanged(muted: Boolean)
  fun onSetActive()
  fun onSetInactive()
  fun onDisconnect(causeCode: Int)
}

internal interface TelecomBackend {
  val isSupported: Boolean
  fun registerApp(): Boolean
  suspend fun runCall(
    displayName: String,
    addressUri: String,
    callbacks: TelecomBackendCallbacks,
    onSessionReady: (TelecomActiveSession) -> Unit,
  )
}

/**
 * Production backend backed by Jetpack `androidx.core:core-telecom` (`CallsManager`).
 * Provides Android system Ongoing Call Chip, Bluetooth/headset/Android Auto controls,
 * audio endpoint switching, and cellular-call Hold/Resume callbacks.
 */
internal class AndroidCoreTelecomBackend(context: Context) : TelecomBackend {
  private val appContext = context.applicationContext
  private val callsManager by lazy { CallsManager(appContext) }
  private val registered = AtomicBoolean(false)

  override val isSupported: Boolean
    get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

  override fun registerApp(): Boolean {
    if (!isSupported) return false
    if (registered.get()) return true
    val capabilitiesWithStreaming =
      CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_CALL_STREAMING
    val ok = runCatching {
      callsManager.registerAppWithTelecom(capabilitiesWithStreaming)
      true
    }.recoverCatching {
      callsManager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
      true
    }.getOrDefault(false)
    if (ok) registered.set(true)
    return ok
  }

  override suspend fun runCall(
    displayName: String,
    addressUri: String,
    callbacks: TelecomBackendCallbacks,
    onSessionReady: (TelecomActiveSession) -> Unit,
  ) {
    val attributes = CallAttributesCompat(
      displayName = displayName,
      address = Uri.parse(addressUri),
      direction = CallAttributesCompat.DIRECTION_OUTGOING,
      callType = CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
      callCapabilities = CallAttributesCompat.SUPPORTS_SET_INACTIVE or CallAttributesCompat.SUPPORTS_STREAM,
    )
    val disconnectSignal = CompletableDeferred<Int>()
    val systemDisconnected = AtomicBoolean(false)

    callsManager.addCall(
      callAttributes = attributes,
      onAnswer = { _ -> },
      onDisconnect = { cause ->
        systemDisconnected.set(true)
        disconnectSignal.complete(cause.code)
        callbacks.onDisconnect(cause.code)
      },
      onSetActive = {
        callbacks.onSetActive()
      },
      onSetInactive = {
        callbacks.onSetInactive()
      },
    ) {
      val endpointsById = ConcurrentHashMap<String, CallEndpointCompat>()

      fun toEndpoint(compat: CallEndpointCompat): TelecomAudioEndpoint {
        val id = compat.identifier.toString()
        endpointsById[id] = compat
        return TelecomAudioEndpoint(
          id = id,
          name = compat.name.toString(),
          type = mapCallEndpointCompatType(compat.type),
        )
      }

      launch {
        currentCallEndpoint.collect { endpoint ->
          callbacks.onCurrentEndpointChanged(toEndpoint(endpoint))
        }
      }
      launch {
        availableEndpoints.collect { endpoints ->
          endpointsById.clear()
          callbacks.onAvailableEndpointsChanged(endpoints.map(::toEndpoint))
        }
      }
      launch {
        isMuted.collect { muted ->
          callbacks.onMuteChanged(muted)
        }
      }

      val session = object : TelecomActiveSession {
        override suspend fun setActive(): Boolean = runCatching {
          this@addCall.setActive() is CallControlResult.Success
        }.getOrDefault(false)

        override suspend fun setInactive(): Boolean = runCatching {
          this@addCall.setInactive() is CallControlResult.Success
        }.getOrDefault(false)

        override suspend fun requestEndpoint(endpoint: TelecomAudioEndpoint): Boolean {
          val target = endpointsById[endpoint.id]
            ?: endpointsById.values.firstOrNull { mapCallEndpointCompatType(it.type) == endpoint.type }
            ?: return false
          return runCatching {
            this@addCall.requestEndpointChange(target) is CallControlResult.Success
          }.getOrDefault(false)
        }

        override suspend fun disconnect(causeCode: Int) {
          disconnectSignal.complete(causeCode)
        }
      }

      onSessionReady(session)

      launch {
        val causeCode = try {
          disconnectSignal.await()
        } catch (_: CancellationException) {
          DisconnectCause.LOCAL
        }
        if (!systemDisconnected.get()) {
          withContext(NonCancellable) {
            runCatching { this@addCall.disconnect(DisconnectCause(causeCode)) }
          }
        }
      }
    }
  }
}

/**
 * Coordinates Jetpack `core-telecom` system call integration for real-time voice sessions with
 * automatic silent fallback when `core-telecom` is unsupported or unavailable.
 */
internal class TelecomCallCoordinator internal constructor(
  private val scope: CoroutineScope,
  private val backend: TelecomBackend,
) {
  constructor(context: Context, scope: CoroutineScope) : this(
    scope = scope,
    backend = AndroidCoreTelecomBackend(context),
  )

  private val stateLock = Any()
  private var sessionGeneration = 0L
  private var callJob: Job? = null
  @Volatile private var activeSession: TelecomActiveSession? = null
  @Volatile private var activeCallbacks: TelecomCallCallbacks? = null

  @Volatile var isTelecomActive: Boolean = false
    private set
  @Volatile var isFallbackMode: Boolean = false
    private set
  @Volatile var isHeld: Boolean = false
    private set
  @Volatile var currentRoute: String = "system"
    private set
  @Volatile var availableEndpoints: List<TelecomAudioEndpoint> = emptyList()
    private set

  /**
   * Registers the call with Android Telecom. Returns `true` when `core-telecom` is actively
   * managing the call, or silently falls back (`false`, [isFallbackMode] = `true`) when
   * unsupported, unpermitted, or registration/setup fails so [VoiceCallForegroundService] +
   * `AudioManager` focus handling can continue seamlessly.
   */
  suspend fun startCall(
    displayName: String = DEFAULT_DISPLAY_NAME,
    addressUri: String = DEFAULT_ADDRESS_URI,
    callbacks: TelecomCallCallbacks,
    timeoutMs: Long = START_TIMEOUT_MS,
  ): Boolean {
    endCall()
    val gen = synchronized(stateLock) { ++sessionGeneration }
    if (!backend.isSupported) {
      enterFallbackMode(gen)
      return false
    }
    val registered = runCatching { backend.registerApp() }.getOrDefault(false)
    if (!registered) {
      enterFallbackMode(gen)
      return false
    }
    synchronized(stateLock) {
      if (sessionGeneration != gen) return false
      activeCallbacks = callbacks
      isHeld = false
      currentRoute = "system"
      availableEndpoints = emptyList()
    }

    val ready = CompletableDeferred<TelecomActiveSession?>()
    val backendCallbacks = object : TelecomBackendCallbacks {
      override fun onCurrentEndpointChanged(endpoint: TelecomAudioEndpoint) {
        if (!isCurrentGeneration(gen)) return
        val route = mapTelecomEndpointToRoute(endpoint.type)
        currentRoute = route
        callbacks.onAudioRouteChanged(route, endpoint.type == TelecomAudioEndpointType.SPEAKER)
      }

      override fun onAvailableEndpointsChanged(endpoints: List<TelecomAudioEndpoint>) {
        if (!isCurrentGeneration(gen)) return
        availableEndpoints = endpoints
      }

      override fun onMuteChanged(muted: Boolean) {
        if (!isCurrentGeneration(gen)) return
        callbacks.onSystemMuteChanged(muted)
      }

      override fun onSetActive() {
        if (!isCurrentGeneration(gen)) return
        isHeld = false
        callbacks.onSystemResume()
      }

      override fun onSetInactive() {
        if (!isCurrentGeneration(gen)) return
        isHeld = true
        callbacks.onSystemHold()
      }

      override fun onDisconnect(causeCode: Int) {
        if (!isCurrentGeneration(gen)) return
        clearActiveState(gen)
        callbacks.onSystemDisconnect(causeCode)
      }
    }

    val job = scope.launch {
      try {
        backend.runCall(
          displayName = displayName,
          addressUri = addressUri,
          callbacks = backendCallbacks,
          onSessionReady = { session ->
            if (isCurrentGeneration(gen)) {
              ready.complete(session)
            } else {
              launch { runCatching { session.disconnect(DisconnectCause.LOCAL) } }
            }
          },
        )
      } catch (cancelled: CancellationException) {
        ready.complete(null)
        throw cancelled
      } catch (_: Throwable) {
        ready.complete(null)
      } finally {
        clearActiveState(gen)
      }
    }
    synchronized(stateLock) {
      if (sessionGeneration == gen) callJob = job
      else job.cancel()
    }

    val session = withTimeoutOrNull(timeoutMs) { ready.await() }
    if (session == null || !isCurrentGeneration(gen)) {
      job.cancel()
      if (session != null) {
        scope.launch { runCatching { session.disconnect(DisconnectCause.LOCAL) } }
      }
      if (isCurrentGeneration(gen)) {
        enterFallbackMode(gen)
      }
      return false
    }

    val installed = synchronized(stateLock) {
      if (sessionGeneration != gen) {
        job.cancel()
        false
      } else {
        activeSession = session
        isTelecomActive = true
        isFallbackMode = false
        true
      }
    }
    if (!installed) {
      scope.launch { runCatching { session.disconnect(DisconnectCause.LOCAL) } }
      return false
    }
    return true
  }

  /** Transitions an active outgoing Telecom call to the active connected state. */
  suspend fun markConnected(): Boolean {
    val session = activeSession ?: return false
    return runCatching { session.setActive() }.getOrDefault(false)
  }

  /** Requests switching the active Telecom audio route for speaker on/off. */
  suspend fun requestSpeaker(speaker: Boolean): Boolean {
    val session = activeSession ?: return false
    if (!isTelecomActive) return false
    val target = selectTelecomEndpointForSpeaker(availableEndpoints, speaker) ?: return false
    val switched = runCatching { session.requestEndpoint(target) }.getOrDefault(false)
    if (switched) {
      val route = mapTelecomEndpointToRoute(target.type)
      currentRoute = route
    }
    return switched
  }

  /** Explicitly puts the Telecom call on hold or resumes it. */
  suspend fun setHeld(held: Boolean): Boolean {
    val session = activeSession ?: return false
    if (!isTelecomActive) return false
    val ok = runCatching {
      if (held) session.setInactive() else session.setActive()
    }.getOrDefault(false)
    if (ok) isHeld = held
    return ok
  }

  /** Ends any active Telecom call cleanly. Safe to call repeatedly or in fallback mode. */
  suspend fun endCall(causeCode: Int = DisconnectCause.LOCAL) {
    val sessionToEnd: TelecomActiveSession?
    val jobToEnd: Job?
    synchronized(stateLock) {
      sessionGeneration++
      sessionToEnd = activeSession
      activeSession = null
      jobToEnd = callJob
      callJob = null
      activeCallbacks = null
      isTelecomActive = false
      isFallbackMode = false
      isHeld = false
      currentRoute = "system"
      availableEndpoints = emptyList()
    }
    withContext(NonCancellable) {
      if (sessionToEnd != null) {
        runCatching { sessionToEnd.disconnect(causeCode) }
      }
      if (jobToEnd != null && jobToEnd.isActive) {
        withTimeoutOrNull(END_TIMEOUT_MS) { jobToEnd.join() }
        if (jobToEnd.isActive) jobToEnd.cancel()
      }
    }
  }

  private fun isCurrentGeneration(gen: Long): Boolean = synchronized(stateLock) {
    sessionGeneration == gen
  }

  private fun enterFallbackMode(expectedGen: Long) {
    synchronized(stateLock) {
      if (sessionGeneration != expectedGen) return
      activeSession = null
      isTelecomActive = false
      isFallbackMode = true
      isHeld = false
      currentRoute = "system"
      availableEndpoints = emptyList()
    }
  }

  private fun clearActiveState(gen: Long) {
    synchronized(stateLock) {
      if (sessionGeneration != gen) return
      activeSession = null
      isTelecomActive = false
      isHeld = false
    }
  }

  companion object {
    const val DEFAULT_DISPLAY_NAME = "xopc Voice"
    const val DEFAULT_ADDRESS_URI = "sip:xopc-voice@xopc.ai"
    const val START_TIMEOUT_MS = 2_000L
    const val END_TIMEOUT_MS = 1_000L
  }
}
