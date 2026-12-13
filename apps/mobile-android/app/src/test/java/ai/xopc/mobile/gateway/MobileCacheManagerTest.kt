package ai.xopc.mobile.gateway

import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class MobileCacheManagerTest {
  private lateinit var tempRoot: File
  private lateinit var cacheDir: File
  private lateinit var filesDir: File
  private lateinit var webViewCacheDir: File
  private lateinit var webViewCodeCacheDir: File

  private val fixedNow = 1_800_000_000_000L

  @Before
  fun setUp() {
    tempRoot = Files.createTempDirectory("xopc-cache-test-").toFile()
    cacheDir = File(tempRoot, "cache").apply { mkdirs() }
    filesDir = File(tempRoot, "files").apply { mkdirs() }
    webViewCacheDir = File(tempRoot, "app_webview/Default/Cache").apply { mkdirs() }
    webViewCodeCacheDir = File(tempRoot, "app_webview/Default/Code Cache").apply { mkdirs() }
  }

  @After
  fun tearDown() {
    tempRoot.deleteRecursively()
  }

  @Test
  fun formatCacheBytesFollowsSiDecimalSpec() {
    assertEquals("0 B", formatCacheBytes(-10L))
    assertEquals("0 B", formatCacheBytes(0L))
    assertEquals("< 1 KB", formatCacheBytes(1L))
    assertEquals("< 1 KB", formatCacheBytes(312L))
    assertEquals("< 1 KB", formatCacheBytes(999L))
    assertEquals("1 KB", formatCacheBytes(1_000L))
    assertEquals("420 KB", formatCacheBytes(420_000L))
    assertEquals("999 KB", formatCacheBytes(999_999L))
    assertEquals("1.0 MB", formatCacheBytes(1_000_000L))
    assertEquals("42.6 MB", formatCacheBytes(42_600_000L))
    assertEquals("1.0 GB", formatCacheBytes(999_950_000L))
    assertEquals("1.2 GB", formatCacheBytes(1_200_000_000L))
  }

  @Test
  fun clearAllPreservesProtectedFilesAndStores() = runTest {
    val realArtifact = writeAgedFile(File(filesDir, "xopc-artifacts/report.pdf"), ByteArray(2048) { 1 }, ageMs = 60_000L)
    val nestedArtifact = writeAgedFile(File(filesDir, "xopc-artifacts/docs/spec.txt"), "important".toByteArray(), ageMs = 60_000L)
    val stagingArtifact = writeAgedFile(File(filesDir, "xopc-artifacts/.xopc-artifact-abc.tmp"), ByteArray(512) { 2 }, ageMs = 60_000L)
    val externalIntake = writeAgedFile(File(filesDir, "external-intake/shared.pdf"), ByteArray(1024) { 3 }, ageMs = 60_000L)
    val spaceRecordsDb = writeAgedFile(File(filesDir, "xopc_space_records_main.db"), ByteArray(4096) { 4 }, ageMs = 60_000L)
    val unknownCacheFile = writeAgedFile(File(cacheDir, "do-not-delete-unknown.bin"), ByteArray(256) { 5 }, ageMs = 86_400_000L * 5)

    // Simulated gateway_credentials_v1 secure store map (protected vs cache keys)
    val secureStore = linkedMapOf(
      "gateway.catalog" to "encrypted-catalog",
      "auth.gw1" to "encrypted-token",
      "draft.gw1.conv1" to "unsent-draft",
      "composer.gw1.conv1" to "unsent-text",
      "pending-input.gw1.conv1" to "queued-message",
      "new-session-prefs.gw1" to "prefs",
      "model-cache.gw1" to "cached-models",
      "recent-sessions.gw1" to "cached-recent",
    )

    // Simulated xopc_chat_starters_v1 prefs (protected dismissed_readiness vs cache snap:)
    val startersPrefs = linkedMapOf(
      "dismissed_readiness:gw1" to "idea-calendar",
      "snap:gw1:__global__" to "{\"cards\":[]}",
      "snap:gw1:proj-1" to "{\"cards\":[]}",
    )

    val manager = MobileCacheManager(
      cacheDir = cacheDir,
      filesDir = filesDir,
      webViewCacheDirs = listOf(webViewCacheDir, webViewCodeCacheDir),
      chatHistoryDiskUsageBytes = { 0L },
      clearChatHistory = {},
      clearSecureStoreMetadata = {
        secureStore.keys.removeIf { it.startsWith("model-cache.") || it.startsWith("recent-sessions.") }
      },
      clearChatStartersSnapshots = {
        startersPrefs.keys.removeIf { it.startsWith("snap:") }
      },
      clearInMemoryChatCaches = {},
      hasChatMetadataMemoryEntries = { true },
      spaceBundleDiskUsageBytes = { 0L },
      clearSpaceBundles = {},
      hasSpaceBundleMemoryEntries = { false },
      clearMediaMemoryCaches = {},
      hasMediaMemoryEntries = { false },
      clearWebViewCache = {},
      clockMs = { fixedNow },
      ioDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
    )

    val result = manager.clearAll()

    // Protected files must remain 100% intact
    assertTrue("Formal artifact must be preserved", realArtifact.isFile)
    assertEquals(2048L, realArtifact.length())
    assertTrue("Nested formal artifact must be preserved", nestedArtifact.isFile)
    assertTrue("External intake file must be preserved", externalIntake.isFile)
    assertTrue("Space records DB must be preserved", spaceRecordsDb.isFile)
    assertTrue("Non-allowlisted file in cacheDir must be preserved", unknownCacheFile.isFile)

    // Only staging artifact tmp should be deleted
    assertFalse("Artifact staging .tmp should be deleted", stagingArtifact.exists())
    assertEquals(512L, result.freedBytes)
    assertEquals(0L, result.remainingBytes)

    // Protected keys in secure store must remain; cache prefixes removed
    assertEquals("encrypted-catalog", secureStore["gateway.catalog"])
    assertEquals("encrypted-token", secureStore["auth.gw1"])
    assertEquals("unsent-draft", secureStore["draft.gw1.conv1"])
    assertEquals("unsent-text", secureStore["composer.gw1.conv1"])
    assertEquals("queued-message", secureStore["pending-input.gw1.conv1"])
    assertEquals("prefs", secureStore["new-session-prefs.gw1"])
    assertFalse(secureStore.containsKey("model-cache.gw1"))
    assertFalse(secureStore.containsKey("recent-sessions.gw1"))

    // Dismissed readiness must remain; snap:* removed
    assertEquals("idea-calendar", startersPrefs["dismissed_readiness:gw1"])
    assertFalse(startersPrefs.containsKey("snap:gw1:__global__"))
    assertFalse(startersPrefs.containsKey("snap:gw1:proj-1"))
  }

  @Test
  fun scanUsageAndSelectiveClearOnlyRemovesTargetedCategory() = runTest {
    val chartFile = writeAgedFile(File(cacheDir, "charts/chart1.png"), ByteArray(1_000), ageMs = 60_000L)
    val msgMediaFile = writeAgedFile(File(cacheDir, "message-media/img1.jpg"), ByteArray(2_000), ageMs = 60_000L)
    val webCacheSub = writeAgedFile(File(cacheDir, "WebView/cache.dat"), ByteArray(500), ageMs = 60_000L)
    val previewPdf = writeAgedFile(File(cacheDir, "xopc-preview-123.pdf"), ByteArray(1_500), ageMs = 60_000L)
    val exportPart = writeAgedFile(File(cacheDir, "chat-media-export-1.part"), ByteArray(700), ageMs = 60_000L)
    val voiceAudio = writeAgedFile(File(cacheDir, "voice-clip-1.audio"), ByteArray(300), ageMs = 60_000L)
    val webViewHttp = writeAgedFile(File(webViewCacheDir, "http_0"), ByteArray(4_000), ageMs = 60_000L)
    val webViewCode = writeAgedFile(File(webViewCodeCacheDir, "js_0"), ByteArray(1_000), ageMs = 60_000L)
    val expectedMediaBytes = 1_000L + 2_000L + 500L + 1_500L + 700L + 300L + 4_000L + 1_000L

    val bundleCache = SpaceBundleCache(File(filesDir, SpaceBundleCache.DIR_NAME))
    val htmlBytes = "<html><body>Space</body></html>".toByteArray(Charsets.UTF_8)
    bundleCache.store(
      bundle = SpaceBundleManifest(
        appId = "app-weather",
        extensionId = "ext-weather",
        releaseId = "rel-1",
        version = 1,
        sourceHash = sha256Hex(htmlBytes),
        entrypoint = "ui/index.html",
        permissions = emptyList(),
        etag = "etag-1",
        files = listOf(
          SpaceBundleFile(
            path = "ui/index.html",
            mimeType = "text/html",
            sha256 = sha256Hex(htmlBytes),
            size = htmlBytes.size,
            encoding = "utf8",
            content = htmlBytes.toString(Charsets.UTF_8),
          ),
        ),
      ),
      scope = "gw1_dev1",
    )
    val stagingLeftover = writeAgedFile(
      File(filesDir, "${SpaceBundleCache.DIR_NAME}/.staging-leftover/partial.js"),
      ByteArray(2_500),
      ageMs = 60_000L,
    )
    val expectedSpaceBytes = bundleCache.diskUsageBytes()
    assertTrue(expectedSpaceBytes >= 2_500L + htmlBytes.size)

    var chatHistoryBytes = 16_384L
    var webViewCleared = false
    var mediaMemoryCleared = false
    var chatMemoryCleared = false

    val manager = MobileCacheManager(
      cacheDir = cacheDir,
      filesDir = filesDir,
      webViewCacheDirs = listOf(webViewCacheDir, webViewCodeCacheDir),
      chatHistoryDiskUsageBytes = { chatHistoryBytes },
      clearChatHistory = { chatHistoryBytes = 0L },
      clearSecureStoreMetadata = {},
      clearChatStartersSnapshots = {},
      clearInMemoryChatCaches = { chatMemoryCleared = true },
      hasChatMetadataMemoryEntries = { !chatMemoryCleared },
      spaceBundleDiskUsageBytes = bundleCache::diskUsageBytes,
      clearSpaceBundles = bundleCache::clearAll,
      hasSpaceBundleMemoryEntries = bundleCache::hasMemoryEntries,
      clearMediaMemoryCaches = { mediaMemoryCleared = true },
      hasMediaMemoryEntries = { !mediaMemoryCleared },
      clearWebViewCache = { webViewCleared = true },
      clockMs = { fixedNow },
      ioDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
    )

    val before = manager.scanUsage()
    assertEquals(expectedMediaBytes, before.usageFor(MobileCacheCategory.MEDIA_AND_TEMP).bytes)
    assertEquals(16_384L, before.usageFor(MobileCacheCategory.CHAT_AND_METADATA).bytes)
    assertEquals(expectedSpaceBytes, before.usageFor(MobileCacheCategory.SPACE_BUNDLES).bytes)
    assertEquals(expectedMediaBytes + 16_384L + expectedSpaceBytes, before.totalBytes)

    // 1. Clear only MEDIA_AND_TEMP
    val mediaResult = manager.clearCategory(MobileCacheCategory.MEDIA_AND_TEMP)
    assertEquals(setOf(MobileCacheCategory.MEDIA_AND_TEMP), mediaResult.clearedCategories)
    assertEquals(expectedMediaBytes, mediaResult.freedBytes)
    assertEquals(16_384L + expectedSpaceBytes, mediaResult.remainingBytes)
    assertTrue(webViewCleared)
    assertTrue(mediaMemoryCleared)
    assertFalse(chartFile.exists())
    assertFalse(msgMediaFile.exists())
    assertFalse(webCacheSub.exists())
    assertFalse(previewPdf.exists())
    assertFalse(exportPart.exists())
    assertFalse(voiceAudio.exists())
    assertFalse(webViewHttp.exists())
    assertFalse(webViewCode.exists())
    // Other categories remain untouched
    assertEquals(16_384L, chatHistoryBytes)
    assertTrue(bundleCache.hasBundle("gw1_dev1", "ext-weather", "rel-1"))
    assertTrue(stagingLeftover.exists())

    // 2. Clear only SPACE_BUNDLES
    val spaceResult = manager.clearCategory(MobileCacheCategory.SPACE_BUNDLES)
    assertEquals(expectedSpaceBytes, spaceResult.freedBytes)
    assertEquals(16_384L, spaceResult.remainingBytes)
    assertFalse(bundleCache.hasBundle("gw1_dev1", "ext-weather", "rel-1"))
    assertFalse(bundleCache.hasMemoryEntries())
    assertEquals(0L, bundleCache.diskUsageBytes())
    assertEquals(16_384L, chatHistoryBytes)

    // 3. Clear remaining via clearAll()
    val finalResult = manager.clearAll()
    assertEquals(16_384L, finalResult.freedBytes)
    assertEquals(0L, finalResult.remainingBytes)
    assertTrue(chatMemoryCleared)
    assertEquals(0L, chatHistoryBytes)
  }

  @Test
  fun activeVoiceTtsAndRecentCameraFilesAreSkippedAndOrphansDeleted() = runTest {
    val activeVoice = writeAgedFile(File(cacheDir, "voice-recent.m4a"), ByteArray(4_000), ageMs = 120_000L)
    val activeNoteRec = writeAgedFile(File(cacheDir, "note-recording-recent.wav"), ByteArray(5_000), ageMs = 3_600_000L)
    val activeSpeech = writeAgedFile(File(cacheDir, "xopc-speech-recent.audio"), ByteArray(3_000), ageMs = 30_000L)
    val registeredOldVoice = writeAgedFile(File(cacheDir, "voice-old-active.m4a"), ByteArray(6_000), ageMs = 48L * 3_600_000L)
    val recentCamera = writeAgedFile(File(cacheDir, "camera-capture/fresh.jpg"), ByteArray(2_000), ageMs = 3L * 60_000L)
    val writingPreview = writeAgedFile(File(cacheDir, "xopc-preview-live.pdf"), ByteArray(1_000), ageMs = 2_000L)

    val orphanVoice = writeAgedFile(File(cacheDir, "voice-orphan.m4a"), ByteArray(1_200), ageMs = 48L * 3_600_000L)
    val orphanNoteRec = writeAgedFile(File(cacheDir, "note-recording-orphan.wav"), ByteArray(1_300), ageMs = 36L * 3_600_000L)
    val orphanSpeech = writeAgedFile(File(cacheDir, "xopc-speech-orphan.audio"), ByteArray(1_500), ageMs = 25L * 3_600_000L)
    val oldCamera = writeAgedFile(File(cacheDir, "camera-capture/stale.jpg"), ByteArray(2_500), ageMs = 15L * 60_000L)

    val activePaths = setOf(registeredOldVoice.canonicalPath)
    val manager = MobileCacheManager(
      cacheDir = cacheDir,
      filesDir = filesDir,
      webViewCacheDirs = emptyList(),
      chatHistoryDiskUsageBytes = { 0L },
      clearChatHistory = {},
      clearSecureStoreMetadata = {},
      clearChatStartersSnapshots = {},
      clearInMemoryChatCaches = {},
      hasChatMetadataMemoryEntries = { false },
      spaceBundleDiskUsageBytes = { 0L },
      clearSpaceBundles = {},
      hasSpaceBundleMemoryEntries = { false },
      clearMediaMemoryCaches = {},
      hasMediaMemoryEntries = { false },
      clearWebViewCache = {},
      isActiveFile = { it.canonicalPath in activePaths },
      clockMs = { fixedNow },
      ioDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
    )

    val scan = manager.scanUsage()
    val expectedEligible = 1_200L + 1_300L + 1_500L + 2_500L
    assertEquals(expectedEligible, scan.totalBytes)

    val clear = manager.clearCategory(MobileCacheCategory.MEDIA_AND_TEMP)
    assertEquals(expectedEligible, clear.freedBytes)
    assertEquals(0L, clear.remainingBytes)
    assertEquals(6, clear.skippedActiveCount)

    // Active / recent files kept
    assertTrue(activeVoice.isFile)
    assertTrue(activeNoteRec.isFile)
    assertTrue(activeSpeech.isFile)
    assertTrue(registeredOldVoice.isFile)
    assertTrue(recentCamera.isFile)
    assertTrue(writingPreview.isFile)

    // Orphans & old camera deleted
    assertFalse(orphanVoice.exists())
    assertFalse(orphanNoteRec.exists())
    assertFalse(orphanSpeech.exists())
    assertFalse(oldCamera.exists())
  }

  @Test
  fun startupHygieneSweepsOnlyOrphansOlderThan24Hours() = runTest {
    val orphanTemp = writeAgedFile(File(cacheDir, "music-export-old.audio"), ByteArray(500), ageMs = 26L * 3_600_000L)
    val orphanVoice = writeAgedFile(File(cacheDir, "voice-crashed.m4a"), ByteArray(800), ageMs = 30L * 3_600_000L)
    val orphanCamera = writeAgedFile(File(cacheDir, "camera-capture/old.jpg"), ByteArray(700), ageMs = 25L * 3_600_000L)
    val orphanArtifactTmp = writeAgedFile(File(filesDir, "xopc-artifacts/.xopc-artifact-old.tmp"), ByteArray(600), ageMs = 25L * 3_600_000L)

    val recentTemp = writeAgedFile(File(cacheDir, "music-export-new.audio"), ByteArray(500), ageMs = 2L * 3_600_000L)
    val recentVoice = writeAgedFile(File(cacheDir, "voice-new.m4a"), ByteArray(800), ageMs = 1L * 3_600_000L)
    val recentArtifactTmp = writeAgedFile(File(filesDir, "xopc-artifacts/.xopc-artifact-new.tmp"), ByteArray(600), ageMs = 1L * 3_600_000L)
    val activeOldVoice = writeAgedFile(File(cacheDir, "voice-still-open.m4a"), ByteArray(800), ageMs = 48L * 3_600_000L)
    val realArtifact = writeAgedFile(File(filesDir, "xopc-artifacts/final.pdf"), ByteArray(1_200), ageMs = 72L * 3_600_000L)
    val spaceBundleFile = writeAgedFile(File(filesDir, "${SpaceBundleCache.DIR_NAME}/gw/ext/rel/ui/index.html"), ByteArray(900), ageMs = 72L * 3_600_000L)

    var chatCleared = false
    val activePaths = setOf(activeOldVoice.canonicalPath)
    val manager = MobileCacheManager(
      cacheDir = cacheDir,
      filesDir = filesDir,
      webViewCacheDirs = emptyList(),
      chatHistoryDiskUsageBytes = { 10_000L },
      clearChatHistory = { chatCleared = true },
      clearSecureStoreMetadata = {},
      clearChatStartersSnapshots = {},
      clearInMemoryChatCaches = {},
      hasChatMetadataMemoryEntries = { false },
      spaceBundleDiskUsageBytes = { 900L },
      clearSpaceBundles = {},
      hasSpaceBundleMemoryEntries = { false },
      clearMediaMemoryCaches = {},
      hasMediaMemoryEntries = { false },
      clearWebViewCache = {},
      isActiveFile = { it.canonicalPath in activePaths },
      clockMs = { fixedNow },
      ioDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
    )

    val deletedCount = manager.performStartupHygiene()
    assertEquals(4, deletedCount)

    assertFalse(orphanTemp.exists())
    assertFalse(orphanVoice.exists())
    assertFalse(orphanCamera.exists())
    assertFalse(orphanArtifactTmp.exists())

    assertTrue(recentTemp.isFile)
    assertTrue(recentVoice.isFile)
    assertTrue(recentArtifactTmp.isFile)
    assertTrue(activeOldVoice.isFile)
    assertTrue(realArtifact.isFile)
    assertTrue(spaceBundleFile.isFile)
    assertFalse(chatCleared)
  }

  @Test
  fun clearAllIsIdempotentAndSerializedUnderConcurrency() = runTest {
    val activeCalls = AtomicInteger(0)
    val overlapped = AtomicBoolean(false)
    val clearInvocations = AtomicInteger(0)

    val manager = MobileCacheManager(
      cacheDir = cacheDir,
      filesDir = filesDir,
      webViewCacheDirs = emptyList(),
      chatHistoryDiskUsageBytes = { 0L },
      clearChatHistory = { clearInvocations.incrementAndGet() },
      clearSecureStoreMetadata = {},
      clearChatStartersSnapshots = {},
      clearInMemoryChatCaches = {},
      hasChatMetadataMemoryEntries = { false },
      spaceBundleDiskUsageBytes = { 0L },
      clearSpaceBundles = {},
      hasSpaceBundleMemoryEntries = { false },
      clearMediaMemoryCaches = {},
      hasMediaMemoryEntries = { false },
      clearWebViewCache = {
        if (activeCalls.incrementAndGet() > 1) overlapped.set(true)
        delay(25)
        activeCalls.decrementAndGet()
      },
      clockMs = { fixedNow },
      ioDispatcher = kotlinx.coroutines.Dispatchers.Default,
    )

    // Idempotent on empty state
    val emptyResult = manager.clearAll()
    assertEquals(0L, emptyResult.freedBytes)
    assertEquals(0L, emptyResult.remainingBytes)
    assertTrue(emptyResult.warnings.isEmpty())

    // Concurrent calls must serialize through mutex
    val results = listOf(
      async { manager.clearAll() },
      async { manager.clearAll() },
    ).awaitAll()

    assertFalse("Concurrent clearAll calls must never overlap", overlapped.get())
    assertEquals(3, clearInvocations.get())
    results.forEach {
      assertEquals(0L, it.remainingBytes)
      assertTrue(it.warnings.isEmpty())
    }
  }

  private fun writeAgedFile(file: File, bytes: ByteArray, ageMs: Long): File {
    file.parentFile?.mkdirs()
    file.writeBytes(bytes)
    file.setLastModified(fixedNow - ageMs)
    return file
  }

  private fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
