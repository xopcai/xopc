package ai.xopc.mobile.ui.main

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal data class RecordingTimestampRef(
  val clipIndex: Int,
  val seconds: Int,
  val raw: String,
)

internal val RECORDING_TIMESTAMP_REF_REGEX = Regex(
  """\[(?:录音|Clip\s*)(\d+)\s*[·•]\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\]""",
  RegexOption.IGNORE_CASE,
)

private val HEADING_PRESENT_REGEX = Regex("""^\s{0,3}#{1,6}\s+\S""")
private val FENCE_OPEN_LINE_REGEX = Regex("""^\s{0,3}(`{3,}|~{3,})(.*)$""")
private val FENCE_CLOSE_LINE_REGEX = Regex("""^\s{0,3}(`{3,}|~{3,})\s*$""")
private val BLOCK_PREFIX_STRIP_REGEX = Regex("""^\s*(?:#{1,6}\s+|[-+*]\s+\[[ xX]\]\s*|[-+*]\s+|\d+[.)]\s+|>\s*(?:\[![A-Za-z]+\]\s*)?)""")

/**
 * Tracks CommonMark fenced code block state across lines.
 * Returns `(nextFenceToken, isFenceDelimiterLine)`.
 */
internal fun updateMarkdownFenceState(currentFence: String, line: String): Pair<String, Boolean> {
  if (currentFence.isEmpty()) {
    val openMatch = FENCE_OPEN_LINE_REGEX.matchEntire(line) ?: return "" to false
    val token = openMatch.groupValues[1]
    val info = openMatch.groupValues[2]
    // CommonMark 4.5: backtick code fence info strings cannot contain backtick characters
    // (otherwise a line like ```inline``` is inline code, not a fenced block opener).
    if (token[0] == '`' && info.contains('`')) return "" to false
    return token to true
  }
  val closeMatch = FENCE_CLOSE_LINE_REGEX.matchEntire(line)
  if (closeMatch != null) {
    val token = closeMatch.groupValues[1]
    if (token[0] == currentFence[0] && token.length >= currentFence.length) {
      return "" to true
    }
  }
  return currentFence to false
}

/**
 * Formats a note timestamp into a calm human-readable relative label without seconds:
 * - Today: `今天 HH:mm` / `Today HH:mm`
 * - Yesterday: `昨天 HH:mm` / `Yesterday HH:mm`
 * - Same year: `M月d日 HH:mm` / `MMM d, HH:mm`
 * - Other year: `yyyy年M月d日 HH:mm` / `MMM d, yyyy HH:mm`
 */
internal fun formatNoteRelativeTimestamp(
  timestampMs: Long,
  isChinese: Boolean,
  nowMs: Long = System.currentTimeMillis(),
  timeZone: TimeZone = TimeZone.getDefault(),
): String {
  if (timestampMs <= 0L) return ""
  val targetCal = Calendar.getInstance(timeZone).apply { timeInMillis = timestampMs }
  val nowCal = Calendar.getInstance(timeZone).apply { timeInMillis = nowMs }
  val yesterdayCal = Calendar.getInstance(timeZone).apply {
    timeInMillis = nowMs
    add(Calendar.DAY_OF_YEAR, -1)
  }
  val timeFormat = SimpleDateFormat("HH:mm", Locale.US).apply { this.timeZone = timeZone }
  val date = Date(timestampMs)
  val hhmm = timeFormat.format(date)

  val isSameDay = targetCal.get(Calendar.YEAR) == nowCal.get(Calendar.YEAR) &&
    targetCal.get(Calendar.DAY_OF_YEAR) == nowCal.get(Calendar.DAY_OF_YEAR)
  if (isSameDay) {
    return if (isChinese) "今天 $hhmm" else "Today $hhmm"
  }

  val isYesterday = targetCal.get(Calendar.YEAR) == yesterdayCal.get(Calendar.YEAR) &&
    targetCal.get(Calendar.DAY_OF_YEAR) == yesterdayCal.get(Calendar.DAY_OF_YEAR)
  if (isYesterday) {
    return if (isChinese) "昨天 $hhmm" else "Yesterday $hhmm"
  }

  val isSameYear = targetCal.get(Calendar.YEAR) == nowCal.get(Calendar.YEAR)
  return if (isSameYear) {
    if (isChinese) {
      val fmt = SimpleDateFormat("M月d日 HH:mm", Locale.CHINA).apply { this.timeZone = timeZone }
      fmt.format(date)
    } else {
      val fmt = SimpleDateFormat("MMM d, HH:mm", Locale.US).apply { this.timeZone = timeZone }
      fmt.format(date)
    }
  } else {
    if (isChinese) {
      val fmt = SimpleDateFormat("yyyy年M月d日 HH:mm", Locale.CHINA).apply { this.timeZone = timeZone }
      fmt.format(date)
    } else {
      val fmt = SimpleDateFormat("MMM d, yyyy HH:mm", Locale.US).apply { this.timeZone = timeZone }
      fmt.format(date)
    }
  }
}

