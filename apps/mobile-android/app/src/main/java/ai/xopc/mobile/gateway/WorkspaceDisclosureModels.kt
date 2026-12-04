package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.MobileTab
import org.json.JSONObject

enum class ExperiencePreset(val wireKey: String) {
  Focused("focused"),
  Standard("standard"),
  Full("full");

  fun label(isZh: Boolean): String = when (this) {
    Focused -> if (isZh) "专注" else "Focused"
    Standard -> if (isZh) "标准" else "Standard"
    Full -> if (isZh) "完整" else "Full"
  }

  fun summary(isZh: Boolean): String = when (this) {
    Focused -> if (isZh) "仅保留核心对话，模块按需生长" else "Core chat first; modules grow on demand"
    Standard -> if (isZh) "对话、工作台与常用空间常驻" else "Chat, workbench, and everyday spaces"
    Full -> if (isZh) "显示全部底部标签与高级能力" else "All bottom tabs and power capabilities"
  }

  companion object {
    fun fromWireKey(raw: String?): ExperiencePreset = when (raw) {
      Standard.wireKey -> Standard
      Full.wireKey -> Full
      else -> Focused
    }
  }
}

enum class DisclosureModuleId(val wireKey: String) {
  Tasks("tasks"),
  Projects("projects"),
  Calendar("calendar"),
  Automations("automations"),
  Space("space"),
  Apps("apps"),
  Capabilities("capabilities");

  fun title(isZh: Boolean): String = when (this) {
    Tasks -> if (isZh) "任务" else "Tasks"
    Projects -> if (isZh) "项目" else "Projects"
    Calendar -> if (isZh) "日程" else "Calendar"
    Automations -> if (isZh) "自动化" else "Automations"
    Space -> if (isZh) "笔记与空间" else "Notes & Space"
    Apps -> if (isZh) "本地应用" else "Local Apps"
    Capabilities -> if (isZh) "能力与连接" else "Capabilities"
  }

  fun subtitle(isZh: Boolean): String = when (this) {
    Tasks -> if (isZh) "工作台任务清单与待办提醒" else "Workbench task lists and follow-ups"
    Projects -> if (isZh) "跨对话组织项目与上下文" else "Organize multi-thread projects"
    Calendar -> if (isZh) "今日日程与时间安排" else "Agenda and daily schedule"
    Automations -> if (isZh) "定时任务与后台自动执行" else "Scheduled runs and background automations"
    Space -> if (isZh) "笔记、语音记录与资料库" else "Notes, voice memos, and library"
    Apps -> if (isZh) "探索与固定个性化本地应用" else "Install and pin custom local apps"
    Capabilities -> if (isZh) "插件、技能、MCP 连接与设备" else "Plugins, skills, connections, and devices"
  }
}

data class DisclosureModuleState(
  val unlocked: Boolean = false,
  val pinnedInNav: Boolean = false,
  val unlockedAt: String? = null,
  val source: String? = null,
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("unlocked", unlocked)
    put("pinnedInNav", pinnedInNav)
    if (unlockedAt != null) put("unlockedAt", unlockedAt)
    if (source != null) put("source", source)
  }

  companion object {
    fun fromJson(obj: JSONObject?): DisclosureModuleState {
      if (obj == null) return DisclosureModuleState()
      return DisclosureModuleState(
        unlocked = obj.optBoolean("unlocked", false),
        pinnedInNav = obj.optBoolean("pinnedInNav", false),
        unlockedAt = obj.optString("unlockedAt", "").ifBlank { null },
        source = obj.optString("source", "").ifBlank { null },
      )
    }
  }
}

