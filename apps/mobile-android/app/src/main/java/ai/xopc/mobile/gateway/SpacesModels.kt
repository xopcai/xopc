package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.MobileTab
import java.util.Calendar
import java.util.TimeZone

enum class ReplaceableMobileTab(val wireKey: String) {
  Conversations("conversations"),
  Notes("notes"),
  Automations("automations"),
  Library("library");

  internal fun toMobileTab(): MobileTab = when (this) {
    Conversations -> MobileTab.Conversations
    Notes -> MobileTab.Notes
    Automations -> MobileTab.Automations
    Library -> MobileTab.Library
  }

  companion object {
    fun fromWireKey(raw: String): ReplaceableMobileTab? = entries.firstOrNull { it.wireKey == raw }
  }
}

data class SpaceVisibilitySchedule(
  val id: String,
  val enabled: Boolean = true,
  /** 0 = Sunday .. 6 = Saturday */
  val weekdays: List<Int>,
  val startMinute: Int,
  val endMinute: Int,
  val timezone: String? = null,
  val priorityOnAttention: Boolean = true,
)

data class SpaceMobilePinEntry(
  val slot: Int,
  val extensionId: String,
  val mode: String = "fixed",
)

data class SpacesLayout(
  val desktopPins: List<String> = emptyList(),
  val mobilePins: List<SpaceMobilePinEntry> = emptyList(),
  val replacedMobileTabs: List<ReplaceableMobileTab> = emptyList(),
  val mobileTabOrder: List<String> = emptyList(),
  val dynamicSlotIndex: Int? = null,
  val schedules: Map<String, List<SpaceVisibilitySchedule>> = emptyMap(),
  val updatedAtMs: Long = 0L,
) {
  companion object {
    val Empty = SpacesLayout()
  }
}

data class SpaceSummary(
  val id: String,
  val extensionId: String,
  val projectId: String,
  val name: String,
  val description: String?,
  val idea: String,
  val status: String,
  val draftVersion: Int,
  val activeVersion: Int?,
  val activeReleaseId: String?,
  val installationState: String,
  val enabled: Boolean,
  val updatedAt: Long,
  val icon: String? = null,
  val iconUrl: String? = null,
  val accentPreset: String? = null,
  val seedRecordCount: Int? = null,
  val suggestedRefinements: List<String> = emptyList(),
)

enum class SpaceAccentPreset(val wireValue: String, val label: String) {
  Default("default", "默认蓝"),
  Emerald("emerald", "翡翠绿"),
  Clay("clay", "暖陶橙"),
  Slate("slate", "沉静灰");

  companion object {
    fun fromWireValue(raw: String?): SpaceAccentPreset =
      entries.firstOrNull { it.wireValue == raw } ?: Default
  }
}

data class SpaceQuickSettingsPatch(
  val name: String? = null,
  val description: String? = null,
  val icon: String? = null,
  val accentPreset: SpaceAccentPreset? = null,
)

data class SpaceClearSeedResponse(
  val appId: String,
  val extensionId: String,
  val clearedCount: Int,
)

data class SpaceReleaseSummary(
  val id: String,
  val version: Int,
  val healthStatus: String,
  val createdAt: Long,
  val isActive: Boolean,
)

data class SpaceDetailWithReleases(
  val id: String,
  val extensionId: String,
  val name: String,
  val permissions: List<String>,
  val releases: List<SpaceReleaseSummary>,
)

data class StoreAppItem(
  val name: String,
  val displayName: String,
  val description: String,
  val category: String? = null,
  val categories: List<String> = emptyList(),
  val iconUrl: String? = null,
  val latestVersion: String = "1.0.0",
  val verified: Boolean = false,
  val riskTier: String = "local-only",
  val recommendedMobilePin: Boolean = false,
  val installedAppId: String? = null,
  val installedVersion: String? = null,
  val updateAvailable: Boolean = false,
)

data class SpaceBundleFile(
  val path: String,
  val mimeType: String,
  val sha256: String,
  val size: Int,
  val encoding: String,
  val content: String,
)

data class SpaceBundleManifest(
  val appId: String,
  val extensionId: String,
  val releaseId: String,
  val version: Int,
  val sourceHash: String,
  val entrypoint: String,
  val permissions: List<String>,
  val etag: String,
  val files: List<SpaceBundleFile>,
)

data class SpaceRecordDTO(
  val extensionId: String,
  val collection: String,
  val recordId: String,
  val dataJson: String,
  val version: Int,
  val updatedAtMs: Long,
  val updatedBy: String,
  val deletedAtMs: Long? = null,
)