/** Counts readable non-whitespace characters in Markdown content after stripping formatting markers. */
internal fun countNoteCharacters(markdown: String): Int {
  if (markdown.isBlank()) return 0
  val normalized = markdown.replace("\r\n", "\n").replace('\r', '\n')
  var count = 0
  var fence = ""
  for (rawLine in normalized.split('\n')) {
    val (nextFence, isFenceLine) = updateMarkdownFenceState(fence, rawLine)
    fence = nextFence
    if (isFenceLine) continue
    val content = if (fence.isNotEmpty()) {
      rawLine
    } else {
      val strippedBlock = rawLine.replaceFirst(BLOCK_PREFIX_STRIP_REGEX, "")
      if (strippedBlock.trim().matches(Regex("""^([-*_])\1{2,}$"""))) ""
      else stripInlineMarkdown(strippedBlock)
    }
    for (ch in content) {
      if (!ch.isWhitespace()) count++
    }
  }
  return count
}

/** Shows the top-bar Find/Outline icon when the note has headings or substantial length (>= 240 chars). */
internal fun shouldShowNoteHeaderSearch(markdown: String): Boolean {
  val trimmed = markdown.trim()
  if (trimmed.isEmpty()) return false
  if (trimmed.length >= 240) return true
  var fence = ""
  for (line in trimmed.replace("\r\n", "\n").replace('\r', '\n').split('\n')) {
    val (nextFence, isFenceLine) = updateMarkdownFenceState(fence, line)
    fence = nextFence
    if (isFenceLine) continue
    if (fence.isEmpty() && HEADING_PRESENT_REGEX.containsMatchIn(line)) return true
  }
  return false
}

/** Parses comma-separated (ASCII or Chinese) tag input, stripping leading `#` markers and deduplicating. */
internal fun parseNoteTagTokens(raw: String): List<String> =
  raw.split(',', '，')
    .map { it.trim().trimStart('#').trim() }
    .filter { it.isNotEmpty() }
    .distinct()

/**
 * Computes Markdown for AI Preview "Append to end" without duplicating the original note when
 * the AI patch already returned `original + newSection` (e.g. `appendSection` / `insertAt`).
 */
internal fun buildNoteAiAppendMarkdown(originalMarkdown: String, proposedMarkdown: String): String {
  val normalizedOrig = originalMarkdown.replace("\r\n", "\n").replace('\r', '\n')
  val normalizedProp = proposedMarkdown.replace("\r\n", "\n").replace('\r', '\n')
  val origTrimEnd = normalizedOrig.trimEnd()
  val origTrimmed = normalizedOrig.trim()
  val propTrimmed = normalizedProp.trim()
  if (origTrimEnd.isBlank()) return normalizedProp
  if (propTrimmed.isEmpty() || propTrimmed == origTrimmed) return originalMarkdown

  // Case 1: AI patch appended new content after the original note (e.g. appendSection / insertAt end)
  if (normalizedProp.startsWith(origTrimEnd) && normalizedProp.length > origTrimEnd.length) {
    val boundary = normalizedProp[origTrimEnd.length]
    if (boundary == '\n' || boundary.isWhitespace()) {
      val added = normalizedProp.substring(origTrimEnd.length).trim()
      if (added.isNotEmpty()) {
        return "$origTrimEnd\n\n---\n\n$added"
      }
    }
  }

  // Case 2: AI patch prepended new content before the original note (e.g. prependSection / insertAt 0)
  val propTrimEnd = normalizedProp.trimEnd()
  if (origTrimmed.isNotEmpty() && propTrimEnd.endsWith(origTrimmed) && propTrimEnd.length > origTrimmed.length) {
    val boundaryIdx = propTrimEnd.length - origTrimmed.length - 1
    val boundary = propTrimEnd[boundaryIdx]
    if (boundary == '\n' || boundary.isWhitespace()) {
      val added = propTrimEnd.substring(0, boundaryIdx + 1).trim()
      if (added.isNotEmpty()) {
        return "$origTrimEnd\n\n---\n\n$added"
      }
    }
  }

  // Case 3: Full rewrite / summary / translation — append the proposed result after a divider
  return "$origTrimEnd\n\n---\n\n$propTrimmed"
}

