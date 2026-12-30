package ai.xopc.mobile.gateway

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

data class OptimizedImageUpload(
  val name: String,
  val mimeType: String,
  val bytes: ByteArray,
  val optimized: Boolean,
)

/**
 * Downscales and re-encodes large raster images before upload so camera and gallery photos
 * transfer quickly while preserving small web-safe images and animated/vector assets.
 */
object ImageUploadOptimizer {
  const val TARGET_BYTES = 2 * 1024 * 1024
  const val SKIP_BELOW_BYTES = 512 * 1024
  const val MAX_DIMENSION = 2048
  const val MAX_SOURCE_BYTES = 64 * 1024 * 1024

  private val WEB_SAFE_MIMES = setOf("image/jpeg", "image/png", "image/webp")
  private val SKIP_MIMES = setOf("image/gif", "image/svg+xml")

  fun normalizedMime(mimeType: String?, fileName: String): String {
    val cleaned = mimeType?.substringBefore(';')?.trim()?.lowercase().orEmpty()
    if (cleaned.startsWith("image/")) return cleaned
    return when (fileName.substringAfterLast('.', "").lowercase()) {
      "jpg", "jpeg" -> "image/jpeg"
      "png" -> "image/png"
      "webp" -> "image/webp"
      "gif" -> "image/gif"
      "svg", "svgz" -> "image/svg+xml"
      "heic" -> "image/heic"
      "heif" -> "image/heif"
      "bmp" -> "image/bmp"
      "tif", "tiff" -> "image/tiff"
      "avif" -> "image/avif"
      else -> cleaned
    }
  }

  fun isWebSafeMime(mimeType: String): Boolean = mimeType.lowercase() in WEB_SAFE_MIMES

  fun isOptimizableRasterImage(mimeType: String?, fileName: String): Boolean {
    val mime = normalizedMime(mimeType, fileName)
    if (mime in SKIP_MIMES) return false
    return mime.startsWith("image/")
  }

  fun computeFitDimensions(width: Int, height: Int, maxDimension: Int): Pair<Int, Int> {
    val safeW = max(1, width)
    val safeH = max(1, height)
    val longest = max(safeW, safeH)
    if (longest <= maxDimension) return safeW to safeH
    val scale = maxDimension.toDouble() / longest.toDouble()
    return max(1, (safeW * scale).roundToInt()) to max(1, (safeH * scale).roundToInt())
  }

  fun computeInSampleSize(width: Int, height: Int, maxDimension: Int): Int {
    var sample = 1
    while (max(width / (sample * 2), height / (sample * 2)) >= maxDimension) {
      sample *= 2
    }
    return sample
  }

  fun replaceImageExtension(fileName: String, targetMimeType: String): String {
    val ext = when (targetMimeType.lowercase()) {
      "image/webp" -> "webp"
      "image/jpeg" -> "jpg"
      "image/png" -> "png"
      else -> return fileName
    }
    val trimmed = fileName.trim().ifEmpty { "image" }
    val dot = trimmed.lastIndexOf('.')
    return if (dot > 0 && dot < trimmed.length - 1) "${trimmed.substring(0, dot)}.$ext" else "$trimmed.$ext"
  }

  fun optimizeUriForQuality(
    resolver: ContentResolver,
    uri: Uri,
    name: String,
    mimeType: String,
    rawBytes: ByteArray,
    quality: NetworkQuality = XopcNetBridge.currentQuality(),
    hardMaxBytes: Int = TARGET_BYTES,
  ): OptimizedImageUpload {
    val target = AdaptiveNetworkPolicy.forQuality(quality).imageTarget
    val effectiveTargetBytes = minOf(target.targetBytes, hardMaxBytes)
    val skipBelow = if (quality == NetworkQuality.POOR) minOf(SKIP_BELOW_BYTES, effectiveTargetBytes) else SKIP_BELOW_BYTES
    return optimizeUri(
      resolver = resolver,
      uri = uri,
      name = name,
      mimeType = mimeType,
      rawBytes = rawBytes,
      targetBytes = effectiveTargetBytes,
      maxDimension = target.maxDimension,
      hardMaxBytes = hardMaxBytes,
      skipBelowBytes = skipBelow,
    )
  }

