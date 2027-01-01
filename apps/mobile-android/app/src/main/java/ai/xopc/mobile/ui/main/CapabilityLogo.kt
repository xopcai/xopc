package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.XopcLinkLoopback
import ai.xopc.mobile.gateway.withLoopbackNoProxy
import ai.xopc.mobile.theme.themedCorners
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.caverock.androidsvg.PreserveAspectRatio
import com.caverock.androidsvg.RenderOptions
import com.caverock.androidsvg.SVG
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

private const val LOGO_LIMIT = 512 * 1024L
private const val SVG_RENDER_SIZE = 128
private val logoCache = LruCache<String, Bitmap>(96)

internal fun clearCapabilityLogoCache() {
  logoCache.evictAll()
}

internal fun hasCapabilityLogoCacheEntries(): Boolean = logoCache.size() > 0
private val logoHttp = OkHttpClient.Builder()
  .withLoopbackNoProxy()
  .followRedirects(false)
  .followSslRedirects(false)
  .callTimeout(8, TimeUnit.SECONDS)
  .build()
private val logoPath = Regex("^/(connector-icons|channel-icons)/[a-z0-9_%.-]+(/[a-z0-9_%.-]+)?$", RegexOption.IGNORE_CASE)
private val encodedSeparator = Regex("%(2e|2f|5c)", RegexOption.IGNORE_CASE)
private val inlineLogo = Regex("^data:image/(svg\\+xml|png|webp);base64,")
private val latinInitials = Regex("^[A-Za-z0-9]{1,2}")
private val svgRoot = Regex("<svg(?:\\s|>)", RegexOption.IGNORE_CASE)
private val svgEntities = Regex("<!(DOCTYPE|ENTITY)\\b", RegexOption.IGNORE_CASE)

private fun logoSource(reference: String?, origin: String?): String? {
  if (reference.isNullOrBlank()) return null
  if (reference.length <= 176_000 && inlineLogo.containsMatchIn(reference)) return reference
  if (origin != null && logoPath.matches(reference) && !reference.contains("..") && !encodedSeparator.containsMatchIn(reference)) {
    val normalizedOrigin = origin.trimEnd('/')
    if (normalizedOrigin.startsWith("https://") || XopcLinkLoopback.guard(normalizedOrigin) != null) {
      return normalizedOrigin + reference
    }
  }
  return reference.takeIf { it.length <= 2048 && '\\' !in it }?.toHttpUrlOrNull()
    ?.takeIf { it.isHttps && it.username.isEmpty() && it.password.isEmpty() }?.toString()
}

internal data class SvgCanvasPlan(
  val syntheticViewBoxWidth: Float?,
  val syntheticViewBoxHeight: Float?,
  val documentWidth: Float,
  val documentHeight: Float,
  val applyDefaultPreserveAspectRatio: Boolean,
)

internal fun planSvgCanvas(
  viewBoxWidth: Float?,
  viewBoxHeight: Float?,
  documentWidth: Float,
  documentHeight: Float,
  hasPreserveAspectRatio: Boolean,
  targetSize: Int = SVG_RENDER_SIZE,
): SvgCanvasPlan {
  val hasValidViewBox = viewBoxWidth != null && viewBoxHeight != null &&
    viewBoxWidth.isFinite() && viewBoxHeight.isFinite() &&
    viewBoxWidth > 0f && viewBoxHeight > 0f
  val synthesizeViewBox = !hasValidViewBox &&
    documentWidth.isFinite() && documentHeight.isFinite() &&
    documentWidth > 0f && documentHeight > 0f
  val target = targetSize.toFloat()
  return SvgCanvasPlan(
    syntheticViewBoxWidth = if (synthesizeViewBox) documentWidth else null,
    syntheticViewBoxHeight = if (synthesizeViewBox) documentHeight else null,
    documentWidth = target,
    documentHeight = target,
    applyDefaultPreserveAspectRatio = !hasPreserveAspectRatio,
  )
}

internal fun prepareSvgForCanvas(svg: SVG, targetSize: Int = SVG_RENDER_SIZE) {
  val viewBox = svg.documentViewBox
  val plan = planSvgCanvas(
    viewBoxWidth = viewBox?.width(),
    viewBoxHeight = viewBox?.height(),
    documentWidth = svg.documentWidth,
    documentHeight = svg.documentHeight,
    hasPreserveAspectRatio = svg.documentPreserveAspectRatio != null,
    targetSize = targetSize,
  )
  if (plan.syntheticViewBoxWidth != null && plan.syntheticViewBoxHeight != null) {
    svg.setDocumentViewBox(0f, 0f, plan.syntheticViewBoxWidth, plan.syntheticViewBoxHeight)
  }
  svg.setDocumentWidth(plan.documentWidth)
  svg.setDocumentHeight(plan.documentHeight)
  if (plan.applyDefaultPreserveAspectRatio) {
    svg.setDocumentPreserveAspectRatio(PreserveAspectRatio.LETTERBOX)
  }
}

