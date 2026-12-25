package ai.xopc.mobile.gateway

import android.content.Context
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

class SpaceBundleCacheException(message: String) : Exception(message)

data class SpaceCachedAsset(
  val bytes: ByteArray,
  val mimeType: String,
)

/**
 * Verifies SHA-256 checksums and atomically caches Space static bundles isolated by gateway scope.
 */
class SpaceBundleCache(private val rootDir: File) {
  private val mimeIndexCache = ConcurrentHashMap<String, Map<String, String>>()
  private val entrypointCache = ConcurrentHashMap<String, String>()

  fun store(bundle: SpaceBundleManifest, scope: String) {
    val releaseDir = releaseDirectory(scope, bundle.extensionId, bundle.releaseId)
    val stagingDir = File(releaseDir.parentFile ?: rootDir, ".staging-${UUID.randomUUID()}")
    stagingDir.mkdirs()
    try {
      val mimeIndex = JSONObject()
      val mimeMap = LinkedHashMap<String, String>()
      for (file in bundle.files) {
        val cleanRel = sanitizeRelativePath(file.path)
        val rawBytes = if (file.encoding == "base64") {
          try {
            Base64.getDecoder().decode(file.content)
          } catch (_: IllegalArgumentException) {
            throw SpaceBundleCacheException("Invalid base64 payload for $cleanRel")
          }
        } else {
          file.content.toByteArray(Charsets.UTF_8)
        }
        val actualHash = sha256Hex(rawBytes)
        if (!actualHash.equals(file.sha256, ignoreCase = true)) {
          throw SpaceBundleCacheException("Checksum mismatch for $cleanRel")
        }
        val target = File(stagingDir, cleanRel)
        target.parentFile?.mkdirs()
        target.writeBytes(rawBytes)
        mimeIndex.put(cleanRel, file.mimeType)
        mimeMap[cleanRel] = file.mimeType
      }
      val cleanEntrypoint = runCatching { sanitizeRelativePath(bundle.entrypoint) }.getOrDefault("ui/index.html")
      File(stagingDir, "_mime.json").writeText(mimeIndex.toString(), Charsets.UTF_8)
      File(stagingDir, "_meta.json").writeText(JSONObject().put("entrypoint", cleanEntrypoint).toString(), Charsets.UTF_8)

      releaseDir.parentFile?.mkdirs()
      if (releaseDir.exists()) releaseDir.deleteRecursively()
      if (!stagingDir.renameTo(releaseDir)) {
        stagingDir.copyRecursively(releaseDir, overwrite = true)
        stagingDir.deleteRecursively()
      }
      val key = cacheKey(scope, bundle.extensionId, bundle.releaseId)
      mimeIndexCache[key] = mimeMap
      entrypointCache[key] = cleanEntrypoint
    } catch (error: Throwable) {
      stagingDir.deleteRecursively()
      throw error
    }
  }

  fun hasBundle(scope: String, extensionId: String, releaseId: String): Boolean =
    File(releaseDirectory(scope, extensionId, releaseId), "_mime.json").isFile

  fun readEntrypoint(scope: String, extensionId: String, releaseId: String): String {
    val key = cacheKey(scope, extensionId, releaseId)
    entrypointCache[key]?.let { return it }
    val metaFile = File(releaseDirectory(scope, extensionId, releaseId), "_meta.json")
    val resolved = runCatching {
      val raw = JSONObject(metaFile.readText(Charsets.UTF_8)).optString("entrypoint")
      sanitizeRelativePath(raw)
    }.getOrNull() ?: "ui/index.html"
    entrypointCache[key] = resolved
    return resolved
  }

