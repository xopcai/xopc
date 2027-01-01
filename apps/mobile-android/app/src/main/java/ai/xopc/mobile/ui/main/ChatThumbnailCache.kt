package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationMedia
import android.graphics.Bitmap

/**
 * Bounded pure-Kotlin LRU cache for decoded chat thumbnails and their aspect ratios.
 * Prevents off-screen LazyColumn items from flashing placeholders or jumping height when
 * scrolling back up through conversation history.
 */
internal class BoundedMemoryLruCache<K, V>(
  private val maxCost: Int,
  private val costOf: (V) -> Int,
) {
  private val entries = LinkedHashMap<K, V>(32, 0.75f, true)
  private var currentCost = 0

  @Synchronized
  fun get(key: K): V? = entries[key]

  @Synchronized
  fun put(key: K, value: V) {
    val cost = costOf(value).coerceAtLeast(1)
    if (cost > maxCost) {
      entries.remove(key)?.let { currentCost -= costOf(it).coerceAtLeast(1) }
      return
    }
    entries.put(key, value)?.let { previous ->
      currentCost -= costOf(previous).coerceAtLeast(1)
    }
    currentCost += cost
    trimToSize()
  }

  @Synchronized
  fun clear() {
    entries.clear()
    currentCost = 0
  }

  @Synchronized
  fun size(): Int = entries.size

  private fun trimToSize() {
    val iterator = entries.entries.iterator()
    while (currentCost > maxCost && iterator.hasNext()) {
      val eldest = iterator.next()
      currentCost -= costOf(eldest.value).coerceAtLeast(1)
      iterator.remove()
    }
  }
}

internal object ChatThumbnailCache {
  private const val MAX_BITMAP_CACHE_KIB = 24 * 1024
  private const val MIN_BITMAP_CACHE_KIB = 4 * 1024
  private const val MAX_ASPECT_RATIO_ENTRIES = 512

  private val bitmapCacheKib: Int =
    (Runtime.getRuntime().maxMemory() / 1024L / 16L)
      .toInt()
      .coerceIn(MIN_BITMAP_CACHE_KIB, MAX_BITMAP_CACHE_KIB)

  private val bitmaps = BoundedMemoryLruCache<String, Bitmap>(
    maxCost = bitmapCacheKib,
    costOf = { bitmap -> (bitmap.allocationByteCount / 1024).coerceAtLeast(1) },
  )

  private val aspectRatios = BoundedMemoryLruCache<String, Float>(
    maxCost = MAX_ASPECT_RATIO_ENTRIES,
    costOf = { 1 },
  )

  fun mediaIdentity(item: ConversationMedia): String =
    "${item.id}|${item.uri}|${item.workspaceRelativePath.orEmpty()}"

  fun bitmapKey(item: ConversationMedia, maxExtent: Int): String =
    "${mediaIdentity(item)}#$maxExtent"

  fun getBitmap(item: ConversationMedia, maxExtent: Int): Bitmap? {
    val cached = bitmaps.get(bitmapKey(item, maxExtent)) ?: return null
    return cached.takeUnless { it.isRecycled }
  }

  fun putBitmap(item: ConversationMedia, maxExtent: Int, bitmap: Bitmap) {
    if (bitmap.isRecycled) return
    val ratio = bitmap.width.toFloat() / bitmap.height.coerceAtLeast(1)
    if (ratio.isFinite() && ratio > 0f) {
      aspectRatios.put(mediaIdentity(item), ratio)
    }
    bitmaps.put(bitmapKey(item, maxExtent), bitmap)
  }

  fun getAspectRatio(item: ConversationMedia): Float? =
    aspectRatios.get(mediaIdentity(item))

  fun clear() {
    bitmaps.clear()
    aspectRatios.clear()
  }
}

internal fun shouldSuppressTimelinePlacementAnimation(
  hasOlderAnchor: Boolean,
  historyLoadingOlder: Boolean,
  sending: Boolean,
  activeRunId: String?,
  hasLiveText: Boolean,
  showStagedProgress: Boolean,
  showAssistantWaiting: Boolean,
): Boolean = hasOlderAnchor || historyLoadingOlder ||
  ((sending || activeRunId != null) && (hasLiveText || showStagedProgress || showAssistantWaiting))

internal fun shouldAnimateTimelinePlacement(
  motionAllowed: Boolean,
  followBottom: Boolean,
  suppressPlacementAnim: Boolean,
): Boolean = motionAllowed && followBottom && !suppressPlacementAnim

internal fun shouldAnimateTimelineFade(
  motionAllowed: Boolean,
  followBottom: Boolean,
  suppressPlacementAnim: Boolean,
  isLive: Boolean,
): Boolean = motionAllowed && followBottom && !suppressPlacementAnim && isLive
