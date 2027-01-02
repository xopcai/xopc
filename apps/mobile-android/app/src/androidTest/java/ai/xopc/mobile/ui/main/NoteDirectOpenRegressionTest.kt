package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AndroidSecureStore
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationReference
import ai.xopc.mobile.gateway.DeviceIdentity
import ai.xopc.mobile.gateway.GatewayHttp
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewayRoute
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.XopcLinkTransport
import ai.xopc.mobile.theme.XopcTheme
import android.app.Application
import android.content.Context
import androidx.activity.ComponentActivity
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class NoteDirectOpenRegressionTest {
  @get:Rule val composeTestRule = createAndroidComposeRule<ComponentActivity>()

  private val gwAlphaId = "11111111-1111-4111-8111-111111111111"
  private val gwBetaId = "22222222-2222-4222-8222-222222222222"
  private val alphaOrigin = "https://gw-alpha.fixture.invalid"
  private val betaOrigin = "https://gw-beta.fixture.invalid"

  private fun seedStore(
    app: Context,
    suffix: String,
    profiles: List<GatewayProfile>,
    activeGatewayId: String,
  ): AndroidSecureStore {
    val store = AndroidSecureStore(app, "note_direct_open_$suffix", "xopc.test.note.direct.$suffix")
    val profilesJson = JSONArray()
    val expiresAt = (System.currentTimeMillis() + 3_600_000L).toString()
    for (p in profiles) {
      val routes = JSONArray()
      p.routes.forEach { route ->
        routes.put(JSONObject().put("id", route.id).put("kind", route.kind).put("url", route.url))
      }
      profilesJson.put(
        JSONObject()
          .put("gatewayId", p.gatewayId)
          .put("name", p.name)
          .put("gatewayPublicKey", p.gatewayPublicKey)
          .put("deviceId", p.deviceId)
          .put("activeRouteId", p.activeRouteId)
          .put("kind", p.kind)
          .put("routes", routes),
      )
      store.write("access.${p.gatewayId}", "fixture-token-${p.gatewayId}")
      store.write("access-exp.${p.gatewayId}", expiresAt)
    }
    store.write(
      "gateway-catalog",
      JSONObject()
        .put("activeGatewayId", activeGatewayId)
        .put("profiles", profilesJson)
        .toString(),
    )
    return store
  }

  private fun profile(id: String, name: String, origin: String) = GatewayProfile(
    gatewayId = id,
    name = name,
    gatewayPublicKey = "",
    deviceId = "device-fixture",
    routes = listOf(GatewayRoute("cloud-1", "cloud", origin)),
    activeRouteId = "cloud-1",
    kind = GatewayProfile.KIND_CLOUD,
  )

  private fun noteDetailJson(id: String, title: String, markdown: String, version: Long = 3L): String =
    JSONObject().put(
      "note",
      JSONObject()
        .put("id", id)
        .put("title", title)
        .put("markdown", markdown)
        .put("kind", "thought")
        .put("status", "inbox")
        .put("createdAt", 1_000L)
        .put("updatedAt", 2_000L)
        .put("pinned", false)
        .put("tags", JSONArray().put("fixture"))
        .put("remoteVersion", version),
    ).toString()

  private fun noteListJson(id: String, title: String, snippet: String): String =
    JSONObject()
      .put(
        "items",
        JSONArray().put(
          JSONObject()
            .put("id", id)
            .put("title", title)
            .put("snippet", snippet)
            .put("kind", "thought")
            .put("status", "inbox")
            .put("createdAt", 1_000L)
            .put("updatedAt", 2_000L)
            .put("pinned", false)
            .put("tags", JSONArray().put("fixture")),
        ),
      )
      .put("total", 1)
      .put("hasMore", false)
      .toString()

  private fun createViewModel(
    http: GatewayHttp,
    profiles: List<GatewayProfile>,
    activeGatewayId: String,
  ): Triple<GatewayViewModel, ViewModelStore, () -> Unit> {
    val app = ApplicationProvider.getApplicationContext<Application>()
    val suffix = UUID.randomUUID().toString().replace("-", "").take(12)
    val store = seedStore(app, suffix, profiles, activeGatewayId)
    val session = GatewaySession(
      context = app,
      http = http,
      identity = DeviceIdentity("xopc.test.note.direct.dev.$suffix"),
      store = store,
      linkTransport = XopcLinkTransport(app, store),
      registerAsPrimary = false,
    )
    checkNotNull(session.restore())
    val vm = GatewayViewModel(app, session)
    val owner = ViewModelStore()
    owner.put("vm", vm)
    val active = profiles.first { it.gatewayId == activeGatewayId }
    vm.mutableState.value = ConnectionUiState(
      profile = active,
      gatewayProfiles = profiles,
      restoring = false,
      notes = NotesUiState(),
    )
    val cleanup: () -> Unit = {
      owner.clear()
      app.getSharedPreferences("note_direct_open_$suffix", Context.MODE_PRIVATE).edit().clear().commit()
    }
    return Triple(vm, owner, cleanup)
  }

  @Test
  fun directChatNoteLinkShowsLoadingThenBodyWithoutVisitingNotesList() {
    val started = CountDownLatch(1)
    val release = CountDownLatch(1)
    val detailRequests = AtomicInteger(0)
    val fakeHttp = object : GatewayHttp {
      override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
        when {
          path == "/api/notes/note-direct-1" && method == "GET" -> {
            detailRequests.incrementAndGet()
            started.countDown()
            assertTrue("Timed out waiting to release slow note request", release.await(10, TimeUnit.SECONDS))
            noteDetailJson("note-direct-1", "Direct Fixture", "# Direct Fixture\nSanitized direct body.")
          }
          else -> "{}"
        }
    }
    val alpha = profile(gwAlphaId, "Alpha", alphaOrigin)
    val (vm, _, cleanup) = createViewModel(fakeHttp, listOf(alpha), gwAlphaId)
    try {
      val convId = "11111111-2222-3333-4444-555555555555"
      val msg = ConversationMessage(
        id = "msg-1",
        role = "user",
        text = "Open attached fixture note",
        hasNonTextContent = true,
        references = listOf(ConversationReference("note", "note-direct-1", "3", "Direct Fixture")),
      )
      vm.mutableState.update {
        it.copy(
          selectedConversationId = convId,
          messages = listOf(msg),
          notes = NotesUiState(),
        )
      }
      assertNull(vm.state.value.notes.gatewayId)

      composeTestRule.setContent {
        val connection by vm.state.collectAsState()
        XopcTheme {
          MainContent(
            selectedTab = HomeTab.Assistant,
            onSelectTab = {},
            connection = connection,
            onOpenNote = vm::openNote,
            onLoadNotes = vm::loadNotes,
          )
        }
      }

      composeTestRule.onNodeWithTag("message-reference-note-note-direct-1").performClick()
      assertTrue("Expected /api/notes/note-direct-1 to start", started.await(5, TimeUnit.SECONDS))

      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-loading").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithTag("notes-back").assertIsDisplayed()
      composeTestRule.onNodeWithTag("note-detail-loading").assertIsDisplayed()
      assertEquals(gwAlphaId, vm.state.value.notes.gatewayId)

      release.countDown()
      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-body").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithText("Sanitized direct body.", substring = true).assertExists()
      composeTestRule.onNodeWithTag("note-detail-loading").assertDoesNotExist()
      assertEquals(1, detailRequests.get())
    } finally {
      release.countDown()
      composeTestRule.runOnIdle { cleanup() }
    }
  }

  @Test
  fun directChatNoteLinkShowsErrorAndRecoversOnRetryWithoutVisitingNotesList() {
    val shouldFail = AtomicBoolean(true)
    val retryStarted = CountDownLatch(1)
    val retryRelease = CountDownLatch(1)
    val detailRequests = AtomicInteger(0)
    val fakeHttp = object : GatewayHttp {
      override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
        when {
          path == "/api/notes/note-retry-1" && method == "GET" -> {
            detailRequests.incrementAndGet()
            if (shouldFail.get()) {
              throw GatewayHttpException(500, """{"error":"fixture_failure"}""")
            }
            retryStarted.countDown()
            assertTrue("Timed out waiting to release retry request", retryRelease.await(10, TimeUnit.SECONDS))
            noteDetailJson("note-retry-1", "Retry Fixture", "# Retry Fixture\nRecovered after retry.")
          }
          else -> "{}"
        }
    }
    val alpha = profile(gwAlphaId, "Alpha", alphaOrigin)
    val (vm, _, cleanup) = createViewModel(fakeHttp, listOf(alpha), gwAlphaId)
    try {
      val convId = "11111111-2222-3333-4444-666666666666"
      val msg = ConversationMessage(
        id = "msg-retry-1",
        role = "user",
        text = "Open failing fixture note",
        hasNonTextContent = true,
        references = listOf(ConversationReference("note", "note-retry-1", "1", "Retry Fixture")),
      )
      vm.mutableState.update {
        it.copy(
          selectedConversationId = convId,
          messages = listOf(msg),
          notes = NotesUiState(),
        )
      }
      assertNull(vm.state.value.notes.gatewayId)

      composeTestRule.setContent {
        val connection by vm.state.collectAsState()
        XopcTheme {
          MainContent(
            selectedTab = HomeTab.Assistant,
            onSelectTab = {},
            connection = connection,
            onOpenNote = vm::openNote,
            onLoadNotes = vm::loadNotes,
          )
        }
      }

      composeTestRule.onNodeWithTag("message-reference-note-note-retry-1").performClick()
      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-retry").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithTag("note-detail-retry").assertIsDisplayed()
      composeTestRule.onNodeWithTag("note-detail-body").assertDoesNotExist()
      assertEquals(gwAlphaId, vm.state.value.notes.gatewayId)

      shouldFail.set(false)
      composeTestRule.onNodeWithTag("note-detail-retry").performClick()
      assertTrue("Expected retry request to start", retryStarted.await(5, TimeUnit.SECONDS))
      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-loading").fetchSemanticsNodes().isNotEmpty()
      }

      retryRelease.countDown()
      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-body").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithText("Recovered after retry.", substring = true).assertExists()
      composeTestRule.onNodeWithTag("note-detail-retry").assertDoesNotExist()
      assertEquals(2, detailRequests.get())
    } finally {
      retryRelease.countDown()
      composeTestRule.runOnIdle { cleanup() }
    }
  }

  @Test
  fun normalOpenAfterVisitingNotesListDoesNotRegress() {
    val fakeHttp = object : GatewayHttp {
      override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
        when {
          path.startsWith("/api/notes?") && method == "GET" ->
            noteListJson("note-list-1", "Listed Note", "List preview")
          path == "/api/notes/note-list-1" && method == "GET" ->
            noteDetailJson("note-list-1", "Listed Note", "# Listed Note\nBody opened from list.")
          else -> "{}"
        }
    }
    val alpha = profile(gwAlphaId, "Alpha", alphaOrigin)
    val (vm, _, cleanup) = createViewModel(fakeHttp, listOf(alpha), gwAlphaId)
    try {
      composeTestRule.setContent {
        val connection by vm.state.collectAsState()
        XopcTheme {
          MainContent(
            selectedTab = HomeTab.Notes,
            onSelectTab = {},
            connection = connection,
            onLoadNotes = vm::loadNotes,
            onOpenNote = vm::openNote,
          )
        }
      }

      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-note-list-1").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithTag("note-note-list-1").performClick()
      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-body").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithText("Body opened from list.", substring = true).assertExists()
      composeTestRule.onNodeWithTag("notes-back").performClick()
      composeTestRule.onNodeWithTag("note-note-list-1").assertExists()
    } finally {
      composeTestRule.runOnIdle { cleanup() }
    }
  }

  @Test
  fun rapidNoteSwitchClearsOldDetailAndIgnoresStaleResponses(): Unit = runBlocking {
    val noteAStarted = CountDownLatch(1)
    val noteARelease = CountDownLatch(1)
    val noteBStarted = CountDownLatch(1)
    val noteBRelease = CountDownLatch(1)
    val noteCStarted = CountDownLatch(1)
    val noteCRelease = CountDownLatch(1)
    val fakeHttp = object : GatewayHttp {
      override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
        when {
          path == "/api/notes/note-loaded-0" && method == "GET" ->
            noteDetailJson("note-loaded-0", "Loaded Zero", "Old loaded body")
          path == "/api/notes/note-slow-a" && method == "GET" -> {
            noteAStarted.countDown()
            try {
              noteARelease.await(10, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
              noteARelease.await(10, TimeUnit.SECONDS)
            }
            noteDetailJson("note-slow-a", "Slow A", "Stale body A")
          }
          path == "/api/notes/note-slow-fail-c" && method == "GET" -> {
            noteCStarted.countDown()
            try {
              noteCRelease.await(10, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
              noteCRelease.await(10, TimeUnit.SECONDS)
            }
            throw GatewayHttpException(500, """{"error":"stale_failure"}""")
          }
          path == "/api/notes/note-fast-b" && method == "GET" -> {
            noteBStarted.countDown()
            assertTrue(noteBRelease.await(10, TimeUnit.SECONDS))
            noteDetailJson("note-fast-b", "Fast B", "Fresh body B")
          }
          else -> "{}"
        }
    }
    val alpha = profile(gwAlphaId, "Alpha", alphaOrigin)
    val (vm, _, cleanup) = createViewModel(fakeHttp, listOf(alpha), gwAlphaId)
    try {
      // Load an initial note first so we also prove switching clears an already-loaded detail immediately.
      withContext(Dispatchers.Main) { vm.openNote("note-loaded-0") }
      withTimeout(5_000) {
        vm.state.first { it.notes.detail?.id == "note-loaded-0" && !it.notes.detailLoading }
      }
      assertEquals("Old loaded body", vm.state.value.notes.detail?.markdown)

      withContext(Dispatchers.Main) { vm.openNote("note-slow-a") }
      assertTrue(noteAStarted.await(5, TimeUnit.SECONDS))
      assertEquals(gwAlphaId, vm.state.value.notes.gatewayId)
      assertEquals("note-slow-a", vm.state.value.notes.selectedId)
      assertNull(vm.state.value.notes.detail)
      assertTrue(vm.state.value.notes.detailLoading)

      withContext(Dispatchers.Main) { vm.openNote("note-slow-fail-c") }
      assertTrue(noteCStarted.await(5, TimeUnit.SECONDS))
      assertEquals("note-slow-fail-c", vm.state.value.notes.selectedId)
      assertNull(vm.state.value.notes.detail)

      withContext(Dispatchers.Main) { vm.openNote("note-fast-b") }
      assertTrue(noteBStarted.await(5, TimeUnit.SECONDS))
      assertEquals("note-fast-b", vm.state.value.notes.selectedId)
      assertNull(vm.state.value.notes.detail)
      assertTrue(vm.state.value.notes.detailLoading)

      noteBRelease.countDown()
      withTimeout(5_000) {
        vm.state.first { it.notes.detail?.id == "note-fast-b" && !it.notes.detailLoading }
      }
      assertEquals("Fresh body B", vm.state.value.notes.detail?.markdown)

      // Release both stale success (A) and stale failure (C) after B has settled.
      noteARelease.countDown()
      noteCRelease.countDown()
      Thread.sleep(250)
      assertEquals("note-fast-b", vm.state.value.notes.selectedId)
      assertEquals("note-fast-b", vm.state.value.notes.detail?.id)
      assertEquals("Fresh body B", vm.state.value.notes.detail?.markdown)
      assertFalse(vm.state.value.notes.detailLoading)
      assertFalse(vm.state.value.notes.detailError)
    } finally {
      noteARelease.countDown()
      noteBRelease.countDown()
      noteCRelease.countDown()
      withContext(Dispatchers.Main) { cleanup() }
    }
  }

  @Test
  fun gatewaySwitchHidesOldDetailAndIgnoresStaleGatewayResponse() {
    val alphaSlowStarted = CountDownLatch(1)
    val alphaSlowRelease = CountDownLatch(1)
    val lastOrigin = AtomicReference("")
    val fakeHttp = object : GatewayHttp {
      override fun request(origin: String, path: String, method: String, body: String, bearer: String): String {
        lastOrigin.set(origin)
        return when {
          origin == alphaOrigin && path == "/api/notes/note-gw-1" && method == "GET" ->
            noteDetailJson("note-gw-1", "Alpha Loaded", "Alpha visible body")
          origin == alphaOrigin && path == "/api/notes/note-gw-slow" && method == "GET" -> {
            alphaSlowStarted.countDown()
            try {
              alphaSlowRelease.await(10, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
              alphaSlowRelease.await(10, TimeUnit.SECONDS)
            }
            noteDetailJson("note-gw-slow", "Alpha Late", "Alpha late stale body")
          }
          origin == betaOrigin && path == "/api/notes/note-gw-1" && method == "GET" ->
            noteDetailJson("note-gw-1", "Beta Note", "Beta gateway body")
          else -> "{}"
        }
      }
    }
    val alpha = profile(gwAlphaId, "Alpha", alphaOrigin)
    val beta = profile(gwBetaId, "Beta", betaOrigin)
    val (vm, _, cleanup) = createViewModel(fakeHttp, listOf(alpha, beta), gwAlphaId)
    try {
      val convId = "11111111-2222-3333-4444-777777777777"
      val msg = ConversationMessage(
        id = "msg-gw-1",
        role = "user",
        text = "Open alpha fixture note",
        hasNonTextContent = true,
        references = listOf(ConversationReference("note", "note-gw-1", "3", "Alpha Loaded")),
      )
      vm.mutableState.update {
        it.copy(selectedConversationId = convId, messages = listOf(msg), notes = NotesUiState())
      }

      composeTestRule.setContent {
        val connection by vm.state.collectAsState()
        XopcTheme {
          MainContent(
            selectedTab = HomeTab.Assistant,
            onSelectTab = {},
            connection = connection,
            onOpenNote = vm::openNote,
            onLoadNotes = vm::loadNotes,
          )
        }
      }

      composeTestRule.onNodeWithTag("message-reference-note-note-gw-1").performClick()
      composeTestRule.waitUntil(5_000) {
        composeTestRule.onAllNodesWithTag("note-detail-body").fetchSemanticsNodes().isNotEmpty()
      }
      composeTestRule.onNodeWithText("Alpha visible body", substring = true).assertExists()

      // Start a slow Alpha request, then switch Gateway to Beta before it completes.
      composeTestRule.runOnIdle { vm.openNote("note-gw-slow") }
      assertTrue(alphaSlowStarted.await(5, TimeUnit.SECONDS))

      composeTestRule.runOnIdle {
        vm.noteDetailRevision++
        vm.mutableState.value = ConnectionUiState(
          profile = beta,
          gatewayProfiles = listOf(alpha, beta),
          gatewayChange = GatewayChange.Switch,
          restoring = false,
          notes = NotesUiState(),
        )
      }
      composeTestRule.waitForIdle()
      composeTestRule.onNodeWithText("Alpha visible body", substring = true).assertDoesNotExist()
      composeTestRule.onNodeWithTag("note-detail-body").assertDoesNotExist()

      // Release Alpha's late response and verify it cannot overwrite Beta's state or UI.
      alphaSlowRelease.countDown()
      Thread.sleep(250)
      composeTestRule.waitForIdle()
      assertEquals(gwBetaId, vm.state.value.profile?.gatewayId)
      assertNull(vm.state.value.notes.detail)
      assertNull(vm.state.value.notes.selectedId)
      assertFalse(vm.state.value.notes.detailError)
      composeTestRule.onNodeWithText("Alpha late stale body", substring = true).assertDoesNotExist()
    } finally {
      alphaSlowRelease.countDown()
      composeTestRule.runOnIdle { cleanup() }
    }
  }
}
