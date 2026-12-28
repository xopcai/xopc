package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationTarget
import java.net.URI
import java.net.URLDecoder

private val CODE_FENCE = Regex("```[A-Za-z0-9_-]*\\r?\\n?([\\s\\S]*?)```")

/** Text copied by the Assistant's Copy code action. */
internal fun extractMarkdownCodeBlocks(text: String): String = CODE_FENCE.findAll(text)
  .map { it.groupValues[1].trim() }
  .filter { it.isNotEmpty() }
  .joinToString("\n\n")

private val MARKDOWN_LINK = Regex("\\[([^]\\n]{1,240})]\\(([^)\\s]{1,4096})\\)")

internal data class MessageMarkdownLink(val label: String, val url: String)

internal fun extractMessageMarkdownLinks(text: String): List<MessageMarkdownLink> = MARKDOWN_LINK.findAll(text)
  .map { MessageMarkdownLink(it.groupValues[1], it.groupValues[2]) }
  .distinctBy { it.url }
  .take(20)
  .toList()

internal fun plainMessageMarkdown(text: String): String = text
  .replace(CODE_FENCE) { it.groupValues[1].trim() }
  .replace(MARKDOWN_LINK) { it.groupValues[1] }

internal const val USER_MESSAGE_PREVIEW_LINES = 4
internal const val ASSISTANT_MESSAGE_PREVIEW_LINES = 8

internal fun messagePreviewLineLimit(role: String): Int =
  if (role == "user") USER_MESSAGE_PREVIEW_LINES else ASSISTANT_MESSAGE_PREVIEW_LINES

internal fun messagePreviewEligible(
  collapseLongMessages: Boolean,
  messageId: String,
  latestMessageId: String?,
  isPersisted: Boolean,
): Boolean = collapseLongMessages && messageId != latestMessageId && isPersisted

/** Matches the HarmonyOS compact-history rule while keeping the latest message fully expanded. */
internal fun messageNeedsPreview(role: String, text: String): Boolean {
  val limit = messagePreviewLineLimit(role)
  var lines = 0
  plainMessageMarkdown(text).lineSequence().forEach { rawLine ->
    val line = rawLine.trim().removePrefix("### ").removePrefix("## ").removePrefix("# ")
    if (line.isBlank()) return@forEach
    var units = 0.0
    line.forEach { units += if (it.code > 255) 1.0 else 0.55 }
    lines += maxOf(1, kotlin.math.ceil(units / 15.0).toInt())
    if (lines > limit) return true
  }
  return false
}

private val messageProductKinds = setOf("session", "note", "task", "project", "automation", "file", "user_assertion", "progress")
private val messageSettingsSections = setOf("", "language", "appearance", "notifications", "about")
private val localFileUriPattern = Regex("^file://([^/?#]*)(/[^?#]*)(?:#([^#]*))?$", RegexOption.IGNORE_CASE)
private val localFileLineFragment = Regex("^L[1-9]\\d*$", RegexOption.IGNORE_CASE)
private val localFileLineSuffix = Regex(":[1-9]\\d*$")
private val localFileWindowsPrefix = Regex("^/[A-Za-z]:/")
private val localFileWindowsDrive = Regex("^[A-Za-z]:/")
private val localFileKnownExt = Regex(
  "\\.(?:png|jpe?g|gif|webp|bmp|ico|avif|svg|heic|heif|pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|markdown|json|jsonc|json5|html?|css|scss|less|mjs?|cjs|jsx|js|tsx|ts|yaml|yml|toml|xml|zip|mp3|wav|ogg|opus|m4a|aac|flac|mp4|mov|webm|mkv|log|py|go|rs|java|kt|swift|ets|sh|sql)$",
  RegexOption.IGNORE_CASE,
)

private fun decodePercentPath(raw: String): String? {
  val out = java.io.ByteArrayOutputStream(raw.length)
  var index = 0
  while (index < raw.length) {
    val ch = raw[index]
    if (ch == '%') {
      if (index + 2 >= raw.length) return null
      val hi = raw[index + 1].digitToIntOrNull(16) ?: return null
      val lo = raw[index + 2].digitToIntOrNull(16) ?: return null
      out.write((hi shl 4) or lo)
      index += 3
    } else {
      val bytes = ch.toString().toByteArray(Charsets.UTF_8)
      out.write(bytes)
      index += 1
    }
  }
  return out.toString(Charsets.UTF_8.name())
}