  fun optimizeUri(
    resolver: ContentResolver,
    uri: Uri,
    name: String,
    mimeType: String,
    rawBytes: ByteArray,
    targetBytes: Int = TARGET_BYTES,
    maxDimension: Int = MAX_DIMENSION,
    hardMaxBytes: Int = TARGET_BYTES,
    skipBelowBytes: Int = SKIP_BELOW_BYTES,
  ): OptimizedImageUpload {
    val normalized = normalizedMime(mimeType, name)
    if (rawBytes.isEmpty() || rawBytes.size > MAX_SOURCE_BYTES || !isOptimizableRasterImage(normalized, name)) {
      return OptimizedImageUpload(name, mimeType, rawBytes, optimized = false)
    }
    val webSafe = isWebSafeMime(normalized)
    if (webSafe && skipBelowBytes > 0 && rawBytes.size <= skipBelowBytes && rawBytes.size <= targetBytes) {
      return OptimizedImageUpload(name, normalized, rawBytes, optimized = false)
    }

    val decoded = runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        decodeWithImageDecoder(resolver, uri, maxDimension)
      } else {
        decodeWithBitmapFactory(rawBytes, maxDimension)
      }
    }.getOrNull() ?: runCatching { decodeWithBitmapFactory(rawBytes, maxDimension) }.getOrNull()
      ?: return OptimizedImageUpload(name, mimeType, rawBytes, optimized = false)

    val (bitmap, origWidth, origHeight) = decoded
    try {
      val longest = max(origWidth, origHeight)
      if (webSafe && rawBytes.size <= targetBytes && longest in 1..maxDimension) {
        return OptimizedImageUpload(name, normalized, rawBytes, optimized = false)
      }
      return encodeBest(bitmap, name, normalized, rawBytes, webSafe, targetBytes, maxDimension, hardMaxBytes)
    } finally {
      if (!bitmap.isRecycled) bitmap.recycle()
    }
  }

  private fun decodeWithImageDecoder(
    resolver: ContentResolver,
    uri: Uri,
    maxDimension: Int,
  ): Triple<Bitmap, Int, Int>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
    var origW = 0
    var origH = 0
    val source = ImageDecoder.createSource(resolver, uri)
    val bitmap = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
      origW = info.size.width
      origH = info.size.height
      val (targetW, targetH) = computeFitDimensions(origW, origH, maxDimension)
      decoder.setTargetSize(targetW, targetH)
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    return Triple(bitmap, origW, origH)
  }

  private fun decodeWithBitmapFactory(bytes: ByteArray, maxDimension: Int): Triple<Bitmap, Int, Int>? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val options = BitmapFactory.Options().apply {
      inSampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, maxDimension)
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
    val (targetW, targetH) = computeFitDimensions(decoded.width, decoded.height, maxDimension)
    val scaled = if (decoded.width > targetW || decoded.height > targetH) {
      val resized = Bitmap.createScaledBitmap(decoded, targetW, targetH, true)
      if (resized !== decoded) decoded.recycle()
      resized
    } else {
      decoded
    }
    return Triple(scaled, bounds.outWidth, bounds.outHeight)
  }

  private fun encodeBest(
    initialBitmap: Bitmap,
    name: String,
    normalizedMime: String,
    originalBytes: ByteArray,
    webSafe: Boolean,
    targetBytes: Int,
    maxDimension: Int,
    hardMaxBytes: Int,
  ): OptimizedImageUpload {
    val useWebP = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    val format = if (useWebP) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.JPEG
    val targetMime = if (useWebP) "image/webp" else "image/jpeg"

    val attempts = listOf(
      maxDimension to 85,
      maxDimension to 74,
      max(512, (maxDimension * 0.75).roundToInt()) to 68,
      max(512, (maxDimension * 0.60).roundToInt()) to 60,
      max(384, (maxDimension * 0.50).roundToInt()) to 50,
      max(256, (maxDimension * 0.35).roundToInt()) to 42,
    )

    var best: ByteArray? = null
    var working: Bitmap = initialBitmap
    try {
      for ((dim, quality) in attempts) {
        val (fitW, fitH) = computeFitDimensions(working.width, working.height, dim)
        if (working.width > fitW || working.height > fitH) {
          val next = Bitmap.createScaledBitmap(working, fitW, fitH, true)
          if (working !== initialBitmap && !working.isRecycled) working.recycle()
          working = next
        }
        val out = ByteArrayOutputStream()
        if (!working.compress(format, quality, out)) continue
        val candidate = out.toByteArray()
        if (candidate.isEmpty()) continue
        if (best == null || candidate.size < best.size) {
          best = candidate
        }
        if (candidate.size <= targetBytes) break
      }
    } finally {
      if (working !== initialBitmap && !working.isRecycled) working.recycle()
    }

    val finalBytes = best ?: return OptimizedImageUpload(name, normalizedMime, originalBytes, optimized = false)
    val mustConvert = !webSafe || originalBytes.size > hardMaxBytes
    if (!mustConvert && finalBytes.size >= originalBytes.size) {
      return OptimizedImageUpload(name, normalizedMime, originalBytes, optimized = false)
    }
    return OptimizedImageUpload(
      name = replaceImageExtension(name, targetMime),
      mimeType = targetMime,
      bytes = finalBytes,
      optimized = true,
    )
  }
}
