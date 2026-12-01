package ai.xopc.mobile.gateway

import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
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

  fun store(bundle: SpaceBundleManifest, scope: String) {
    val releaseDir = releaseDirectory(scope, bundle.extensionId, bundle.releaseId)
    val stagingDir = File(releaseDir.parentFile ?: rootDir, ".staging-${UUID.randomUUID()}")
    stagingDir.mkdirs()
    try {
      val mimeIndex = JSONObject()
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
      }
      File(stagingDir, "_mime.json").writeText(mimeIndex.toString(), Charsets.UTF_8)

      releaseDir.parentFile?.mkdirs()
      if (releaseDir.exists()) releaseDir.deleteRecursively()
      if (!stagingDir.renameTo(releaseDir)) {
        stagingDir.copyRecursively(releaseDir, overwrite = true)
        stagingDir.deleteRecursively()
      }
    } catch (error: Throwable) {
      stagingDir.deleteRecursively()
      throw error
    }
  }

  fun hasBundle(scope: String, extensionId: String, releaseId: String): Boolean =
    File(releaseDirectory(scope, extensionId, releaseId), "_mime.json").isFile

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
    val mimeMap = runCatching { JSONObject(File(releaseDir, "_mime.json").readText(Charsets.UTF_8)) }.getOrNull()
    val mimeType = mimeMap?.optString(cleanRel)?.takeIf { it.isNotEmpty() } ?: fallbackMimeType(cleanRel)
    return SpaceCachedAsset(file.readBytes(), mimeType)
  }

  fun removeExtension(scope: String, extensionId: String) {
    File(File(rootDir, safeSegment(scope)), safeSegment(extensionId)).deleteRecursively()
  }

  fun removeAll(scope: String) {
    File(rootDir, safeSegment(scope)).deleteRecursively()
  }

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
}