data class WorkspaceDisclosureModules(
  val tasks: DisclosureModuleState = DisclosureModuleState(),
  val projects: DisclosureModuleState = DisclosureModuleState(),
  val calendar: DisclosureModuleState = DisclosureModuleState(),
  val automations: DisclosureModuleState = DisclosureModuleState(),
  val space: DisclosureModuleState = DisclosureModuleState(),
  val apps: DisclosureModuleState = DisclosureModuleState(),
  val capabilities: DisclosureModuleState = DisclosureModuleState(),
) {
  fun state(module: DisclosureModuleId): DisclosureModuleState = when (module) {
    DisclosureModuleId.Tasks -> tasks
    DisclosureModuleId.Projects -> projects
    DisclosureModuleId.Calendar -> calendar
    DisclosureModuleId.Automations -> automations
    DisclosureModuleId.Space -> space
    DisclosureModuleId.Apps -> apps
    DisclosureModuleId.Capabilities -> capabilities
  }

  fun updating(module: DisclosureModuleId, value: DisclosureModuleState): WorkspaceDisclosureModules = when (module) {
    DisclosureModuleId.Tasks -> copy(tasks = value)
    DisclosureModuleId.Projects -> copy(projects = value)
    DisclosureModuleId.Calendar -> copy(calendar = value)
    DisclosureModuleId.Automations -> copy(automations = value)
    DisclosureModuleId.Space -> copy(space = value)
    DisclosureModuleId.Apps -> copy(apps = value)
    DisclosureModuleId.Capabilities -> copy(capabilities = value)
  }

  fun toJson(): JSONObject = JSONObject().apply {
    put("tasks", tasks.toJson())
    put("projects", projects.toJson())
    put("calendar", calendar.toJson())
    put("automations", automations.toJson())
    put("space", space.toJson())
    put("apps", apps.toJson())
    put("capabilities", capabilities.toJson())
  }

  companion object {
    fun fromJson(obj: JSONObject?): WorkspaceDisclosureModules {
      if (obj == null) return WorkspaceDisclosureModules()
      return WorkspaceDisclosureModules(
        tasks = DisclosureModuleState.fromJson(obj.optJSONObject("tasks")),
        projects = DisclosureModuleState.fromJson(obj.optJSONObject("projects")),
        calendar = DisclosureModuleState.fromJson(obj.optJSONObject("calendar")),
        automations = DisclosureModuleState.fromJson(obj.optJSONObject("automations")),
        space = DisclosureModuleState.fromJson(obj.optJSONObject("space")),
        apps = DisclosureModuleState.fromJson(obj.optJSONObject("apps")),
        capabilities = DisclosureModuleState.fromJson(obj.optJSONObject("capabilities")),
      )
    }
  }
}

data class WorkspaceDisclosureState(
  val version: Int = 1,
  val preset: ExperiencePreset = ExperiencePreset.Focused,
  val firstSeenAt: String = "",
  val completedTurns: Int = 0,
  val activeDays: Int = 1,
  val deepUnderstandingInvite: String = "pending",
  val modules: WorkspaceDisclosureModules = WorkspaceDisclosureModules(),
) {
  internal fun isCoreTabUnlocked(tab: MobileTab): Boolean {
    if (preset == ExperiencePreset.Full) return true
    return when (tab) {
      MobileTab.Ada, MobileTab.Conversations -> true
      MobileTab.Workbench ->
        modules.tasks.pinnedInNav || modules.projects.pinnedInNav || modules.calendar.pinnedInNav
      MobileTab.Notes -> modules.space.pinnedInNav && modules.space.unlocked
      MobileTab.Library -> modules.space.pinnedInNav || modules.apps.pinnedInNav
      is MobileTab.PinnedSpace -> true
    }
  }

  fun toJson(): JSONObject = JSONObject().apply {
    put("version", version)
    put("preset", preset.wireKey)
    put("firstSeenAt", firstSeenAt)
    put("completedTurns", completedTurns)
    put("activeDays", activeDays)
    put("deepUnderstandingInvite", deepUnderstandingInvite)
    put("modules", modules.toJson())
  }

  companion object {
    val defaultFocused: WorkspaceDisclosureState = WorkspaceDisclosureState(
      preset = ExperiencePreset.Focused,
      modules = WorkspaceDisclosureModules(),
    )

    fun forPreset(preset: ExperiencePreset): WorkspaceDisclosureState = when (preset) {
      ExperiencePreset.Focused -> defaultFocused
      ExperiencePreset.Standard -> WorkspaceDisclosureState(
        preset = ExperiencePreset.Standard,
        modules = WorkspaceDisclosureModules(
          tasks = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          projects = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          calendar = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          automations = DisclosureModuleState(unlocked = false, pinnedInNav = false),
          space = DisclosureModuleState(unlocked = false, pinnedInNav = false),
          apps = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          capabilities = DisclosureModuleState(unlocked = false, pinnedInNav = false),
        ),
      )
      ExperiencePreset.Full -> WorkspaceDisclosureState(
        preset = ExperiencePreset.Full,
        modules = WorkspaceDisclosureModules(
          tasks = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          projects = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          calendar = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          automations = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          space = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          apps = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
          capabilities = DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "preset"),
        ),
      )
    }

    fun fromJson(root: JSONObject): WorkspaceDisclosureState {
      val obj = root.optJSONObject("state") ?: root
      return WorkspaceDisclosureState(
        version = obj.optInt("version", 1),
        preset = ExperiencePreset.fromWireKey(obj.optString("preset", "focused")),
        firstSeenAt = obj.optString("firstSeenAt", ""),
        completedTurns = obj.optInt("completedTurns", 0),
        activeDays = obj.optInt("activeDays", 1),
        deepUnderstandingInvite = obj.optString("deepUnderstandingInvite", "pending"),
        modules = WorkspaceDisclosureModules.fromJson(obj.optJSONObject("modules")),
      )
    }
  }
}