/** Derives a clean title when saving an AI edit preview as a brand-new note. */
internal fun deriveAiNewNoteTitle(
  previewTitle: String?,
  currentTitle: String?,
  proposedMarkdown: String,
  fallbackTitle: String = "AI Note",
): String {
  previewTitle?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
  currentTitle?.trim()?.takeIf { it.isNotEmpty() }?.let { title ->
    return if (title.endsWith(" (AI)")) title else "$title (AI)"
  }
  val firstHeading = proposedMarkdown
    .replace("\r\n", "\n")
    .replace('\r', '\n')
    .lineSequence()
    .map { it.trim() }
    .firstOrNull { HEADING_PRESENT_REGEX.containsMatchIn(it) }
    ?.replaceFirst(Regex("""^#{1,6}\s+"""), "")
    ?.trim()
    ?.take(120)
  if (!firstHeading.isNullOrEmpty()) return firstHeading
  return fallbackTitle
}

/** Formats an inline voice recording timestamp anchor such as `[录音1 · 01:24]` or `[Clip 1 · 01:24]`. */
internal fun formatRecordingTimestampRef(
  clipIndex: Int,
  elapsedMs: Long,
  isChinese: Boolean,
): String {
  val safeClip = clipIndex.coerceAtLeast(1)
  val totalSeconds = (elapsedMs.coerceAtLeast(0L) / 1_000L).toInt()
  val hours = totalSeconds / 3_600
  val minutes = (totalSeconds % 3_600) / 60
  val seconds = totalSeconds % 60
  val clock = if (hours > 0) {
    String.format(Locale.US, "%02d:%02d:%02d", hours, minutes, seconds)
  } else {
    String.format(Locale.US, "%02d:%02d", minutes, seconds)
  }
  return if (isChinese) "[录音$safeClip · $clock]" else "[Clip $safeClip · $clock]"
}

/** Parses a voice recording timestamp anchor like `[录音1 · 01:24]` or `[Clip 2 · 00:05]`. */
internal fun parseRecordingTimestampRef(text: String): RecordingTimestampRef? {
  val match = RECORDING_TIMESTAMP_REF_REGEX.find(text) ?: return null
  return parseRecordingTimestampMatch(match)
}

internal fun findRecordingTimestampRefs(text: String): List<Pair<IntRange, RecordingTimestampRef>> {
  if (!text.contains('[')) return emptyList()
  return RECORDING_TIMESTAMP_REF_REGEX.findAll(text).mapNotNull { match ->
    val parsed = parseRecordingTimestampMatch(match) ?: return@mapNotNull null
    match.range to parsed
  }.toList()
}

private fun parseRecordingTimestampMatch(match: MatchResult): RecordingTimestampRef? {
  val clipIndex = match.groupValues[1].toIntOrNull() ?: return null
  if (clipIndex < 1) return null
  val first = match.groupValues[2].toIntOrNull() ?: return null
  val second = match.groupValues[3].toIntOrNull() ?: return null
  val third = match.groupValues[4].takeIf { it.isNotEmpty() }?.toIntOrNull()
  val totalSeconds = if (third != null) {
    if (second !in 0..59 || third !in 0..59) return null
    first * 3_600 + second * 60 + third
  } else {
    if (second !in 0..59) return null
    first * 60 + second
  }
  return RecordingTimestampRef(
    clipIndex = clipIndex,
    seconds = totalSeconds,
    raw = match.value,
  )
}