  fun readAsset(
    scope: String,
    extensionId: String,
    releaseId: String,
    relativePath: String,
  ): SpaceCachedAsset? {
    val cleanRel = runCatching { sanitizeRelativePath(relativePath) }.getOrNull() ?: return null
    val releaseDir = releaseDirectory(scope, extensionId, releaseId)
    val file = File(releaseDir, cleanRel)
    if (!file.isFile) return null
    val key = cacheKey(scope, extensionId, releaseId)
    val mimeMap = mimeIndexCache.getOrPut(key) {
      val loaded = LinkedHashMap<String, String>()
      val obj = runCatching { JSONObject(File(releaseDir, "_mime.json").readText(Charsets.UTF_8)) }.getOrNull()
      if (obj != null) {
        val keys = obj.keys()
        while (keys.hasNext()) {
          val k = keys.next()
          val v = obj.optString(k)
          if (v.isNotEmpty()) loaded[k] = v
        }
      }
      loaded
    }
    val mimeType = mimeMap[cleanRel] ?: fallbackMimeType(cleanRel)
    return SpaceCachedAsset(file.readBytes(), mimeType)
  }

  fun removeExtension(scope: String, extensionId: String) {
    val prefix = "${safeSegment(scope)}|${safeSegment(extensionId)}|"
    mimeIndexCache.keys.removeIf { it.startsWith(prefix) }
    entrypointCache.keys.removeIf { it.startsWith(prefix) }
    File(File(rootDir, safeSegment(scope)), safeSegment(extensionId)).deleteRecursively()
  }

  fun removeAll(scope: String) {
    val prefix = "${safeSegment(scope)}|"
    mimeIndexCache.keys.removeIf { it.startsWith(prefix) }
    entrypointCache.keys.removeIf { it.startsWith(prefix) }
    File(rootDir, safeSegment(scope)).deleteRecursively()
  }

  fun diskUsageBytes(): Long {
    if (!rootDir.exists()) return 0L
    return rootDir.walkTopDown()
      .filter { it.isFile }
      .sumOf { it.length().coerceAtLeast(0L) }
  }

  fun clearAll() {
    mimeIndexCache.clear()
    entrypointCache.clear()
    if (rootDir.exists()) {
      rootDir.deleteRecursively()
    }
  }

  fun hasMemoryEntries(): Boolean = mimeIndexCache.isNotEmpty() || entrypointCache.isNotEmpty()

  private fun cacheKey(scope: String, extensionId: String, releaseId: String): String =
    "${safeSegment(scope)}|${safeSegment(extensionId)}|${safeSegment(releaseId)}"

  private fun releaseDirectory(scope: String, extensionId: String, releaseId: String): File =
    File(File(File(rootDir, safeSegment(scope)), safeSegment(extensionId)), safeSegment(releaseId))

  private fun safeSegment(raw: String): String =
    raw.map { if (it.isLetterOrDigit() || it == '-' || it == '_') it else '_' }
      .joinToString("")
      .ifEmpty { "default" }

  private fun sanitizeRelativePath(raw: String): String {
    val trimmed = raw.trim('/')
    val segments = trimmed.split('/').filter { it.isNotEmpty() }
    if (segments.isEmpty() || segments.first() != "ui" || segments.any { it == ".." || it.startsWith(".") }) {
      throw SpaceBundleCacheException("Invalid asset path: $raw")
    }
    return segments.joinToString("/")
  }

  private fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

  private fun fallbackMimeType(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
    "html" -> "text/html; charset=utf-8"
    "css" -> "text/css; charset=utf-8"
    "js", "mjs" -> "application/javascript; charset=utf-8"
    "json" -> "application/json; charset=utf-8"
    "svg" -> "image/svg+xml"
    "png" -> "image/png"
    "jpg", "jpeg" -> "image/jpeg"
    else -> "application/octet-stream"
  }

  companion object {
    const val DIR_NAME = "xopc-space-bundles"

    @Volatile
    private var sharedInstance: SpaceBundleCache? = null

    fun shared(context: Context): SpaceBundleCache {
      sharedInstance?.let { return it }
      return synchronized(this) {
        sharedInstance ?: SpaceBundleCache(File(context.applicationContext.filesDir, DIR_NAME)).also {
          sharedInstance = it
        }
      }
    }
  }
}
