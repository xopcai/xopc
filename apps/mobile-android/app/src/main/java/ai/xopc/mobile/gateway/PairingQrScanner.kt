package ai.xopc.mobile.gateway

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.multi.qrcode.QRCodeMultiReader
import com.google.zxing.qrcode.QRCodeReader

/** Decodes a camera frame or local image file locally. Pairing invitations must never be logged or persisted here. */
object PairingQrScanner {
  private const val MAX_IMAGE_EDGE = 2560
  private const val MAX_IMAGE_PIXELS = 6_500_000L
  private const val DOWNSCALE_FALLBACK_MIN_EDGE = 1000

  fun decode(
    context: Context,
    uri: Uri,
    prefer: (String) -> Boolean = { true },
  ): String? {
    val bitmap = runCatching {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
      val sample = computeSampleSize(bounds.outWidth, bounds.outHeight)
      context.contentResolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(
          it,
          null,
          BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
          },
        )
      }
    }.getOrNull() ?: return null
    return try {
      decodeImage(bitmap, prefer)
    } finally {
      bitmap.recycle()
    }
  }

  internal fun computeSampleSize(width: Int, height: Int): Int {
    var sample = 1
    while (
      maxOf(width, height) / sample > MAX_IMAGE_EDGE ||
      (width / sample).toLong() * (height / sample).toLong() > MAX_IMAGE_PIXELS
    ) {
      sample *= 2
    }
    return sample
  }

  internal fun decode(bitmap: Bitmap): String? =
    decodeBitmap(bitmap, thorough = false, prefer = { true })

  internal fun decodeImage(
    bitmap: Bitmap,
    prefer: (String) -> Boolean = { true },
  ): String? {
    var fallback: String? = null
    decodeBitmap(bitmap, thorough = true, prefer = prefer)?.let { value ->
      if (prefer(value)) return value
      fallback = value
    }
    if (maxOf(bitmap.width, bitmap.height) > DOWNSCALE_FALLBACK_MIN_EDGE) {
      val scaled = runCatching {
        Bitmap.createScaledBitmap(
          bitmap,
          maxOf(1, bitmap.width / 2),
          maxOf(1, bitmap.height / 2),
          true,
        )
      }.getOrNull()
      if (scaled != null) {
        try {
          decodeBitmap(scaled, thorough = true, prefer = prefer)?.let { value ->
            if (prefer(value)) return value
            if (fallback == null) fallback = value
          }
        } finally {
          if (scaled !== bitmap) scaled.recycle()
        }
      }
    }
    return fallback
  }

  private fun decodeBitmap(
    bitmap: Bitmap,
    thorough: Boolean,
    prefer: (String) -> Boolean,
  ): String? {
    var fallback: String? = null
    for (degrees in intArrayOf(0, 90, 180, 270)) {
      val candidate = if (degrees == 0) bitmap else Bitmap.createBitmap(
        bitmap,
        0,
        0,
        bitmap.width,
        bitmap.height,
        Matrix().apply { postRotate(degrees.toFloat()) },
        true,
      )
      try {
        val pixels = IntArray(candidate.width * candidate.height)
        candidate.getPixels(pixels, 0, candidate.width, 0, 0, candidate.width, candidate.height)
        val hasTransparency = thorough && candidate.hasAlpha() && hasTransparentPixel(pixels)
        val primaryPixels = if (hasTransparency) compositePixelsOnto(pixels, 0xffffff) else pixels
        decodePixels(candidate.width, candidate.height, primaryPixels, thorough = thorough, prefer = prefer)?.let { value ->
          if (prefer(value)) return value
          if (fallback == null) fallback = value
        }
        if (hasTransparency) {
          val darkPixels = compositePixelsOnto(pixels, 0x000000)
          decodePixels(candidate.width, candidate.height, darkPixels, thorough = thorough, prefer = prefer)?.let { value ->
            if (prefer(value)) return value
            if (fallback == null) fallback = value
          }
        }
      } finally {
        if (candidate !== bitmap) candidate.recycle()
      }
    }
    return fallback
  }

  internal fun hasTransparentPixel(pixels: IntArray): Boolean {
    for (pixel in pixels) {
      if (((pixel ushr 24) and 0xff) < 0xff) return true
    }
    return false
  }

  internal fun compositePixelsOnto(pixels: IntArray, backgroundRgb: Int): IntArray {
    val bgR = (backgroundRgb ushr 16) and 0xff
    val bgG = (backgroundRgb ushr 8) and 0xff
    val bgB = backgroundRgb and 0xff
    return IntArray(pixels.size) { index ->
      val pixel = pixels[index]
      val alpha = (pixel ushr 24) and 0xff
      if (alpha == 0xff) {
        pixel
      } else {
        val invAlpha = 255 - alpha
        val r = (((pixel ushr 16) and 0xff) * alpha + bgR * invAlpha) / 255
        val g = (((pixel ushr 8) and 0xff) * alpha + bgG * invAlpha) / 255
        val b = ((pixel and 0xff) * alpha + bgB * invAlpha) / 255
        (0xff shl 24) or (r shl 16) or (g shl 8) or b
      }
    }
  }

  internal fun decodePixels(
    width: Int,
    height: Int,
    pixels: IntArray,
    thorough: Boolean = false,
    prefer: (String) -> Boolean = { true },
  ): String? {
    val source = RGBLuminanceSource(width, height, pixels)
    val hints = mapOf(
      DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
      DecodeHintType.TRY_HARDER to true,
      DecodeHintType.CHARACTER_SET to "UTF-8",
    )
    var fallback: String? = null
    fun consider(value: String?): String? {
      if (value.isNullOrBlank()) return null
      if (prefer(value)) return value
      if (fallback == null) fallback = value
      return null
    }
    val inverted = source.invert()
    runCatching { QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), hints).text }
      .getOrNull()?.let { consider(it)?.let { matched -> return matched } }
    runCatching { QRCodeReader().decode(BinaryBitmap(HybridBinarizer(inverted)), hints).text }
      .getOrNull()?.let { consider(it)?.let { matched -> return matched } }
    if (thorough) {
      runCatching { QRCodeReader().decode(BinaryBitmap(GlobalHistogramBinarizer(source)), hints).text }
        .getOrNull()?.let { consider(it)?.let { matched -> return matched } }
      runCatching { QRCodeReader().decode(BinaryBitmap(GlobalHistogramBinarizer(inverted)), hints).text }
        .getOrNull()?.let { consider(it)?.let { matched -> return matched } }
      val multiSources = listOf(
        BinaryBitmap(HybridBinarizer(source)),
        BinaryBitmap(GlobalHistogramBinarizer(source)),
        BinaryBitmap(HybridBinarizer(inverted)),
        BinaryBitmap(GlobalHistogramBinarizer(inverted)),
      )
      for (binary in multiSources) {
        val results = runCatching { QRCodeMultiReader().decodeMultiple(binary, hints) }.getOrNull() ?: continue
        for (result in results) {
          consider(result.text)?.let { matched -> return matched }
        }
      }
    }
    return fallback
  }
}
