package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.InMemorySpaceOfflineRecordsStore
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.SpaceBundleCacheException
import ai.xopc.mobile.gateway.SpaceBundleFile
import ai.xopc.mobile.gateway.SpaceBundleManifest
import ai.xopc.mobile.gateway.SpaceMobilePinEntry
import ai.xopc.mobile.gateway.SpaceRecordConflictItem
import ai.xopc.mobile.gateway.SpaceRecordsSyncApplied
import ai.xopc.mobile.gateway.SpaceRecordsSyncResponse
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpaceVisibilitySchedule
import ai.xopc.mobile.gateway.SpacesLayout
import java.io.File
import java.security.MessageDigest
import java.util.Calendar
import java.util.TimeZone
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SpacesRuntimeTest {

  @Test
  fun scheduleResolverKeepsAdaLockedAndCapsFiveBottomTabs() {
    val tz = TimeZone.getTimeZone("Asia/Shanghai")
    // 2026-09-30 is Wednesday (weekday 3 in 0=Sun..6=Sat)
    val wedMorning = Calendar.getInstance(tz).apply {
      set(2026, Calendar.SEPTEMBER, 30, 9, 30, 0)
      set(Calendar.MILLISECOND, 0)
    }.timeInMillis

    val layout = SpacesLayout(
      desktopPins = listOf("morning-brief"),
      mobilePins = listOf(
        SpaceMobilePinEntry(slot = 0, extensionId = "morning-brief", mode = "pinned"),
        SpaceMobilePinEntry(slot = 1, extensionId = "evening-journal", mode = "scheduled"),
      ),
      replacedMobileTabs = listOf(ReplaceableMobileTab.Library, ReplaceableMobileTab.Notes),
      dynamicSlotIndex = 1,
      schedules = mapOf(
        "work-focus" to listOf(
          SpaceVisibilitySchedule(
            id = "r1",
            enabled = true,
            weekdays = listOf(1, 2, 3, 4, 5),
            startMinute = 9 * 60,
            endMinute = 12 * 60,
            timezone = "Asia/Shanghai",
          ),
        ),
        "evening-journal" to listOf(
          SpaceVisibilitySchedule(
            id = "r2",
            enabled = true,
            weekdays = listOf(0, 1, 2, 3, 4, 5, 6),
            startMinute = 21 * 60,
            endMinute = 23 * 60 + 59,
            timezone = "Asia/Shanghai",
          ),
        ),
      ),
    )

    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = layout,
      installedExtensionIds = setOf("morning-brief", "work-focus", "evening-journal"),
      attentionSpaceIds = emptySet(),
      nowMs = wedMorning,
      defaultTimeZone = tz,
    )

    assertEquals(5, resolved.visibleBottomTabs.size)
    assertEquals(MobileTab.Ada, resolved.visibleBottomTabs.first())
    assertEquals(
      listOf(
        MobileTab.Ada,
        MobileTab.Conversations,
        MobileTab.Automations,
        MobileTab.PinnedSpace("morning-brief"),
        MobileTab.PinnedSpace("work-focus"),
      ),
      resolved.visibleBottomTabs,
    )
    assertEquals(listOf(ReplaceableMobileTab.Library, ReplaceableMobileTab.Notes), resolved.relocatedCoreTabs)
    assertTrue("work-focus" in resolved.activeScheduledSpaceIds)
    assertFalse("evening-journal" in resolved.activeScheduledSpaceIds)

    val attentionResolved = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = layout,
      installedExtensionIds = setOf("morning-brief", "work-focus", "evening-journal"),
      attentionSpaceIds = setOf("evening-journal"),
      nowMs = wedMorning,
      defaultTimeZone = tz,
    )
    assertEquals(MobileTab.PinnedSpace("evening-journal"), attentionResolved.visibleBottomTabs.last())
  }

  @Test
  fun scheduleResolverMatchesCrossMidnightWindows() {
    val tz = TimeZone.getTimeZone("UTC")
    val lateNight = Calendar.getInstance(tz).apply {
      set(2026, Calendar.OCTOBER, 1, 23, 15, 0)
      set(Calendar.MILLISECOND, 0)
    }.timeInMillis
    val earlyMorning = Calendar.getInstance(tz).apply {
      set(2026, Calendar.OCTOBER, 2, 0, 45, 0)
      set(Calendar.MILLISECOND, 0)
    }.timeInMillis

    val rule = SpaceVisibilitySchedule(
      id = "night",
      enabled = true,
      weekdays = listOf(0, 1, 2, 3, 4, 5, 6),
      startMinute = 22 * 60 + 30,
      endMinute = 1 * 60 + 30,
      timezone = "UTC",
    )

    assertTrue(SpaceScheduleResolver.isRuleActive(rule, lateNight, tz))
    assertTrue(SpaceScheduleResolver.isRuleActive(rule, earlyMorning, tz))
  }

  @Test
  fun bundleCacheVerifiesSha256AndBlocksTraversal() {
    val root = File.createTempFile("xopc-space-cache-", "").apply {
      delete()
      mkdirs()
    }
    try {
      val cache = SpaceBundleCache(root)
      val html = "<html><body>Hello Space</body></html>"
      val bytes = html.toByteArray(Charsets.UTF_8)
      val digest = sha256Hex(bytes)

      val manifest = SpaceBundleManifest(
        appId = "app-1",
        extensionId = "demo-space",
        releaseId = "rel-1",
        version = 1,
        sourceHash = digest,
        entrypoint = "ui/index.html",
        permissions = listOf("records.read", "records.write"),
        etag = "\"rel-1\"",
        files = listOf(
          SpaceBundleFile(
            path = "ui/index.html",
            mimeType = "text/html; charset=utf-8",
            sha256 = digest,
            size = bytes.size,
            encoding = "utf8",
            content = html,
          ),
        ),
      )

      cache.store(manifest, scope = "gw1_dev1")
      assertTrue(cache.hasBundle("gw1_dev1", "demo-space", "rel-1"))
      assertEquals("ui/index.html", cache.readEntrypoint("gw1_dev1", "demo-space", "rel-1"))
      val asset = cache.readAsset("gw1_dev1", "demo-space", "rel-1", "ui/index.html")
      assertNotNull(asset)
      assertArrayEquals(bytes, asset!!.bytes)
      assertEquals("text/html; charset=utf-8", asset.mimeType)

      // Custom entrypoint persists across fresh SpaceBundleCache instances.
      val customManifest = manifest.copy(
        extensionId = "custom-space",
        releaseId = "rel-custom",
        entrypoint = "ui/app/entry.html",
        files = listOf(manifest.files.first().copy(path = "ui/app/entry.html")),
      )
      cache.store(customManifest, scope = "gw1_dev1")
      assertEquals("ui/app/entry.html", SpaceBundleCache(root).readEntrypoint("gw1_dev1", "custom-space", "rel-custom"))

      assertNull(cache.readAsset("gw1_dev1", "demo-space", "rel-1", "../secret.txt"))
      assertNull(cache.readAsset("gw1_dev1", "demo-space", "rel-1", "ui/../secret.txt"))
      assertNull(cache.readAsset("gw1_dev1", "demo-space", "rel-1", "etc/passwd"))

      val badManifest = manifest.copy(
        releaseId = "rel-bad",
        files = listOf(manifest.files.first().copy(sha256 = "0".repeat(64))),
      )
      try {
        cache.store(badManifest, scope = "gw1_dev1")
        fail("Expected SpaceBundleCacheException for checksum mismatch")
      } catch (_: SpaceBundleCacheException) {
        // expected
      }
      assertFalse(cache.hasBundle("gw1_dev1", "demo-space", "rel-bad"))
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun offlineRecordsStoreHandlesFifoMutationsAndConflicts() {
    val store = InMemorySpaceOfflineRecordsStore()
    val scope = "gw1_dev1"
    val ext = "habit-space"

    val first = store.enqueueUpsert(scope, ext, "habits", "h1", """{"done":true}""", "mut-1")
    val second = store.enqueueUpsert(scope, ext, "habits", "h2", """{"done":false}""", "mut-2")
    assertEquals(2, store.listRecords(scope, ext, "habits").size)
    assertEquals(listOf("mut-1", "mut-2"), store.pendingMutations(scope, ext).map { it.clientMutationId })

    val serverH1 = first.copy(version = 1)
    val serverH2Conflict = second.copy(dataJson = """{"done":true,"note":"desktop"}""", version = 3)
    store.applySyncResponse(
      scope,
      ext,
      SpaceRecordsSyncResponse(
        applied = listOf(SpaceRecordsSyncApplied("mut-1", serverH1, deduplicated = false)),
        conflicts = listOf(
          SpaceRecordConflictItem(
            clientMutationId = "mut-2",
            collection = "habits",
            recordId = "h2",
            serverRecord = serverH2Conflict,
            clientDataJson = """{"done":false}""",
            clientOp = "upsert",
          ),
        ),
        cursorMs = 100L,
      ),
    )

    assertEquals(0, store.pendingMutationCount(scope, ext))
    assertEquals(1, store.conflicts(scope, ext).size)

    val conflict = store.conflicts(scope, ext).first()
    store.resolveConflictKeepClient(scope, ext, conflict)
    assertEquals(0, store.conflicts(scope, ext).size)
    val requeued = store.pendingMutations(scope, ext)
    assertEquals(1, requeued.size)
    assertEquals(3, requeued.first().expectedVersion)
    assertEquals("""{"done":false}""", requeued.first().dataJson)
  }

  @Test
  fun navStateArbitratesPinnedSpaceVsUnpinnedSpaceDetail() {
    var nav = MobileNavSnapshot().setPinnedSpaceIds(setOf("morning-brief"))
    nav = nav.openSpace("morning-brief")
    assertEquals(MobileTab.PinnedSpace("morning-brief"), nav.selectedTab)
    assertTrue(nav.isAtRoot)

    nav = nav.openSpace("unpinned-space")
    assertEquals(MobileTab.Library, nav.selectedTab)
    assertEquals(MobileRoute.SpaceDetail("unpinned-space"), nav.topRoute)
    assertFalse(nav.isAtRoot)

    nav = nav.openSpace("morning-brief")
    assertEquals(MobileTab.PinnedSpace("morning-brief"), nav.selectedTab)
    nav = nav.setPinnedSpaceIds(emptySet())
    assertEquals(MobileTab.Ada, nav.selectedTab)
  }

  @Test
  fun injectSpaceBootstrapPlacesScriptInsideHeadBeforeAppScripts() {
    val html = "<!doctype html><html><head><title>App</title><script src=\"app.js\"></script></head><body></body></html>"
    val injected = injectSpaceBootstrapIntoHtml(html, "window.__XOPC_NATIVE_BRIDGE__={};")
    val bridgeIndex = injected.indexOf("<script>window.__XOPC_NATIVE_BRIDGE__={};</script>")
    val appScriptIndex = injected.indexOf("<script src=\"app.js\">")
    assertTrue(bridgeIndex > injected.indexOf("<head>"))
    assertTrue(bridgeIndex < appScriptIndex)

    val noHead = "<div>plain</div>"
    assertEquals("<script>boot();</script><div>plain</div>", injectSpaceBootstrapIntoHtml(noHead, "boot();"))
  }

  @Test
  fun spaceContainerHeaderOnlyExposesRefreshAndSettings() {
    val root = File(System.getProperty("user.dir") ?: ".")
    val mainDir = listOf(
      File(root, "app/src/main/java/ai/xopc/mobile/ui/main"),
      File(root, "src/main/java/ai/xopc/mobile/ui/main"),
    ).first { it.isDirectory }
    val screens = File(mainDir, "SpacesScreens.kt").readText()
    val settingsSheet = File(mainDir, "SpaceQuickSettingsSheet.kt").readText()

    assertTrue(screens.contains("""testTag("space-reload")"""))
    assertTrue(screens.contains("""testTag("space-settings")"""))
    assertTrue(screens.contains("R.drawable.action_refresh"))
    assertTrue(screens.contains("R.drawable.action_settings"))
    assertFalse(screens.contains("action_more_horizontal"))
    assertFalse(screens.contains("DropdownMenu"))
    assertTrue(screens.contains("SpaceQuickSettingsSheet("))

    assertTrue(settingsSheet.contains("微调这个应用"))
    assertTrue(settingsSheet.contains("固定到底部导航栏"))
    assertTrue(settingsSheet.contains("编辑底部导航"))
    assertTrue(settingsSheet.contains("管理全部应用"))
  }

  @Test
  fun legacyWorkbenchOrderBackfillsVacatedShortcutSlots() {
    val layout = SpacesLayout(
      desktopPins = listOf("local-water"),
      mobilePins = emptyList(),
      replacedMobileTabs = listOf(ReplaceableMobileTab.Conversations, ReplaceableMobileTab.Notes, ReplaceableMobileTab.Automations, ReplaceableMobileTab.Library),
      mobileTabOrder = listOf("workbench", "more"),
      schedules = emptyMap(),
      updatedAtMs = 42L,
    )
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = layout,
      installedExtensionIds = setOf("local-water"),
      preferFourCoreTabs = true,
    )
    assertEquals(listOf(ReplaceableMobileTab.Conversations, ReplaceableMobileTab.Notes, ReplaceableMobileTab.Automations), resolved.relocatedCoreTabs)
    assertEquals(listOf(MobileTab.Library, MobileTab.Ada, MobileTab.More), resolved.visibleBottomTabs)
  }

  @Test
  fun extensionNavigationValidatorAllowsExpectedRoutesAndBlocksUnsafeTargets() {
    assertEquals("/tasks?task=t-1", validateExtensionNavigationPath("meeting-notes", "/tasks?task=t-1"))
    assertEquals("/apps/meeting-notes/detail", validateExtensionNavigationPath("meeting-notes", "apps/meeting-notes/detail"))
    assertEquals("", validateExtensionNavigationPath("meeting-notes", "   "))
    assertNull(validateExtensionNavigationPath("meeting-notes", "https://evil.example/phish"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "javascript:alert(1)"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "//evil.example"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "/tasks/../settings"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "/tasks/%2e%2e/settings"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "/tasks\\secret"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "/tasks\n/evil"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "/settings"))
    assertNull(validateExtensionNavigationPath("meeting-notes", "/apps/other-app"))
  }

  @Test
  fun businessArrivalStoreMatchesAccountAndExtensionAndExpires() {
    SpaceBusinessArrivalStore.clear()
    SpaceBusinessArrivalStore.record("acct-1", "invoice-tracker", "rec-42", nowMs = 1_000L)
    assertNull(SpaceBusinessArrivalStore.consume("acct-2", "invoice-tracker", nowMs = 2_000L))
    assertNull(SpaceBusinessArrivalStore.consume("acct-1", "timesheet", nowMs = 2_000L))
    assertEquals("rec-42", SpaceBusinessArrivalStore.consume("acct-1", "invoice-tracker", nowMs = 2_000L))
    assertNull(SpaceBusinessArrivalStore.consume("acct-1", "invoice-tracker", nowMs = 2_000L))

    SpaceBusinessArrivalStore.record("acct-1", "invoice-tracker", "rec-99", nowMs = 1_000L)
    assertNull(SpaceBusinessArrivalStore.consume("acct-1", "invoice-tracker", nowMs = 62_000L))
  }

  private fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
