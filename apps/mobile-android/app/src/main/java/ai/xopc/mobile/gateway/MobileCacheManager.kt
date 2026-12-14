package ai.xopc.mobile.gateway

import android.content.Context
import android.webkit.WebView
import java.io.File
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

enum class MobileCacheCategory {
  MEDIA_AND_TEMP,
  CHAT_AND_METADATA,
  SPACE_BUNDLES,
}

data class MobileCacheCategoryUsage(
  val category: MobileCacheCategory,
  val bytes: Long,
  val hasMemoryEntries: Boolean = false,
)

data class MobileCacheUsageSnapshot(
  val categories: List<MobileCacheCategoryUsage>,
  val totalBytes: Long,
  val scannedAtMs: Long,
) {
  fun usageFor(category: MobileCacheCategory): MobileCacheCategoryUsage =
    categories.firstOrNull { it.category == category }
      ?: MobileCacheCategoryUsage(category = category, bytes = 0L)
}

data class MobileCacheClearResult(
  val clearedCategories: Set<MobileCacheCategory>,
  val freedBytes: Long,
  val remainingBytes: Long,
  val skippedActiveCount: Int,
  val warnings: List<String>,
)

/**
 * Formats a cache byte count using SI decimal units aligned across iOS, Android, and HarmonyOS:
 * `0 B`, `< 1 KB`, integer `KB`, and 1-decimal `MB` / `GB`.
 */
fun formatCacheBytes(bytes: Long): String {
  if (bytes <= 0L) return "0 B"
  if (bytes < 1_000L) return "< 1 KB"
  if (bytes < 1_000_000L) return "${bytes / 1_000L} KB"
  if (bytes < 1_000_000_000L) {
    val mb = bytes / 1_000_000.0
    if (mb >= 999.95) return String.format(Locale.US, "%.1f GB", bytes / 1_000_000_000.0)
    return String.format(Locale.US, "%.1f MB", mb)
  }
  return String.format(Locale.US, "%.1f GB", bytes / 1_000_000_000.0)
}

/**
 * Strict allowlist cache manager for Android.
 *
 * All scanning and clearing operations are serialized via [Mutex] on [ioDispatcher].
 * Never wipes whole app directories, Keystore keys, auth/profiles/drafts in `gateway_credentials_v1`,
 * `note-drafts-v2.db`, `chat-attachments-v1.db`, `xopc_space_records_*.db`, `external-intake/`,
 * finalized files in `xopc-artifacts/`, or user preference SharedPreferences.
 */