private fun validRelativeFileSegments(value: String): Boolean =
  value.isNotBlank() && !value.startsWith("/") && !value.endsWith("/") &&
    value.none { it.isISOControl() || it == '\\' } &&
    value.split('/').all { it.isNotEmpty() && it != "." && it != ".." }

internal fun isValidLocalFilePath(path: String): Boolean {
  if (path.isBlank() || path.any { it.isISOControl() || it == '\\' }) return false
  if (path.startsWith("/api/") || path.startsWith("/xopc/") || path.endsWith("/")) return false
  val body = when {
    localFileWindowsDrive.containsMatchIn(path) -> path.substring(3)
    path.startsWith("~/") -> path.substring(2)
    path.startsWith("/") -> path.substring(1)
    else -> return false
  }
  return validRelativeFileSegments(body) && localFileKnownExt.containsMatchIn(path)
}

internal fun isValidResolvableFilePath(path: String): Boolean =
  validRelativeFileSegments(path) || isValidLocalFilePath(path)

private fun localFileMessageTarget(value: String): ConversationTarget? {
  val match = localFileUriPattern.matchEntire(value) ?: return null
  val host = match.groupValues[1].lowercase()
  if (host.isNotEmpty() && host != "localhost") return null
  val fragment = match.groupValues[3]
  if ('#' in value && !localFileLineFragment.matches(fragment)) return null
  val decoded = decodePercentPath(match.groupValues[2]) ?: return null
  val normalized = (if (localFileWindowsPrefix.containsMatchIn(decoded)) decoded.substring(1) else decoded)
    .replace(localFileLineSuffix, "")
  if (!isValidLocalFilePath(normalized)) return null
  return ConversationTarget("workspace_file", normalized, normalized.substringAfterLast('/'), capabilities = listOf("open"))
}

private fun bareLocalFileMessageTarget(value: String): ConversationTarget? {
  if (value.startsWith("#") || value.startsWith("//") || '?' in value) return null
  if (!value.startsWith("/") && !value.startsWith("~/") && !localFileWindowsDrive.containsMatchIn(value)) return null
  val hashIndex = value.indexOf('#')
  val rawPath = if (hashIndex >= 0) {
    val fragment = value.substring(hashIndex + 1)
    if (!localFileLineFragment.matches(fragment)) return null
    value.substring(0, hashIndex)
  } else {
    value
  }
  val decoded = decodePercentPath(rawPath) ?: return null
  val normalized = decoded.replace(localFileLineSuffix, "")
  if (!isValidLocalFilePath(normalized)) return null
  return ConversationTarget("workspace_file", normalized, normalized.substringAfterLast('/'), capabilities = listOf("open"))
}

private fun messageQuery(uri: URI): Map<String, String> {
  val raw = uri.rawQuery
  if (raw.isNullOrEmpty()) return emptyMap()
  return raw.split('&').filter(String::isNotEmpty).associate { part ->
    val pieces = part.split('=', limit = 2)
    URLDecoder.decode(pieces[0], "UTF-8") to URLDecoder.decode(pieces.getOrElse(1) { "" }, "UTF-8")
  }
}

private val messageCapabilitySections = setOf("", "plugins", "skills", "connections", "devices", "agents", "channels")

private fun messageTarget(kind: String, id: String): ConversationTarget? {
  if (kind == "settings") {
    if (id == "capabilities" || id.startsWith("capabilities/")) {
      val sub = id.removePrefix("capabilities").removePrefix("/").substringBefore(':')
      val normalized = if (sub == "connectors") "connections" else sub
      if (normalized in messageCapabilitySections) {
        return ConversationTarget("capabilities", normalized, normalized, capabilities = listOf("open"))
      }
      return null
    }
    if (id !in messageSettingsSections) return null
  } else if (kind == "capabilities") {
    val normalized = if (id == "connectors") "connections" else id
    if (normalized !in messageCapabilitySections) return null
    return ConversationTarget(kind, normalized, normalized, capabilities = listOf("open"))
  } else if (id.isBlank() || id in setOf(".", "..") || id.any { it.isISOControl() || it == '/' || it == '\\' }) {
    return null
  }
  return ConversationTarget(kind, id, id, capabilities = listOf("open"))
}

