package ai.xopc.mobile.gateway

import java.net.URI
import java.net.URLDecoder

enum class SpaceShareMode(val wireValue: String, val label: String) {
  Snapshot("snapshot", "只读快照"),
  Collaborative("collaborative", "多人协作");

  companion object {
    fun fromWire(raw: String?): SpaceShareMode =
      entries.firstOrNull { it.wireValue == raw } ?: Snapshot
  }
}

enum class SpaceShareAccessPolicy(val wireValue: String, val label: String) {
  PublicRo("public_ro", "公开只读"),
  LinkEdit("link_edit", "凭链接可读写"),
  InviteOnly("invite_only", "仅受邀邮箱");

  companion object {
    fun fromWire(raw: String?): SpaceShareAccessPolicy =
      entries.firstOrNull { it.wireValue == raw } ?: PublicRo
  }
}

enum class SpaceShareCollaboratorRole(val wireValue: String, val label: String) {
  Editor("editor", "可编辑"),
  Viewer("viewer", "只读");

  companion object {
    fun fromWire(raw: String?): SpaceShareCollaboratorRole =
      entries.firstOrNull { it.wireValue == raw } ?: Editor
  }
}

data class SpaceShareMeta(
  val subdomainSlug: String?,
  val spaceMode: SpaceShareMode,
  val accessPolicy: SpaceShareAccessPolicy,
  val allowGuestSandboxPlay: Boolean,
  val allowRemix: Boolean,
  val allowedCollections: List<String>,
  val lastCollabCursorMs: Long?,
  val lastSyncedAtMs: Long?,
)

data class SpaceShareBinding(
  val id: String,
  val shareUrl: String,
  val expiresAt: String,
  val maxViews: Int?,
  val viewCount: Int,
  val snapshotRevision: Int,
  val title: String,
  val description: String?,
  val revoked: Boolean,
  val spaceMeta: SpaceShareMeta?,
)

data class SpaceShareCollectionInfo(
  val name: String,
  val title: String?,
) {
  val displayTitle: String
    get() = title?.trim()?.takeIf { it.isNotEmpty() } ?: name
}

data class SpaceShareCollaborator(
  val email: String,
  val role: SpaceShareCollaboratorRole,
  val createdAt: String,
)

data class SpaceShareStatus(
  val active: Boolean,
  val hostedShareConnected: Boolean?,
  val binding: SpaceShareBinding?,
  val collections: List<SpaceShareCollectionInfo>,
  val collaborators: List<SpaceShareCollaborator>,
)

data class SpaceSharePublishRequest(
  val spaceMode: SpaceShareMode,
  val accessPolicy: SpaceShareAccessPolicy,
  val allowGuestSandboxPlay: Boolean,
  val allowRemix: Boolean,
  val includeRealRecords: Boolean,
  val publicCollections: List<String>,
  val appSlug: String? = null,
)

data class SpaceSharePolicyPatch(
  val spaceMode: SpaceShareMode,
  val accessPolicy: SpaceShareAccessPolicy,
  val allowedCollections: List<String>,
)

data class SpaceShareInviteResponse(
  val collaborator: SpaceShareCollaborator,
  val inviteCode: String,
  val inviteUrl: String?,
)

data class SpaceShareSyncResponse(
  val pulled: Int,
  val imported: Int,
  val skipped: Int,
  val pendingInboxCount: Int,
  val cursorMs: Long,
)

data class SpaceRemoteBlueprintPreview(
  val name: String,
  val description: String,
  val slug: String,
  val icon: String?,
  val uiFileCount: Int,
  val collectionCount: Int,
  val rawBlueprintJson: String,
)

data class SpaceBlueprintImportResponse(
  val appId: String,
  val extensionId: String,
  val name: String,
  val seededSampleCount: Int,
  val openRoute: String,
)

object SpaceShareUrlNormalizer {
  const val DEFAULT_HOST_SUFFIX = "xopc.space"
  const val BLUEPRINT_PATH = "/__space_api__/blueprint"

  fun normalizeBlueprintUrl(
    raw: String,
    allowedHostSuffix: String = DEFAULT_HOST_SUFFIX,
  ): String {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) {
      throw IllegalArgumentException("请输入 *.xopc.space 分享链接")
    }

    val unwrapped = unwrapNestedRemixUrl(trimmed)
    val candidate = if (unwrapped.contains("://")) unwrapped else "https://$unwrapped"
    val parsed = runCatching { URI(candidate) }.getOrNull()
      ?: throw IllegalArgumentException("链接格式无效，请粘贴完整的 https://xxx.xopc.space 链接")

    val scheme = parsed.scheme?.lowercase()
    val host = parsed.host?.lowercase()
    if (scheme != "https" || host.isNullOrBlank() || parsed.rawUserInfo != null) {
      throw IllegalArgumentException("链接格式无效，请粘贴完整的 https://xxx.xopc.space 链接")
    }

    val suffix = allowedHostSuffix.lowercase().trimStart('.')
    if (host != suffix && !host.endsWith(".$suffix")) {
      throw IllegalArgumentException("仅支持来自 *.$suffix 的 Space 蓝图链接")
    }

    val portPart = if (parsed.port in 1..65535) ":${parsed.port}" else ""
    return "https://$host$portPart$BLUEPRINT_PATH"
  }

  fun isValidCollaboratorEmail(raw: String): Boolean {
    val trimmed = raw.trim()
    if (trimmed.isEmpty() || trimmed.length > 200 || trimmed.any { it.isWhitespace() }) return false
    val parts = trimmed.split("@")
    if (parts.size != 2 || parts[0].isEmpty() || parts[1].isEmpty()) return false
    val domainParts = parts[1].split(".")
    return domainParts.size >= 2 && domainParts.all { it.isNotEmpty() }
  }

  private fun unwrapNestedRemixUrl(raw: String): String {
    val hashMarker = "#/spaces/import?"
    val hashIdx = raw.indexOf(hashMarker)
    if (hashIdx >= 0) {
      val hashQuery = raw.substring(hashIdx + hashMarker.length)
      extractUrlParam(hashQuery)?.let { return it }
    }
    val parsed = runCatching { URI(raw) }.getOrNull()
    if (parsed != null && isImportWrapper(parsed)) {
      extractUrlParam(parsed.rawQuery)?.let { return it }
    }
    return raw
  }

  private fun isImportWrapper(uri: URI): Boolean {
    val scheme = uri.scheme?.lowercase()
    val host = uri.host?.lowercase().orEmpty()
    val path = uri.path?.lowercase().orEmpty()
    if (scheme == "xopc" && host == "spaces" && (path == "/import" || path == "/import/")) {
      return true
    }
    return path == "/spaces/import" || path == "/spaces/import/"
  }

  private fun extractUrlParam(rawQuery: String?): String? {
    if (rawQuery.isNullOrBlank()) return null
    for (part in rawQuery.split("&")) {
      val eq = part.indexOf('=')
      if (eq <= 0) continue
      val key = part.substring(0, eq)
      if (key == "url") {
        val rawValue = part.substring(eq + 1)
        val decoded = runCatching { URLDecoder.decode(rawValue, Charsets.UTF_8.name()) }.getOrDefault(rawValue).trim()
        if (decoded.isNotEmpty()) return decoded
      }
    }
    return null
  }
}