class MobileCacheManager internal constructor(
  private val cacheDir: File,
  private val filesDir: File,
  private val webViewCacheDirs: List<File>,
  private val chatHistoryDiskUsageBytes: () -> Long,
  private val clearChatHistory: () -> Unit,
  private val clearSecureStoreMetadata: () -> Unit,
  private val clearChatStartersSnapshots: () -> Unit,
  private val clearInMemoryChatCaches: () -> Unit,
  private val hasChatMetadataMemoryEntries: () -> Boolean,
  private val spaceBundleDiskUsageBytes: () -> Long,
  private val clearSpaceBundles: () -> Unit,
  private val hasSpaceBundleMemoryEntries: () -> Boolean,
  private val clearMediaMemoryCaches: () -> Unit,
  private val hasMediaMemoryEntries: () -> Boolean,
  private val clearWebViewCache: suspend () -> Unit,
  private val isActiveFile: (File) -> Boolean = { isActiveTempFile(it) },
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
  private val mutex = Mutex()

  suspend fun scanUsage(): MobileCacheUsageSnapshot = withContext(ioDispatcher) {
    mutex.withLock {
      scanUsageLocked()
    }
  }

  suspend fun clear(categories: Set<MobileCacheCategory>): MobileCacheClearResult = withContext(ioDispatcher) {
    mutex.withLock {
      val before = scanUsageLocked()
      if (categories.isEmpty()) {
        return@withLock MobileCacheClearResult(
          clearedCategories = emptySet(),
          freedBytes = 0L,
          remainingBytes = before.totalBytes,
          skippedActiveCount = 0,
          warnings = emptyList(),
        )
      }

      var skippedActiveCount = 0
      val warnings = mutableListOf<String>()

      if (MobileCacheCategory.MEDIA_AND_TEMP in categories) {
        skippedActiveCount += clearMediaAndTempLocked(warnings)
      }
      if (MobileCacheCategory.CHAT_AND_METADATA in categories) {
        clearChatAndMetadataLocked(warnings)
      }
      if (MobileCacheCategory.SPACE_BUNDLES in categories) {
        clearSpaceBundlesLocked(warnings)
      }

      val after = scanUsageLocked()
      val beforeSelected = before.categories
        .filter { it.category in categories }
        .sumOf { it.bytes }
      val afterSelected = after.categories
        .filter { it.category in categories }
        .sumOf { it.bytes }
      val freedBytes = (beforeSelected - afterSelected).coerceAtLeast(0L)

      MobileCacheClearResult(
        clearedCategories = categories,
        freedBytes = freedBytes,
        remainingBytes = after.totalBytes,
        skippedActiveCount = skippedActiveCount,
        warnings = warnings.toList(),
      )
    }
  }

  suspend fun clearCategory(category: MobileCacheCategory): MobileCacheClearResult =
    clear(setOf(category))

  suspend fun clearAll(): MobileCacheClearResult =
    clear(MobileCacheCategory.entries.toSet())

  /**
   * Sweeps crash-orphaned temporary and voice files older than 24 hours from allowlisted cache locations
   * and `.xopc-artifact-*.tmp` staging files in `filesDir/xopc-artifacts/`.
   * Never touches active files, user drafts, chat history, Space bundles, or formal artifacts.
   */
  suspend fun performStartupHygiene(): Int = withContext(ioDispatcher) {
    mutex.withLock {
      val now = clockMs()
      var deletedCount = 0

      if (cacheDir.isDirectory) {
        cacheDir.listFiles()?.forEach { entry ->
          if (!entry.isFile) return@forEach
          val name = entry.name
          val isOrphanCandidate = isAllowlistedRootTempFile(name) || isActiveGuardedVoiceFile(name)
          if (!isOrphanCandidate) return@forEach
          if (isActiveFile(entry)) return@forEach
          if (isOlderThan(entry, now, ORPHAN_AGE_MS)) {
            if (runCatching { entry.delete() }.getOrDefault(false)) deletedCount++
          }
        }

        val cameraDir = File(cacheDir, CAMERA_CAPTURE_DIR)
        if (cameraDir.isDirectory) {
          cameraDir.walkBottomUp().forEach { file ->
            if (file.isFile && !isActiveFile(file) && isOlderThan(file, now, ORPHAN_AGE_MS)) {
              if (runCatching { file.delete() }.getOrDefault(false)) deletedCount++
            }
          }
        }
      }

      val artifactsDir = File(filesDir, ARTIFACTS_DIR)
      if (artifactsDir.isDirectory) {
        artifactsDir.walkTopDown().forEach { file ->
          if (file.isFile && isArtifactStagingTempFile(file.name) && !isActiveFile(file) &&
            isOlderThan(file, now, ORPHAN_AGE_MS)
          ) {
            if (runCatching { file.delete() }.getOrDefault(false)) deletedCount++
          }
        }
      }

      deletedCount
    }
  }

  private fun scanUsageLocked(): MobileCacheUsageSnapshot {
    val now = clockMs()
    val mediaBytes = scanMediaAndTempBytesLocked(now)
    val chatBytes = runCatching { chatHistoryDiskUsageBytes().coerceAtLeast(0L) }.getOrDefault(0L)
    val spaceBytes = runCatching { spaceBundleDiskUsageBytes().coerceAtLeast(0L) }.getOrDefault(0L)

    val mediaMemory = runCatching { hasMediaMemoryEntries() }.getOrDefault(false)
    val chatMemory = runCatching { hasChatMetadataMemoryEntries() }.getOrDefault(false)
    val spaceMemory = runCatching { hasSpaceBundleMemoryEntries() }.getOrDefault(false)

    val categories = listOf(
      MobileCacheCategoryUsage(
        category = MobileCacheCategory.MEDIA_AND_TEMP,
        bytes = mediaBytes,
        hasMemoryEntries = mediaMemory,
      ),
      MobileCacheCategoryUsage(
        category = MobileCacheCategory.CHAT_AND_METADATA,
        bytes = chatBytes,
        hasMemoryEntries = chatMemory,
      ),
      MobileCacheCategoryUsage(
        category = MobileCacheCategory.SPACE_BUNDLES,
        bytes = spaceBytes,
        hasMemoryEntries = spaceMemory,
      ),
    )
    return MobileCacheUsageSnapshot(
      categories = categories,
      totalBytes = categories.sumOf { it.bytes },
      scannedAtMs = now,
    )
  }

  private fun scanMediaAndTempBytesLocked(now: Long): Long {
    var total = 0L

    if (cacheDir.isDirectory) {
      for (dirName in DIRECT_CLEAR_CACHE_SUBDIRS) {
        total += directoryFileBytes(File(cacheDir, dirName))
      }

      val cameraDir = File(cacheDir, CAMERA_CAPTURE_DIR)
      if (cameraDir.isDirectory) {
        cameraDir.walkTopDown().forEach { file ->
          if (file.isFile && !isActiveFile(file) && isOlderThan(file, now, CAMERA_CAPTURE_GRACE_MS)) {
            total += file.length().coerceAtLeast(0L)
          }
        }
      }

      cacheDir.listFiles()?.forEach { entry ->
        if (!entry.isFile) return@forEach
        val name = entry.name
        when {
          isAllowlistedRootTempFile(name) -> {
            if (!isActiveFile(entry) && isOlderThan(entry, now, ACTIVE_WRITE_GRACE_MS)) {
              total += entry.length().coerceAtLeast(0L)
            }
          }
          isActiveGuardedVoiceFile(name) -> {
            if (!isActiveFile(entry) && isOlderThan(entry, now, ORPHAN_AGE_MS)) {
              total += entry.length().coerceAtLeast(0L)
            }
          }
        }
      }
    }

    val artifactsDir = File(filesDir, ARTIFACTS_DIR)
    if (artifactsDir.isDirectory) {
      artifactsDir.walkTopDown().forEach { file ->
        if (file.isFile && isArtifactStagingTempFile(file.name) &&
          !isActiveFile(file) && isOlderThan(file, now, ACTIVE_WRITE_GRACE_MS)
        ) {
          total += file.length().coerceAtLeast(0L)
        }
      }
    }

    for (dir in webViewCacheDirs) {
      total += directoryFileBytes(dir)
    }

    return total
  }

  private suspend fun clearMediaAndTempLocked(warnings: MutableList<String>): Int {
    val now = clockMs()
    var skippedActive = 0

    if (cacheDir.isDirectory) {
      for (dirName in DIRECT_CLEAR_CACHE_SUBDIRS) {
        val dir = File(cacheDir, dirName)
        if (!dir.isDirectory) continue
        runCatching {
          deleteFilesRecursively(dir, keepRoot = true, isProtected = { isActiveFile(it) }) {
            skippedActive++
          }
        }.onFailure { err ->
          warnings += "media_dir_$dirName:${err.javaClass.simpleName}"
        }
      }

      val cameraDir = File(cacheDir, CAMERA_CAPTURE_DIR)
      if (cameraDir.isDirectory) {
        runCatching {
          deleteFilesRecursively(
            root = cameraDir,
            keepRoot = true,
            isProtected = { file -> isActiveFile(file) || !isOlderThan(file, now, CAMERA_CAPTURE_GRACE_MS) },
          ) {
            skippedActive++
          }
        }.onFailure { err ->
          warnings += "camera_capture:${err.javaClass.simpleName}"
        }
      }

      cacheDir.listFiles()?.forEach { entry ->
        if (!entry.isFile) return@forEach
        val name = entry.name
        when {
          isAllowlistedRootTempFile(name) -> {
            if (isActiveFile(entry) || !isOlderThan(entry, now, ACTIVE_WRITE_GRACE_MS)) {
              skippedActive++
            } else if (!runCatching { entry.delete() }.getOrDefault(false) && entry.exists()) {
              warnings += "temp_file_delete_failed:$name"
            }
          }
          isActiveGuardedVoiceFile(name) -> {
            if (isActiveFile(entry) || !isOlderThan(entry, now, ORPHAN_AGE_MS)) {
              skippedActive++
            } else if (!runCatching { entry.delete() }.getOrDefault(false) && entry.exists()) {
              warnings += "orphan_voice_delete_failed:$name"
            }
          }
        }
      }
    }

    val artifactsDir = File(filesDir, ARTIFACTS_DIR)
    if (artifactsDir.isDirectory) {
      runCatching {
        artifactsDir.walkTopDown().forEach { file ->
          if (!file.isFile || !isArtifactStagingTempFile(file.name)) return@forEach
          if (isActiveFile(file) || !isOlderThan(file, now, ACTIVE_WRITE_GRACE_MS)) {
            skippedActive++
          } else if (!file.delete() && file.exists()) {
            warnings += "artifact_tmp_delete_failed:${file.name}"
          }
        }
      }.onFailure { err ->
        warnings += "artifact_tmp:${err.javaClass.simpleName}"
      }
    }

    runCatching { clearWebViewCache() }.onFailure { err ->
      warnings += "webview_api:${err.javaClass.simpleName}"
    }
    for (dir in webViewCacheDirs) {
      if (!dir.isDirectory) continue
      runCatching {
        deleteFilesRecursively(dir, keepRoot = true, isProtected = { false }) {}
      }.onFailure { err ->
        warnings += "webview_dir:${err.javaClass.simpleName}"
      }
    }

    runCatching { clearMediaMemoryCaches() }.onFailure { err ->
      warnings += "media_memory:${err.javaClass.simpleName}"
    }

    return skippedActive
  }

  private fun clearChatAndMetadataLocked(warnings: MutableList<String>) {
    runCatching { clearChatHistory() }.onFailure { err ->
      warnings += "chat_history:${err.javaClass.simpleName}"
    }
    runCatching { clearSecureStoreMetadata() }.onFailure { err ->
      warnings += "secure_metadata:${err.javaClass.simpleName}"
    }
    runCatching { clearChatStartersSnapshots() }.onFailure { err ->
      warnings += "chat_starters:${err.javaClass.simpleName}"
    }
    runCatching { clearInMemoryChatCaches() }.onFailure { err ->
      warnings += "chat_memory:${err.javaClass.simpleName}"
    }
  }

  private fun clearSpaceBundlesLocked(warnings: MutableList<String>) {
    runCatching { clearSpaceBundles() }.onFailure { err ->
      warnings += "space_bundles:${err.javaClass.simpleName}"
    }
  }

  private fun directoryFileBytes(dir: File): Long {
    if (!dir.isDirectory) return 0L
    return runCatching {
      dir.walkTopDown()
        .filter { it.isFile }
        .sumOf { it.length().coerceAtLeast(0L) }
    }.getOrDefault(0L)
  }

  private fun deleteFilesRecursively(
    root: File,
    keepRoot: Boolean,
    isProtected: (File) -> Boolean,
    onSkipped: () -> Unit,
  ) {
    if (!root.exists()) return
    root.walkBottomUp().forEach { node ->
      if (keepRoot && node == root) return@forEach
      if (node.isFile) {
        if (isProtected(node)) {
          onSkipped()
        } else {
          node.delete()
        }
      } else if (node.isDirectory) {
        val remaining = node.listFiles()
        if (remaining != null && remaining.isEmpty()) {
          node.delete()
        }
      }
    }
  }

  private fun isOlderThan(file: File, nowMs: Long, thresholdMs: Long): Boolean {
    val modified = file.lastModified()
    if (modified <= 0L) return true
    return (nowMs - modified) >= thresholdMs
  }

  companion object {
    internal const val CAMERA_CAPTURE_DIR = "camera-capture"
    internal const val ARTIFACTS_DIR = "xopc-artifacts"
    internal const val ACTIVE_WRITE_GRACE_MS = 5_000L
    internal const val CAMERA_CAPTURE_GRACE_MS = 10L * 60L * 1000L
    internal const val ORPHAN_AGE_MS = 24L * 60L * 60L * 1000L

    internal val DIRECT_CLEAR_CACHE_SUBDIRS = listOf(
      "charts",
      "message-media",
      "WebView",
      "app-updates",
    )

    internal val ALLOWLISTED_ROOT_TEMP_PREFIXES = listOf(
      "xopc-preview-",
      "chat-media-export-",
      "media-preview-",
      "music-export-",
      "video-export-",
      "space-export-",
      "note-preview-",
      "note-clip-",
    )

    private val activeTempPaths = ConcurrentHashMap.newKeySet<String>()

    fun registerActiveTempFile(file: File) {
      activeTempPaths.add(normalizedPath(file))
    }

    fun unregisterActiveTempFile(file: File) {
      activeTempPaths.remove(normalizedPath(file))
    }

    fun isActiveTempFile(file: File): Boolean =
      normalizedPath(file) in activeTempPaths

    internal fun isAllowlistedRootTempFile(name: String): Boolean {
      if (ALLOWLISTED_ROOT_TEMP_PREFIXES.any { name.startsWith(it) }) return true
      return name.startsWith("voice-") && name.endsWith(".audio")
    }

    internal fun isActiveGuardedVoiceFile(name: String): Boolean =
      (name.startsWith("voice-") && name.endsWith(".m4a")) ||
        (name.startsWith("note-recording-") && name.endsWith(".wav")) ||
        (name.startsWith("xopc-speech-") && name.endsWith(".audio"))

    internal fun isArtifactStagingTempFile(name: String): Boolean =
      name.startsWith(".xopc-artifact-") && name.endsWith(".tmp")

    private fun normalizedPath(file: File): String =
      runCatching { file.canonicalPath }.getOrElse { file.absolutePath }

    fun create(
      context: Context,
      chatHistoryDiskUsageBytes: () -> Long,
      clearChatHistory: () -> Unit,
      clearSecureStoreMetadata: () -> Unit,
      clearChatStartersSnapshots: () -> Unit,
      clearInMemoryChatCaches: () -> Unit,
      hasChatMetadataMemoryEntries: () -> Boolean,
      clearMediaMemoryCaches: () -> Unit,
      hasMediaMemoryEntries: () -> Boolean,
      spaceBundleCache: SpaceBundleCache = SpaceBundleCache.shared(context),
    ): MobileCacheManager {
      val app = context.applicationContext
      val dataRoot = app.applicationInfo?.dataDir?.let(::File) ?: app.filesDir.parentFile
      val webViewDefault = dataRoot?.let { File(File(it, "app_webview"), "Default") }
      val webViewDirs = if (webViewDefault != null) {
        listOf(File(webViewDefault, "Cache"), File(webViewDefault, "Code Cache"))
      } else {
        emptyList()
      }
      return MobileCacheManager(
        cacheDir = app.cacheDir,
        filesDir = app.filesDir,
        webViewCacheDirs = webViewDirs,
        chatHistoryDiskUsageBytes = chatHistoryDiskUsageBytes,
        clearChatHistory = clearChatHistory,
        clearSecureStoreMetadata = clearSecureStoreMetadata,
        clearChatStartersSnapshots = clearChatStartersSnapshots,
        clearInMemoryChatCaches = clearInMemoryChatCaches,
        hasChatMetadataMemoryEntries = hasChatMetadataMemoryEntries,
        spaceBundleDiskUsageBytes = spaceBundleCache::diskUsageBytes,
        clearSpaceBundles = spaceBundleCache::clearAll,
        hasSpaceBundleMemoryEntries = spaceBundleCache::hasMemoryEntries,
        clearMediaMemoryCaches = clearMediaMemoryCaches,
        hasMediaMemoryEntries = hasMediaMemoryEntries,
        clearWebViewCache = {
          withContext(Dispatchers.Main.immediate) {
            runCatching {
              WebView(app).apply {
                clearCache(true)
                destroy()
              }
            }
          }
        },
      )
    }
  }
}