private fun loadLogo(source: String): Bitmap? {
  val bytes = if (source.startsWith("data:")) Base64.getDecoder().decode(source.substringAfter(','))
  else {
    val request = Request.Builder().url(source).apply {
      XopcLinkLoopback.mediaHeaders(source).forEach { (name, value) -> header(name, value) }
    }.build()
    logoHttp.newCall(request).execute().use { response ->
      val body = response.body ?: return null
      if (!response.isSuccessful || body.contentLength() > LOGO_LIMIT || body.source().request(LOGO_LIMIT + 1)) return null
      body.bytes()
    }
  }
  val text = bytes.decodeToString()
  if (svgRoot.containsMatchIn(text)) {
    if (svgEntities.containsMatchIn(text)) return null
    val svg = SVG.getFromString(text)
    prepareSvgForCanvas(svg, SVG_RENDER_SIZE)
    val bitmap = Bitmap.createBitmap(SVG_RENDER_SIZE, SVG_RENDER_SIZE, Bitmap.Config.ARGB_8888)
    val options = RenderOptions.create().viewPort(0f, 0f, SVG_RENDER_SIZE.toFloat(), SVG_RENDER_SIZE.toFloat())
    svg.renderToCanvas(Canvas(bitmap), options)
    return bitmap
  }
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  val dimension = maxOf(bounds.outWidth, bounds.outHeight)
  if (dimension !in 1..4096) return null
  val options = BitmapFactory.Options().apply {
    inSampleSize = Integer.highestOneBit((dimension / 128).coerceAtLeast(1))
  }
  return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

@Composable
internal fun CapabilityLogo(
  reference: String?,
  origin: String?,
  label: String,
  fallback: Int,
  extent: Dp = 48.dp,
  shape: Shape? = null,
  fallbackIconSize: Dp = extent * 0.43f,
) {
  val source = logoSource(reference, origin)
  val bitmap by key(source) {
    produceState(source?.let(logoCache::get)) {
      value = if (source == null) null else logoCache.get(source) ?: runInterruptible(Dispatchers.IO) {
        try { loadLogo(source)?.also { logoCache.put(source, it) } }
        catch (_: Exception) { null }
      }
    }
  }
  val colors = MaterialTheme.colorScheme
  val artwork = bitmap
  val tile = if (artwork == null) colors.primaryContainer
    else if (colors.background.luminance() < 0.5f) Color(0xFFF2F5F9) else colors.surfaceContainerLow
  Box(Modifier.size(extent).background(tile, shape ?: themedCorners(14)), contentAlignment = Alignment.Center) {
    if (artwork != null) {
      Image(artwork.asImageBitmap(), null, Modifier.size(extent * 0.65f).testTag("capability-brand-loaded"))
    } else {
      val word = label.trim()
      val initials = latinInitials.find(word)?.value?.uppercase()
        ?: word.takeIf(String::isNotEmpty)?.let { String(Character.toChars(it.codePointAt(0))) }
      if (initials == null) ActionIcon(fallback, color = colors.primary, size = fallbackIconSize)
      else Text(initials, color = colors.onPrimaryContainer, fontSize = (extent.value * 0.39f).sp)
    }
  }
}

@Composable
internal fun SpaceAppIcon(
  iconUrl: String?,
  icon: String?,
  label: String,
  seed: String,
  size: Dp = 26.dp,
  cornerRadius: Dp = 7.dp,
) {
  val source = logoSource(iconUrl, origin = null)
  val bitmap by key(source) {
    produceState(source?.let(logoCache::get)) {
      value = if (source == null) null else logoCache.get(source) ?: runInterruptible(Dispatchers.IO) {
        try { loadLogo(source)?.also { logoCache.put(source, it) } }
        catch (_: Exception) { null }
      }
    }
  }
  val scheme = MaterialTheme.colorScheme
  val (badgeBg, badgeFg) = BottomTabLayoutEditor.spaceBadgeColors(seed, scheme)
  val artwork = bitmap
  val shape = RoundedCornerShape(cornerRadius)
  if (artwork != null) {
    Image(
      bitmap = artwork.asImageBitmap(),
      contentDescription = null,
      contentScale = ContentScale.Crop,
      modifier = Modifier.size(size).clip(shape),
    )
  } else {
    val glyph = icon?.trim().orEmpty()
    Box(
      modifier = Modifier.size(size).clip(shape).background(badgeBg),
      contentAlignment = Alignment.Center,
    ) {
      if (glyph.isNotEmpty()) {
        Text(
          text = glyph,
          fontSize = (size.value * 0.54f).sp,
        )
      } else {
        val word = label.trim()
        val initial = word.takeIf(String::isNotEmpty)
          ?.let { String(Character.toChars(it.codePointAt(0))).uppercase() }
          ?: "A"
        Text(
          text = initial,
          fontSize = (size.value * 0.44f).sp,
          fontWeight = FontWeight.Bold,
          color = badgeFg,
        )
      }
    }
  }
}