data class SpaceRecordsListDTO(
  val collection: String,
  val records: List<SpaceRecordDTO>,
  val cursorMs: Long,
)

data class SpaceRecordMutationItem(
  val clientMutationId: String,
  val op: String,
  val collection: String,
  val recordId: String,
  val dataJson: String?,
  val expectedVersion: Int?,
  val createdAtMs: Long,
)

data class SpaceRecordConflictItem(
  val clientMutationId: String,
  val collection: String,
  val recordId: String,
  val serverRecord: SpaceRecordDTO,
  val clientDataJson: String?,
  val clientOp: String,
)

data class SpaceRecordsSyncApplied(
  val clientMutationId: String,
  val record: SpaceRecordDTO,
  val deduplicated: Boolean,
)

data class SpaceRecordsSyncResponse(
  val applied: List<SpaceRecordsSyncApplied>,
  val conflicts: List<SpaceRecordConflictItem>,
  val cursorMs: Long,
)

data class SpaceMobileRefineResponse(
  val appId: String,
  val conversationId: String,
  val runId: String?,
  val accepted: Boolean,
)

enum class SpaceApprovalKind {
  Permission,
  AutomationProposal,
  ResourceRequest,
}

data class SpacePendingApproval(
  val id: String,
  val kind: SpaceApprovalKind,
  val title: String,
  val summary: String,
  val details: List<String>,
  val extensionId: String,
)

data class SpaceUiGrant(
  val granted: Boolean,
  val extensionId: String,
  val manifestDigest: String?,
  val grantRevision: String?,
  val permissions: List<String>,
)

data class SpacePickedImage(
  val name: String,
  val mimeType: String,
  val size: Int,
  val contentBase64: String,
)

data class SpaceToastNotification(
  val type: String,
  val title: String,
  val message: String?,
)

internal data class ResolvedMobileTabLayout(
  val visibleBottomTabs: List<MobileTab>,
  val relocatedCoreTabs: List<ReplaceableMobileTab>,
  val activeScheduledSpaceIds: Set<String>,
)

object SpaceScheduleResolver {
  private val fallbackReplacementOrder = listOf(
    ReplaceableMobileTab.Library,
    ReplaceableMobileTab.Notes,
    ReplaceableMobileTab.Automations,
    ReplaceableMobileTab.Conversations,
  )

  fun isRuleActive(
    rule: SpaceVisibilitySchedule,
    nowMs: Long = System.currentTimeMillis(),
    defaultTimeZone: TimeZone = TimeZone.getDefault(),
  ): Boolean {
    if (!rule.enabled) return false
    val tz = rule.timezone?.takeIf { it.isNotBlank() }?.let { TimeZone.getTimeZone(it) } ?: defaultTimeZone
    val cal = Calendar.getInstance(tz).apply { timeInMillis = nowMs }
    // Calendar.DAY_OF_WEEK is 1 (Sunday) .. 7 (Saturday); schema uses 0..6.
    val zeroBasedWeekday = (cal.get(Calendar.DAY_OF_WEEK) + 6) % 7
    val minuteOfDay = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
    if (rule.startMinute <= rule.endMinute) {
      if (zeroBasedWeekday !in rule.weekdays) return false
      return minuteOfDay in rule.startMinute until rule.endMinute
    }
    // Cross-midnight window (e.g. 22:00..02:00)
    if (minuteOfDay >= rule.startMinute) {
      return zeroBasedWeekday in rule.weekdays
    }
    val previousWeekday = (zeroBasedWeekday + 6) % 7
    return minuteOfDay < rule.endMinute && previousWeekday in rule.weekdays
  }

  fun activeScheduledSpaces(
    layout: SpacesLayout,
    nowMs: Long = System.currentTimeMillis(),
    defaultTimeZone: TimeZone = TimeZone.getDefault(),
  ): List<String> = layout.schedules.keys.sorted().filter { extId ->
    layout.schedules[extId].orEmpty().any { isRuleActive(it, nowMs, defaultTimeZone) }
  }