/** Accept only bounded in-product routes emitted by the Gateway contract. */
internal fun messageLinkTarget(raw: String): ConversationTarget? {
  var value = raw.trim().replace("&amp;", "&")
  if (value.startsWith("<") && value.endsWith(">")) value = value.substring(1, value.length - 1).trim()
  if (value.isEmpty() || value.any { it.isISOControl() } || '\\' in value || value.length > 4_096) return null
  if (value.startsWith("file://", ignoreCase = true)) return localFileMessageTarget(value)
  return uriMessageLinkTarget(value) ?: bareLocalFileMessageTarget(value)
}

private fun uriMessageLinkTarget(value: String): ConversationTarget? = runCatching {
  val uri = URI(value.removePrefix("#"))
  if (uri.userInfo != null || uri.port != -1) return null
  val path = uri.path.orEmpty()
  if (uri.scheme == "xopc") {
    return when (uri.host) {
      "workspace" -> if (path == "/file") workspaceMessageTarget(messageQuery(uri)["path"]) else null
      "open" -> if (path.isEmpty() || path == "/") {
        val query = messageQuery(uri)
        val kind = query["kind"].orEmpty()
        if (kind == "settings") {
          messageTarget("settings", query["id"].orEmpty())
        } else if (kind in messageProductKinds) {
          val id = query["id"] ?: query["key"]?.takeIf { kind == "session" }
          id?.let { messageTarget(if (kind == "task" && query["view"] == "detail") "task-detail" else kind, it) }
        } else null
      } else null
      "settings" -> messageTarget("settings", path.removePrefix("/"))
      "capabilities" -> if (path == "/mcp") mcpMessageTarget(messageQuery(uri)) else null
      else -> null
    }
  }
  if (uri.scheme == "xopc-file") {
    val rawId = value.removePrefix("xopc-file:")
    if ('?' in rawId || '#' in rawId) return null
    return messageTarget("file", uri.schemeSpecificPart.orEmpty())
  }
  if (uri.scheme != null || !value.removePrefix("#").startsWith("/") || uri.rawAuthority != null ||
    value.removePrefix("#").startsWith("//")) return null
  if (path == "/xopc/workspace/file") return workspaceMessageTarget(messageQuery(uri)["path"])
  val segments = path.removePrefix("/").split('/')
  val id = segments.getOrNull(1).orEmpty()
  if (segments.size > 2) return null
  when (segments.first()) {
    "tasks" -> messageTarget("task", id.ifEmpty { messageQuery(uri)["task"].orEmpty() })
    "projects" -> messageTarget("project", id)
    "notes" -> messageTarget("note", id)
    "chat", "sessions" -> messageTarget("session", id)
    "files" -> messageTarget("file", id)
    "automations" -> {
      val query = messageQuery(uri)
      when {
        id.isNotEmpty() -> messageTarget("automation", id)
        "run" in query -> messageTarget("automation-run", query.getValue("run"))
        else -> messageTarget("automation", query["automation"].orEmpty())
      }
    }
    "capabilities" -> messageTarget("capabilities", id)
    "settings" -> messageTarget("settings", id)
    else -> null
  }
}.getOrNull()

private fun mcpMessageTarget(query: Map<String, String>): ConversationTarget? {
  val name = query["id"]?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,64}")) } ?: return null
  val address = query["url"]?.takeIf { it.length <= 2048 } ?: return null
  val uri = URI(address)
  if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.userInfo != null ||
    uri.rawQuery != null || uri.rawFragment != null) return null
  return ConversationTarget("mcp-setup", name, name, summary = address, capabilities = listOf("open"))
}

private fun workspaceMessageTarget(relative: String?): ConversationTarget? {
  if (relative.isNullOrBlank() || relative.startsWith("/") || relative.endsWith("/") ||
    relative.any { it.isISOControl() || it == '\\' } ||
    relative.split('/').any { it.isEmpty() || it == "." || it == ".." }) return null
  return ConversationTarget("workspace_file", relative, relative.substringAfterLast('/'), capabilities = listOf("open"))
}

internal fun externalMessageLink(raw: String): Boolean = runCatching {
  val uri = URI(raw)
  uri.scheme?.lowercase() in setOf("http", "https") && !uri.host.isNullOrBlank() && uri.userInfo == null &&
    raw.none { it.code < 0x20 || it == '\\' }
}.getOrDefault(false)
