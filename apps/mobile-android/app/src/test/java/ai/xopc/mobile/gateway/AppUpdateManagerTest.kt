package ai.xopc.mobile.gateway

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AppUpdateManagerTest {

  private class FakePreferenceStore(
    private var lastChecked: Long = 0L,
    private var dismissed: Long? = null,
  ) : AppUpdatePreferenceStore {
    override fun lastCheckedAtMs(): Long = lastChecked
    override fun writeLastCheckedAtMs(timestampMs: Long) { lastChecked = timestampMs }
    override fun dismissedVersionCode(): Long? = dismissed
    override fun writeDismissedVersionCode(versionCode: Long?) { dismissed = versionCode }
  }

  private class FakeInstaller(var canInstall: Boolean = true) : AppUpdateInstallerBridge {
    var settingsOpened = 0
    val launchedFiles = mutableListOf<File>()
    override fun canRequestPackageInstalls(): Boolean = canInstall
    override fun openUnknownSourcesSettings(): Boolean { settingsOpened++; return true }
    override fun launchPackageInstaller(apkFile: File): Boolean { launchedFiles += apkFile; return true }
  }

  private fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

  private fun manifestJson(
    channel: String = "beta",
    packageName: String = "ai.xopc.xopc.beta",
    versionCode: Long = 211L,
    versionName: String = "0.0.211-beta",
    minSdk: Int = 26,
    sizeBytes: Long,
    sha256: String,
    downloadPath: String = "/api/download/release?tag=mobile-android-v0.0.211&name=xopc-android-beta.apk&locale=zh",
  ): String = """
    {
      "schemaVersion": 1,
      "channel": "$channel",
      "packageName": "$packageName",
      "versionCode": $versionCode,
      "versionName": "$versionName",
      "minSdk": $minSdk,
      "sizeBytes": $sizeBytes,
      "sha256": "$sha256",
      "downloadPath": "$downloadPath",
      "releaseNotesUrl": "https://github.com/xopcai/xopc/releases/tag/mobile-android-v0.0.211"
    }
  """.trimIndent()

  @Test
  fun parseMetadataEnforcesPackageChannelShaAndDownloadPath() {
    val validSha = "a".repeat(64)
    val ok = parseAppUpdateMetadata(
      manifestJson(sizeBytes = 100, sha256 = validSha),
      expectedChannel = "beta",
      expectedPackageName = "ai.xopc.xopc.beta",
    )
    assertNotNull(ok)
    assertEquals(211L, ok!!.versionCode)

    // Wrong package or channel is rejected.
    assertNull(
      parseAppUpdateMetadata(
        manifestJson(packageName = "ai.xopc.xopc", sizeBytes = 100, sha256 = validSha),
        expectedChannel = "beta",
        expectedPackageName = "ai.xopc.xopc.beta",
      ),
    )
    // Open redirect / arbitrary host downloadPath is rejected.
    assertNull(
      parseAppUpdateMetadata(
        manifestJson(sizeBytes = 100, sha256 = validSha, downloadPath = "https://evil.example/a.apk"),
        expectedChannel = "beta",
        expectedPackageName = "ai.xopc.xopc.beta",
      ),
    )
    // Invalid sha256 is rejected.
    assertNull(
      parseAppUpdateMetadata(
        manifestJson(sizeBytes = 100, sha256 = "not-a-sha"),
        expectedChannel = "beta",
        expectedPackageName = "ai.xopc.xopc.beta",
      ),
    )
  }

  @Test
  fun checkDownloadVerifyAndInstallRespectsUnknownSourcesPermission() = runTest {
    val payload = "mock-signed-beta-apk-payload-0123456789".toByteArray()
    val sha = sha256Hex(payload)
    val cacheDir = kotlin.io.path.createTempDirectory("xopc-update-test").toFile()
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    try {
      server.createContext("/api/updates/android") { exchange ->
        val body = manifestJson(sizeBytes = payload.size.toLong(), sha256 = sha).toByteArray()
        exchange.responseHeaders.add("Content-Type", "application/json")
        exchange.sendResponseHeaders(200, body.size.toLong())
        exchange.responseBody.use { it.write(body) }
      }
      server.createContext("/api/download/release") { exchange ->
        exchange.responseHeaders.add("Content-Type", "application/vnd.android.package-archive")
        exchange.sendResponseHeaders(200, payload.size.toLong())
        exchange.responseBody.use { it.write(payload) }
      }
      server.start()

      val dispatcher = StandardTestDispatcher(testScheduler)
      val store = FakePreferenceStore()
      val installer = FakeInstaller(canInstall = false)
      var now = 1_000_000L
      val manager = AppUpdateManager(
        scope = this,
        config = AppUpdateConfig(
          enabled = true,
          autoCheckEnabled = true,
          channel = "beta",
          apiBaseUrl = "http://127.0.0.1:${server.address.port}",
          packageName = "ai.xopc.xopc.beta",
          currentVersionCode = 210L,
          currentSdkInt = 35,
          cacheDir = cacheDir,
        ),
        store = store,
        installer = installer,
        clockMs = { now },
        ioDispatcher = dispatcher,
      )

      manager.checkForUpdates(manual = false, localeTag = "zh-CN")
      advanceUntilIdle()
      val available = manager.state.value.status as? AppUpdateStatus.Available
      assertNotNull(available)
      assertEquals("0.0.211-beta", available!!.update.versionName)
      assertTrue(manager.state.value.bannerVisible)

      // Download verifies SHA-256, then requests unknown-sources permission before installing.
      manager.startDownload()
      advanceUntilIdle()
      val ready = manager.state.value.status as? AppUpdateStatus.ReadyToInstall
      assertNotNull(ready)
      assertTrue(ready!!.apkFile.isFile)
      assertEquals(1, installer.settingsOpened)
      assertTrue(installer.launchedFiles.isEmpty())
      assertTrue(manager.state.value.needsUnknownSourcesPermission)

      // Returning from system settings with permission granted launches installer automatically.
      installer.canInstall = true
      manager.onForeground("zh-CN")
      advanceUntilIdle()
      assertFalse(manager.state.value.needsUnknownSourcesPermission)
      assertEquals(listOf(ready.apkFile), installer.launchedFiles)
    } finally {
      server.stop(0)
      cacheDir.deleteRecursively()
    }
  }

  @Test
  fun downloaderResumesPartialFileWithRangeHeaderAndVerifiesSha256() = runTest {
    val payload = ByteArray(2048) { (it % 251).toByte() }
    val sha = sha256Hex(payload)
    val cacheDir = kotlin.io.path.createTempDirectory("xopc-update-resume").toFile()
    val updatesDir = File(cacheDir, "app-updates").apply { mkdirs() }
    val partFile = File(updatesDir, "xopc-beta-211.apk.part")
    partFile.writeBytes(payload.copyOfRange(0, 512))

    val receivedRange = AtomicReference<String?>(null)
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    try {
      server.createContext("/api/updates/android") { exchange ->
        val body = manifestJson(sizeBytes = payload.size.toLong(), sha256 = sha).toByteArray()
        exchange.sendResponseHeaders(200, body.size.toLong())
        exchange.responseBody.use { it.write(body) }
      }
      server.createContext("/api/download/release") { exchange ->
        val range = exchange.requestHeaders.getFirst("Range")
        receivedRange.set(range)
        val start = 512
        val slice = payload.copyOfRange(start, payload.size)
        exchange.responseHeaders.add("Content-Range", "bytes $start-${payload.size - 1}/${payload.size}")
        exchange.sendResponseHeaders(206, slice.size.toLong())
        exchange.responseBody.use { it.write(slice) }
      }
      server.start()

      val dispatcher = StandardTestDispatcher(testScheduler)
      val installer = FakeInstaller(canInstall = true)
      val manager = AppUpdateManager(
        scope = this,
        config = AppUpdateConfig(
          enabled = true,
          autoCheckEnabled = true,
          channel = "beta",
          apiBaseUrl = "http://127.0.0.1:${server.address.port}",
          packageName = "ai.xopc.xopc.beta",
          currentVersionCode = 210L,
          currentSdkInt = 35,
          cacheDir = cacheDir,
        ),
        store = FakePreferenceStore(),
        installer = installer,
        ioDispatcher = dispatcher,
      )

      manager.checkForUpdates(manual = true, localeTag = "en-US")
      advanceUntilIdle()
      manager.startDownload()
      advanceUntilIdle()

      assertEquals("bytes=512-", receivedRange.get())
      val ready = manager.state.value.status as? AppUpdateStatus.ReadyToInstall
      assertNotNull(ready)
      assertEquals(payload.size.toLong(), ready!!.apkFile.length())
      assertEquals(1, installer.launchedFiles.size)
    } finally {
      server.stop(0)
      cacheDir.deleteRecursively()
    }
  }

  @Test
  fun corruptedDownloadFailsVerificationAndDeletesPartFile() = runTest {
    val expectedPayload = "expected-valid-apk".toByteArray()
    val corruptedPayload = "corrupted-apk-data".toByteArray()
    val cacheDir = kotlin.io.path.createTempDirectory("xopc-update-corrupt").toFile()
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    try {
      server.createContext("/api/updates/android") { exchange ->
        val body = manifestJson(
          sizeBytes = expectedPayload.size.toLong(),
          sha256 = sha256Hex(expectedPayload),
        ).toByteArray()
        exchange.sendResponseHeaders(200, body.size.toLong())
        exchange.responseBody.use { it.write(body) }
      }
      server.createContext("/api/download/release") { exchange ->
        exchange.sendResponseHeaders(200, corruptedPayload.size.toLong())
        exchange.responseBody.use { it.write(corruptedPayload) }
      }
      server.start()

      val dispatcher = StandardTestDispatcher(testScheduler)
      val installer = FakeInstaller(canInstall = true)
      val manager = AppUpdateManager(
        scope = this,
        config = AppUpdateConfig(
          enabled = true,
          autoCheckEnabled = true,
          channel = "beta",
          apiBaseUrl = "http://127.0.0.1:${server.address.port}",
          packageName = "ai.xopc.xopc.beta",
          currentVersionCode = 210L,
          currentSdkInt = 35,
          cacheDir = cacheDir,
        ),
        store = FakePreferenceStore(),
        installer = installer,
        ioDispatcher = dispatcher,
      )

      manager.checkForUpdates(manual = true, localeTag = "zh-CN")
      advanceUntilIdle()
      manager.startDownload()
      advanceUntilIdle()

      val err = manager.state.value.status as? AppUpdateStatus.Error
      assertNotNull(err)
      assertEquals(AppUpdateErrorKind.VERIFICATION_FAILED, err!!.kind)
      assertTrue(installer.launchedFiles.isEmpty())
      assertFalse(File(cacheDir, "app-updates/xopc-beta-211.apk.part").exists())
      assertFalse(File(cacheDir, "app-updates/xopc-beta-211.apk").exists())
    } finally {
      server.stop(0)
      cacheDir.deleteRecursively()
    }
  }

  @Test
  fun throttleSkipsFrequentAutoChecksWhileManualCheckBypassesAndClearsDismissal() = runTest {
    val payload = "apk".toByteArray()
    val calls = AtomicInteger(0)
    val cacheDir = kotlin.io.path.createTempDirectory("xopc-update-throttle").toFile()
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    try {
      server.createContext("/api/updates/android") { exchange ->
        calls.incrementAndGet()
        val body = manifestJson(sizeBytes = payload.size.toLong(), sha256 = sha256Hex(payload)).toByteArray()
        exchange.sendResponseHeaders(200, body.size.toLong())
        exchange.responseBody.use { it.write(body) }
      }
      server.start()

      val dispatcher = StandardTestDispatcher(testScheduler)
      var now = 10_000_000L
      val manager = AppUpdateManager(
        scope = this,
        config = AppUpdateConfig(
          enabled = true,
          autoCheckEnabled = true,
          channel = "beta",
          apiBaseUrl = "http://127.0.0.1:${server.address.port}",
          packageName = "ai.xopc.xopc.beta",
          currentVersionCode = 210L,
          currentSdkInt = 35,
          cacheDir = cacheDir,
        ),
        store = FakePreferenceStore(),
        installer = FakeInstaller(),
        clockMs = { now },
        ioDispatcher = dispatcher,
      )

      manager.checkForUpdates(manual = false, localeTag = "zh-CN")
      advanceUntilIdle()
      assertEquals(1, calls.get())
      assertTrue(manager.state.value.bannerVisible)

      // Dismiss hides banner for version 211.
      manager.dismissBanner()
      assertFalse(manager.state.value.bannerVisible)

      // Foreground check within 4h is throttled.
      now += 60_000L
      manager.onForeground("zh-CN")
      advanceUntilIdle()
      assertEquals(1, calls.get())

      // Manual check bypasses throttle and restores visibility.
      manager.checkForUpdates(manual = true, localeTag = "zh-CN")
      advanceUntilIdle()
      assertEquals(2, calls.get())
      assertTrue(manager.state.value.bannerVisible)
    } finally {
      server.stop(0)
      cacheDir.deleteRecursively()
    }
  }
}