  internal fun resolveMobileTabLayout(
    layout: SpacesLayout,
    installedExtensionIds: Set<String>,
    attentionSpaceIds: Set<String> = emptySet(),
    nowMs: Long = System.currentTimeMillis(),
    defaultTimeZone: TimeZone = TimeZone.getDefault(),
    preferFourCoreTabs: Boolean = false,
  ): ResolvedMobileTabLayout {
    val scheduledNow = activeScheduledSpaces(layout, nowMs, defaultTimeZone)
    val scheduledSet = scheduledNow.toSet()

    val resolvedPinIds = mutableListOf<String>()
    val pinOriginMap = mutableMapOf<String, String>()
    for (pin in layout.mobilePins.sortedBy { it.slot }) {
      if (resolvedPinIds.size >= 2) break
      var candidateId = pin.extensionId
      if (pin.mode == "scheduled" || layout.dynamicSlotIndex == pin.slot) {
        val attentionMatch = attentionSpaceIds.sorted().firstOrNull {
          it in installedExtensionIds && it !in resolvedPinIds
        }
        val scheduledMatch = scheduledNow.firstOrNull {
          it in installedExtensionIds && it !in resolvedPinIds
        }
        candidateId = attentionMatch ?: scheduledMatch ?: candidateId
      }
      if (candidateId in installedExtensionIds && candidateId !in resolvedPinIds) {
        resolvedPinIds += candidateId
        pinOriginMap[pin.extensionId] = candidateId
      }
    }

    val hasModernOrder = "more" in layout.mobileTabOrder
    // Legacy native order alone still represented the old dock.
    if (preferFourCoreTabs && !hasModernOrder && layout.replacedMobileTabs.isEmpty() && resolvedPinIds.isEmpty()) {
      return ResolvedMobileTabLayout(
        visibleBottomTabs = MobileTab.primaryTabs,
        relocatedCoreTabs = listOf(ReplaceableMobileTab.Library),
        activeScheduledSpaceIds = scheduledSet,
      )
    }
    val replaced = mutableListOf<ReplaceableMobileTab>()
    val replaceableCount = ReplaceableMobileTab.entries.size
    val minReplaced = maxOf(0, replaceableCount + resolvedPinIds.size - 4)
    val maxReplaced = minOf(replaceableCount, (replaceableCount - 1) + resolvedPinIds.size)
    for (tab in layout.replacedMobileTabs) {
      if (replaced.size >= maxReplaced) break
      if (tab !in replaced) replaced += tab
    }
    for (tab in fallbackReplacementOrder) {
      if (replaced.size >= minReplaced) break
      if (tab !in replaced) replaced += tab
    }

    val replacedSet = replaced.map { it.toMobileTab() }.toSet()
    val allowedCoreTabs = MobileTab.coreTabs.filter { tab ->
      tab != MobileTab.Ada && tab !in replacedSet
    }
    val defaultNonAda = buildList<MobileTab> {
      addAll(allowedCoreTabs)
      resolvedPinIds.forEach { add(MobileTab.PinnedSpace(it)) }
    }

    if (preferFourCoreTabs && hasModernOrder) {
      val shortcuts = layout.mobileTabOrder.mapNotNull { token ->
        if (token.startsWith("pinnedSpace:")) {
          val rawId = token.removePrefix("pinnedSpace:")
          MobileTab.PinnedSpace(pinOriginMap[rawId] ?: rawId)
        } else {
          ReplaceableMobileTab.fromWireKey(token)?.toMobileTab()
        }
      }.filter { it in defaultNonAda }.distinct().take(3).toMutableList()
      for (tab in defaultNonAda) {
        if (shortcuts.size >= 3) break
        if (tab !in shortcuts) shortcuts.add(tab)
      }
      shortcuts.add(minOf(1, shortcuts.size), MobileTab.Ada)
      shortcuts.add(MobileTab.More)
      return ResolvedMobileTabLayout(shortcuts, replaced, scheduledSet)
    }

    val orderedNonAda = mutableListOf<MobileTab>()
    if (layout.mobileTabOrder.isNotEmpty()) {
      for (token in layout.mobileTabOrder) {
        if (orderedNonAda.size >= 4) break
        val resolvedTab: MobileTab? = when {
          token.startsWith("pinnedSpace:") -> {
            val rawId = token.removePrefix("pinnedSpace:")
            val mappedId = pinOriginMap[rawId] ?: rawId
            if (mappedId in resolvedPinIds) MobileTab.PinnedSpace(mappedId) else null
          }
          else -> ReplaceableMobileTab.fromWireKey(token)?.toMobileTab()?.takeIf { it in allowedCoreTabs }
        }
        if (resolvedTab != null && resolvedTab !in orderedNonAda) {
          orderedNonAda += resolvedTab
        }
      }
    }
    for (fallbackTab in defaultNonAda) {
      if (orderedNonAda.size >= 4) break
      if (fallbackTab !in orderedNonAda) orderedNonAda += fallbackTab
    }

    val visible = buildList<MobileTab> {
      add(MobileTab.Ada)
      addAll(orderedNonAda.take(4))
    }

    return ResolvedMobileTabLayout(
      visibleBottomTabs = visible.take(5),
      relocatedCoreTabs = replaced,
      activeScheduledSpaceIds = scheduledSet,
    )
  }
}
