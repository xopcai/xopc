package ai.xopc.mobile.ui.main

import android.telecom.DisconnectCause
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TelecomCallCoordinatorTest {

  private val earpiece = TelecomAudioEndpoint("ep-ear", "Phone Earpiece", TelecomAudioEndpointType.EARPIECE)
  private val speaker = TelecomAudioEndpoint("ep-spk", "Speaker", TelecomAudioEndpointType.SPEAKER)
  private val wired = TelecomAudioEndpoint("ep-wired", "Wired Headset", TelecomAudioEndpointType.WIRED_HEADSET)
  private val bluetooth = TelecomAudioEndpoint("ep-bt", "AirPods Pro", TelecomAudioEndpointType.BLUETOOTH)

  @Test
  fun mapsEndpointsToRouteNamesAndSelectsPreferredSpeakerTargets() {
    assertEquals("bluetooth", mapTelecomEndpointToRoute(TelecomAudioEndpointType.BLUETOOTH))
    assertEquals("headset", mapTelecomEndpointToRoute(TelecomAudioEndpointType.WIRED_HEADSET))
    assertEquals("speaker", mapTelecomEndpointToRoute(TelecomAudioEndpointType.SPEAKER))
    assertEquals("earpiece", mapTelecomEndpointToRoute(TelecomAudioEndpointType.EARPIECE))
    assertEquals("system", mapTelecomEndpointToRoute(TelecomAudioEndpointType.STREAMING))
    assertEquals("system", mapTelecomEndpointToRoute(TelecomAudioEndpointType.UNKNOWN))

    val all = listOf(earpiece, wired, speaker, bluetooth)
    assertEquals(speaker, selectTelecomEndpointForSpeaker(all, speaker = true))
    assertEquals(bluetooth, selectTelecomEndpointForSpeaker(all, speaker = false))
    assertEquals(wired, selectTelecomEndpointForSpeaker(listOf(earpiece, wired, speaker), speaker = false))
    assertEquals(earpiece, selectTelecomEndpointForSpeaker(listOf(earpiece, speaker), speaker = false))
    assertNull(selectTelecomEndpointForSpeaker(emptyList(), speaker = true))
  }

  @Test
  fun fullLifecycleSupportsRouteSwitchingHoldResumeMuteAndSystemDisconnect() = runBlocking {
    val backend = FakeTelecomBackend()
    val coordinator = TelecomCallCoordinator(scope = this, backend = backend)

    val routes = CopyOnWriteArrayList<Pair<String, Boolean>>()
    val mutes = CopyOnWriteArrayList<Boolean>()
    val holdCount = AtomicInteger(0)
    val resumeCount = AtomicInteger(0)
    val disconnectCause = AtomicInteger(-1)

    val started = coordinator.startCall(
      displayName = "xopc Voice",
      callbacks = object : TelecomCallCallbacks {
        override fun onAudioRouteChanged(route: String, isSpeaker: Boolean) {
          routes.add(route to isSpeaker)
        }

        override fun onSystemMuteChanged(muted: Boolean) {
          mutes.add(muted)
        }

        override fun onSystemHold() {
          holdCount.incrementAndGet()
        }

        override fun onSystemResume() {
          resumeCount.incrementAndGet()
        }

        override fun onSystemDisconnect(causeCode: Int) {
          disconnectCause.set(causeCode)
        }
      },
    )

    assertTrue(started)
    assertTrue(coordinator.isTelecomActive)
    assertFalse(coordinator.isFallbackMode)
    assertEquals(1, backend.registerCount.get())

    assertTrue(coordinator.markConnected())
    assertEquals(1, backend.session.setActiveCount.get())

    // Simulate system audio endpoints and route change notifications.
    val cb = checkNotNull(backend.callbacks)
    cb.onAvailableEndpointsChanged(listOf(earpiece, speaker, bluetooth))
    cb.onCurrentEndpointChanged(bluetooth)
    assertEquals("bluetooth", coordinator.currentRoute)
    assertEquals(listOf("bluetooth" to false), routes)

    // Switch to speaker -> requests speaker endpoint via Telecom.
    assertTrue(coordinator.requestSpeaker(true))
    assertEquals(speaker, backend.session.lastRequestedEndpoint)
    assertEquals("speaker", coordinator.currentRoute)

    // Switch off speaker -> prefers Bluetooth over earpiece.
    assertTrue(coordinator.requestSpeaker(false))
    assertEquals(bluetooth, backend.session.lastRequestedEndpoint)
    assertEquals("bluetooth", coordinator.currentRoute)

    // Cellular call interruption: Telecom triggers Hold (onSetInactive) then Resume (onSetActive).
    cb.onSetInactive()
    assertTrue(coordinator.isHeld)
    assertEquals(1, holdCount.get())

    cb.onSetActive()
    assertFalse(coordinator.isHeld)
    assertEquals(1, resumeCount.get())

    // Bluetooth headset or system chip mute synchronization.
    cb.onMuteChanged(true)
    cb.onMuteChanged(false)
    assertEquals(listOf(true, false), mutes)

    // System hangup via Bluetooth/CarPlay/Ongoing Call Chip.
    cb.onDisconnect(DisconnectCause.REMOTE)
    assertEquals(DisconnectCause.REMOTE, disconnectCause.get())
    assertFalse(coordinator.isTelecomActive)

    // Idempotent cleanup after system disconnect.
    coordinator.endCall()
    coordinator.endCall()
    assertFalse(coordinator.isTelecomActive)
  }

  @Test
  fun fallsBackSilentlyWhenUnsupportedOrRegistrationFails() = runBlocking {
    val unsupported = TelecomCallCoordinator(
      scope = this,
      backend = FakeTelecomBackend(supported = false),
    )
    assertFalse(unsupported.startCall(callbacks = object : TelecomCallCallbacks {}))
    assertFalse(unsupported.isTelecomActive)
    assertTrue(unsupported.isFallbackMode)
    assertFalse(unsupported.requestSpeaker(true))
    assertFalse(unsupported.markConnected())
    unsupported.endCall()

    val throwingRegister = TelecomCallCoordinator(
      scope = this,
      backend = FakeTelecomBackend(registerResult = null),
    )
    assertFalse(throwingRegister.startCall(callbacks = object : TelecomCallCallbacks {}))
    assertFalse(throwingRegister.isTelecomActive)
    assertTrue(throwingRegister.isFallbackMode)
    throwingRegister.endCall()
  }

  @Test
  fun fallsBackSilentlyWhenAddCallThrowsOrTimesOut() = runBlocking {
    val failingAdd = TelecomCallCoordinator(
      scope = this,
      backend = FakeTelecomBackend(failRunCall = true),
    )
    assertFalse(failingAdd.startCall(callbacks = object : TelecomCallCallbacks {}))
    assertFalse(failingAdd.isTelecomActive)
    assertTrue(failingAdd.isFallbackMode)
    failingAdd.endCall()

    val stalledAdd = TelecomCallCoordinator(
      scope = this,
      backend = FakeTelecomBackend(stallRunCall = true),
    )
    assertFalse(stalledAdd.startCall(callbacks = object : TelecomCallCallbacks {}, timeoutMs = 40L))
    assertFalse(stalledAdd.isTelecomActive)
    assertTrue(stalledAdd.isFallbackMode)
    stalledAdd.endCall()
  }

  @Test
  fun endCallDisconnectsTelecomSessionCleanlyAndIgnoresStaleCallbacks() = runBlocking {
    val backend = FakeTelecomBackend()
    val coordinator = TelecomCallCoordinator(scope = this, backend = backend)
    val holdCount = AtomicInteger(0)

    assertTrue(
      coordinator.startCall(
        callbacks = object : TelecomCallCallbacks {
          override fun onSystemHold() {
            holdCount.incrementAndGet()
          }
        },
      ),
    )
    val staleCallbacks = checkNotNull(backend.callbacks)
    coordinator.endCall(DisconnectCause.LOCAL)

    assertTrue(backend.session.disconnected.get())
    assertEquals(DisconnectCause.LOCAL, backend.session.disconnectCause.get())
    assertFalse(coordinator.isTelecomActive)

    // Late Telecom callback from the previous generation must be ignored.
    staleCallbacks.onSetInactive()
    assertEquals(0, holdCount.get())
    assertFalse(coordinator.isHeld)
  }

  @Test
  fun staleStartCallTimeoutDoesNotClobberNewerActiveSession() = runBlocking {
    val firstRunStarted = CompletableDeferred<Unit>()
    val firstSession = FakeTelecomSession()
    val secondSession = FakeTelecomSession()
    val callCount = AtomicInteger(0)
    val backend = object : TelecomBackend {
      override val isSupported: Boolean = true
      override fun registerApp(): Boolean = true
      override suspend fun runCall(
        displayName: String,
        addressUri: String,
        callbacks: TelecomBackendCallbacks,
        onSessionReady: (TelecomActiveSession) -> Unit,
      ) {
        val index = callCount.incrementAndGet()
        if (index == 1) {
          firstRunStarted.complete(Unit)
          // Stall Call 1 until its timeout fires.
          CompletableDeferred<Unit>().await()
        } else {
          onSessionReady(secondSession)
          secondSession.release.await()
        }
      }
    }

    val coordinator = TelecomCallCoordinator(scope = this, backend = backend)
    val firstStart = async {
      coordinator.startCall(
        callbacks = object : TelecomCallCallbacks {},
        timeoutMs = 120L,
      )
    }
    firstRunStarted.await()

    // Supersede Call 1 with Call 2 before Call 1 times out.
    val secondStarted = coordinator.startCall(
      callbacks = object : TelecomCallCallbacks {},
      timeoutMs = 500L,
    )
    assertTrue(secondStarted)
    assertTrue(coordinator.isTelecomActive)
    assertFalse(coordinator.isFallbackMode)

    // Wait for stale Call 1 to finish timing out; it must NOT enter fallback mode or clear Call 2.
    assertFalse(firstStart.await())
    assertTrue(coordinator.isTelecomActive)
    assertFalse(coordinator.isFallbackMode)
    assertTrue(coordinator.markConnected())
    assertEquals(1, secondSession.setActiveCount.get())
    assertEquals(0, firstSession.setActiveCount.get())

    coordinator.endCall()
    assertFalse(coordinator.isTelecomActive)
    assertFalse(coordinator.isFallbackMode)
  }

  private class FakeTelecomSession : TelecomActiveSession {
    val setActiveCount = AtomicInteger(0)
    val setInactiveCount = AtomicInteger(0)
    val disconnected = AtomicBoolean(false)
    val disconnectCause = AtomicInteger(-1)
    @Volatile var lastRequestedEndpoint: TelecomAudioEndpoint? = null
    val release = CompletableDeferred<Unit>()

    override suspend fun setActive(): Boolean {
      setActiveCount.incrementAndGet()
      return true
    }

    override suspend fun setInactive(): Boolean {
      setInactiveCount.incrementAndGet()
      return true
    }

    override suspend fun requestEndpoint(endpoint: TelecomAudioEndpoint): Boolean {
      lastRequestedEndpoint = endpoint
      return true
    }

    override suspend fun disconnect(causeCode: Int) {
      disconnected.set(true)
      disconnectCause.set(causeCode)
      release.complete(Unit)
    }
  }

  private class FakeTelecomBackend(
    private val supported: Boolean = true,
    private val registerResult: Boolean? = true,
    private val failRunCall: Boolean = false,
    private val stallRunCall: Boolean = false,
  ) : TelecomBackend {
    val registerCount = AtomicInteger(0)
    val session = FakeTelecomSession()
    @Volatile var callbacks: TelecomBackendCallbacks? = null

    override val isSupported: Boolean get() = supported

    override fun registerApp(): Boolean {
      registerCount.incrementAndGet()
      return registerResult ?: throw SecurityException("MANAGE_OWN_CALLS denied")
    }

    override suspend fun runCall(
      displayName: String,
      addressUri: String,
      callbacks: TelecomBackendCallbacks,
      onSessionReady: (TelecomActiveSession) -> Unit,
    ) {
      this.callbacks = callbacks
      if (failRunCall) throw IllegalStateException("Telecom unavailable")
      if (stallRunCall) {
        CompletableDeferred<Unit>().await()
        return
      }
      onSessionReady(session)
      session.release.await()
    }
  }
}
