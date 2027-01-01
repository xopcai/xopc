package ai.xopc.mobile.ui.main

import androidx.annotation.DrawableRes
import ai.xopc.mobile.R

internal enum class AssistantIdeaTone {
  ACCENT,
  NEUTRAL,
  WARNING,
  SUCCESS,
}

internal data class AssistantIdeaSlot(
  val label: String,
  val options: List<String>,
)

internal data class AssistantIdeaItem(
  val id: String,
  val shortLabel: String,
  val iconKind: String,
  val tone: AssistantIdeaTone,
  val title: String,
  val subtitle: String,
  val prompt: String,
  val slots: List<AssistantIdeaSlot> = emptyList(),
  val featured: Boolean = false,
  val directSend: Boolean = false,
  val navigateHref: String? = null,
)

internal data class AssistantIdeaFloor(
  val id: String,
  val label: String,
  val subtitle: String,
  val items: List<AssistantIdeaItem>,
)

internal data class AssistantIdeaSlotSession(
  val item: AssistantIdeaItem,
  val slotIndex: Int = 0,
) {
  val currentSlot: AssistantIdeaSlot?
    get() = item.slots.takeIf { it.isNotEmpty() }?.let { list ->
      list[slotIndex.coerceIn(0, list.lastIndex)]
    }
}

internal data class AssistantIdeaPromptSegment(
  val text: String,
  val isSlot: Boolean,
)

internal data class AssistantIdeaSlotReplacement(
  val text: String,
  val nextSlotIndex: Int?,
  val caretOffset: Int,
)

internal object AssistantIdeasCatalog {
  @DrawableRes
  fun iconRes(iconKind: String): Int = when (iconKind) {
    "search" -> R.drawable.action_search
    "checklist" -> R.drawable.action_task_list
    "doc" -> R.drawable.material_description
    "bell" -> R.drawable.settings_bell
    "eye" -> R.drawable.action_eye
    "shield" -> R.drawable.settings_shield
    "clock" -> R.drawable.action_clock
    "calendar" -> R.drawable.material_calendar_month
    "mic" -> R.drawable.action_microphone
    "user" -> R.drawable.more_profile
    "plug" -> R.drawable.more_connections
    "sliders" -> R.drawable.settings_sliders
    else -> R.drawable.action_lightbulb
  }

  fun heroColdStartItem(isZh: Boolean): AssistantIdeaItem = if (isZh) {
    AssistantIdeaItem(
      id = "ada-idea-profile",
      shortLabel = "认识我",
      iconKind = "user",
      tone = AssistantIdeaTone.ACCENT,
      title = "1 分钟让我认识你",
      subtitle = "3 个轻问题建立个人记忆，后续协作更懂你",
      prompt = "先通过 3 个简短问题了解我的工作角色、当前重点目标和沟通偏好，帮我建立长期记忆画像。",
      directSend = true,
    )
  } else {
    AssistantIdeaItem(
      id = "ada-idea-profile",
      shortLabel = "Know me",
      iconKind = "user",
      tone = AssistantIdeaTone.ACCENT,
      title = "Get to know me in 1 minute",
      subtitle = "3 brief questions to build your long-term memory profile",
      prompt = "Ask me 3 brief questions about my role, current priorities, and collaboration preferences to build my long-term memory profile.",
      directSend = true,
    )
  }

  fun floors(isZh: Boolean, isColdStart: Boolean): List<AssistantIdeaFloor> = buildList {
    if (isColdStart) {
      add(onboardingFloor(isZh))
    }
    addAll(standardFloors(isZh))
  }

  fun quickCollarItems(isZh: Boolean, isColdStart: Boolean): List<AssistantIdeaItem> {
    val byId = standardFloors(isZh).flatMap { it.items }.associateBy { it.id }
    val ordered = if (isColdStart) {
      listOf("ada-idea-profile", "ada-idea-brief", "ada-idea-follow", "ada-idea-research")
    } else {
      listOf("ada-idea-research", "ada-idea-follow", "ada-idea-brief", "ada-idea-today")
    }
    return ordered.mapNotNull { byId[it] }
  }

  fun slotRanges(text: String): List<IntRange> {
    val zhRanges = matchedRanges(text, '「', '」')
    if (zhRanges.isNotEmpty()) return zhRanges
    return matchedRanges(text, '"', '"')
  }

  fun hasSlots(text: String): Boolean = slotRanges(text).isNotEmpty()

  fun initialSlotIndex(text: String): Int {
    val ranges = slotRanges(text)
    if (ranges.isEmpty()) return 0
    val emptyIndex = ranges.indexOfFirst { it.last - it.first == 1 }
    return if (emptyIndex >= 0) emptyIndex else 0
  }

  fun caretOffset(text: String): Int {
    val ranges = slotRanges(text)
    if (ranges.isEmpty()) return text.length
    val idx = initialSlotIndex(text).coerceIn(0, ranges.lastIndex)
    return ranges[idx].first + 1
  }

  fun replaceSlot(
    text: String,
    slotIndex: Int,
    value: String,
    totalSlots: Int,
  ): AssistantIdeaSlotReplacement {
    val ranges = slotRanges(text)
    if (ranges.isEmpty()) {
      return AssistantIdeaSlotReplacement(text = text, nextSlotIndex = null, caretOffset = text.length)
    }
    val targetIdx = slotIndex.coerceIn(0, ranges.lastIndex)
    val target = ranges[targetIdx]
    val isZhBracket = text[target.first] == '「'
    val wrapped = if (isZhBracket) "「$value」" else "\"$value\""
    val updated = text.substring(0, target.first) + wrapped + text.substring(target.last + 1)

    val nextIndex = slotIndex + 1
    if (nextIndex < totalSlots) {
      val updatedRanges = slotRanges(updated)
      if (nextIndex in updatedRanges.indices) {
        return AssistantIdeaSlotReplacement(
          text = updated,
          nextSlotIndex = nextIndex,
          caretOffset = updatedRanges[nextIndex].first + 1,
        )
      }
    }
    return AssistantIdeaSlotReplacement(
      text = updated,
      nextSlotIndex = null,
      caretOffset = updated.length,
    )
  }

  fun parsePromptSegments(text: String, emptyPlaceholder: String): List<AssistantIdeaPromptSegment> {
    val ranges = slotRanges(text)
    if (ranges.isEmpty()) return listOf(AssistantIdeaPromptSegment(text, isSlot = false))
    val segments = mutableListOf<AssistantIdeaPromptSegment>()
    var cursor = 0
    for (range in ranges) {
      if (cursor < range.first) {
        segments.add(AssistantIdeaPromptSegment(text.substring(cursor, range.first), isSlot = false))
      }
      val inner = if (range.first + 1 < range.last) text.substring(range.first + 1, range.last) else ""
      val isZhBracket = text[range.first] == '「'
      val display = if (inner.isEmpty()) {
        if (isZhBracket) "「$emptyPlaceholder」" else "\"$emptyPlaceholder\""
      } else {
        text.substring(range.first, range.last + 1)
      }
      segments.add(AssistantIdeaPromptSegment(display, isSlot = true))
      cursor = range.last + 1
    }
    if (cursor < text.length) {
      segments.add(AssistantIdeaPromptSegment(text.substring(cursor), isSlot = false))
    }
    return segments
  }

  private fun matchedRanges(text: String, open: Char, close: Char): List<IntRange> {
    val ranges = mutableListOf<IntRange>()
    var i = 0
    while (i < text.length) {
      if (text[i] != open) {
        i++
        continue
      }
      var j = i + 1
      var foundClose = -1
      while (j < text.length) {
        if (text[j] == close) {
          foundClose = j
          break
        }
        if (open != close && text[j] == open) break
        j++
      }
      if (foundClose != -1) {
        ranges.add(i..foundClose)
        i = foundClose + 1
      } else {
        i++
      }
    }
    return ranges
  }

  private fun onboardingFloor(isZh: Boolean): AssistantIdeaFloor = if (isZh) {
    AssistantIdeaFloor(
      id = "onboarding",
      label = "快速上手",
      subtitle = "3 步让 Ada 更懂你",
      items = listOf(
        heroColdStartItem(true).copy(id = "ada-ob-profile"),
        AssistantIdeaItem(
          id = "ada-ob-brief",
          shortLabel = "开启早报",
          iconKind = "clock",
          tone = AssistantIdeaTone.ACCENT,
          title = "开启每日早报推送",
          subtitle = "每天准点唤醒，整理热点与待办发到手机",
          prompt = "帮我设一个自动化：每天「早上 8:30」，整理「AI 行业动态与我的待办」并推送早报给我。",
          slots = listOf(
            AssistantIdeaSlot("时间", listOf("早上 8:30", "早上 9:00", "中午 12:30", "每周一早 9:00")),
            AssistantIdeaSlot("内容", listOf("AI 行业动态与我的待办", "今日日程与重点提醒", "GitHub 与项目进展")),
          ),
        ),
        AssistantIdeaItem(
          id = "ada-ob-connect",
          shortLabel = "连常用工具",
          iconKind = "plug",
          tone = AssistantIdeaTone.NEUTRAL,
          title = "连接日历 / 邮件 / GitHub",
          subtitle = "一键 OAuth 授权后，Ada 能主动发现风险与线索",
          prompt = "帮我看看有哪些常用工具（如日历、Gmail、GitHub）可以直接一键连接，并带我完成首次配置。",
          navigateHref = "/capabilities/connections",
        ),
      ),
    )
  } else {
    AssistantIdeaFloor(
      id = "onboarding",
      label = "Quick Start",
      subtitle = "3 steps to personalize Ada",
      items = listOf(
        heroColdStartItem(false).copy(id = "ada-ob-profile"),
        AssistantIdeaItem(
          id = "ada-ob-brief",
          shortLabel = "Daily brief",
          iconKind = "clock",
          tone = AssistantIdeaTone.ACCENT,
          title = "Turn on a daily morning brief",
          subtitle = "Wakes on schedule and pushes a concise digest to your phone",
          prompt = "Set up an automation for me: every \"day at 8:30 AM\", summarize \"AI news and my priorities\" and push a brief to me.",
          slots = listOf(
            AssistantIdeaSlot("time", listOf("day at 8:30 AM", "day at 9:00 AM", "weekday at 8:30 AM")),
            AssistantIdeaSlot("topic", listOf("AI news and my priorities", "today's schedule and tasks", "GitHub & project updates")),
          ),
        ),
        AssistantIdeaItem(
          id = "ada-ob-connect",
          shortLabel = "Connect apps",
          iconKind = "plug",
          tone = AssistantIdeaTone.NEUTRAL,
          title = "Connect Calendar, Email or GitHub",
          subtitle = "Authorize in one click so Ada can surface timely updates",
          prompt = "Show me which everyday tools like Calendar, Gmail, or GitHub I can connect and guide me through setup.",
          navigateHref = "/capabilities/connections",
        ),
      ),
    )
  }

  private fun standardFloors(isZh: Boolean): List<AssistantIdeaFloor> = if (isZh) {
    listOf(
      AssistantIdeaFloor(
        id = "delegate",
        label = "交办任务",
        subtitle = "派给后台执行并交付成果",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-research",
            shortLabel = "派个调研",
            iconKind = "search",
            tone = AssistantIdeaTone.ACCENT,
            title = "调研一个主题并整理成对比清单",
            subtitle = "联网深挖要点，自动沉淀为结构化笔记",
            prompt = "帮我完成一件事：深度调研「」，整理一份包含核心差异与结论的对比清单并保存为笔记。",
            slots = listOf(
              AssistantIdeaSlot("主题", listOf("移动端 AI 助手交互范式", "主流代码 Agent 对比", "个人知识库工具选型")),
            ),
            featured = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-plan",
            shortLabel = "拆解方案",
            iconKind = "checklist",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "把模糊目标拆成可执行行动方案",
            subtitle = "理清里程碑、优先级与今天就能开始的第 1 步",
            prompt = "帮我完成一件事：把「」这个目标拆解成 3 个阶段的可执行方案，并给出今天就能开始的第 1 步。",
            slots = listOf(
              AssistantIdeaSlot("目标", listOf("两周内上线移动端新引导", "准备下周产品评审会", "建立个人周复盘习惯")),
            ),
          ),
          AssistantIdeaItem(
            id = "ada-idea-summary",
            shortLabel = "整理纪要",
            iconKind = "doc",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "把长文或零散记录整理成结构化结论",
            subtitle = "提炼决策、待办责任人与下一步行动",
            prompt = "帮我把接下来发给你的「」整理成结构化纪要，单独列出核心结论和待办清单。",
            slots = listOf(
              AssistantIdeaSlot("材料类型", listOf("会议录音/草稿", "竞品调研链接", "群聊讨论记录")),
            ),
          ),
        ),
      ),
      AssistantIdeaFloor(
        id = "follow",
        label = "替我盯着",
        subtitle = "持续跟进，有变化再提醒",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-follow",
            shortLabel = "替我盯着",
            iconKind = "bell",
            tone = AssistantIdeaTone.ACCENT,
            title = "持续跟进一件事，有进展再提醒我",
            subtitle = "无需反复追问，到点或状态变化主动汇报",
            prompt = "帮我持续跟进「」，重点留意「」，有新进展或到截止前主动提醒我。",
            slots = listOf(
              AssistantIdeaSlot("事项", listOf("下周发版验收进度", "客户合同回签状态", "核心 PR 评审意见")),
              AssistantIdeaSlot("关注点", listOf("阻塞风险与负责人回复", "状态变更", "截止前 24 小时提醒")),
            ),
            featured = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-watch",
            shortLabel = "盯紧动态",
            iconKind = "eye",
            tone = AssistantIdeaTone.WARNING,
            title = "添加关注规则，长期盯紧某个主题",
            subtitle = "自动过滤噪音，只在重要变化时通知",
            prompt = "以后重点帮我盯着「」相关的动态，只在我需要决策或有重大变化时提醒我。",
            slots = listOf(
              AssistantIdeaSlot("关注主题", listOf("竞品移动端大版本更新", "核心客户工单与反馈", "模型 API 新特性")),
            ),
          ),
          AssistantIdeaItem(
            id = "ada-idea-risk",
            shortLabel = "巡检风险",
            iconKind = "shield",
            tone = AssistantIdeaTone.WARNING,
            title = "帮我排查本周项目的潜在延期风险",
            subtitle = "结合项目任务与近期进展提前预警",
            prompt = "帮我巡检一下「」本周的推进状态，找出可能延期的阻塞点并给出处理建议。",
            slots = listOf(
              AssistantIdeaSlot("范围", listOf("所有进行中的项目", "移动端发版项目", "我负责的高优任务")),
            ),
          ),
        ),
      ),
      AssistantIdeaFloor(
        id = "schedule",
        label = "定时简报",
        subtitle = "云端 7×24 准点唤醒并推送",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-brief",
            shortLabel = "定时早报",
            iconKind = "clock",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "设一个准点唤醒的定时简报",
            subtitle = "每天或每周自动汇总，推送精简摘要",
            prompt = "帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。",
            slots = listOf(
              AssistantIdeaSlot("频率", listOf("天早上 8:30", "周一早上 9:00", "天晚上 9:00", "周五下午 5:00")),
              AssistantIdeaSlot("主题", listOf("今日日程与待处理事项", "AI 产品与模型新动态", "项目本周关键变化")),
            ),
            featured = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-weekly",
            shortLabel = "每周复盘",
            iconKind = "calendar",
            tone = AssistantIdeaTone.SUCCESS,
            title = "每周五自动整理本周进展与周报草稿",
            subtitle = "沉淀工作成果，顺手生成简洁周报",
            prompt = "帮我设一个每周自动化：每周五「下午 5:30」，汇总我本周完成的任务与推进的项目，生成一份简洁周报草稿。",
            slots = listOf(
              AssistantIdeaSlot("时间", listOf("下午 5:30", "下午 4:00", "周日晚上 8:00")),
            ),
          ),
        ),
      ),
      AssistantIdeaFloor(
        id = "daily",
        label = "效率日常",
        subtitle = "随手梳理思路、日程与记忆",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-today",
            shortLabel = "梳理今日",
            iconKind = "calendar",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "梳理今天安排并预留专注时段",
            subtitle = "结合待办与日程，给出合理的节奏建议",
            prompt = "帮我梳理一下今天和明天的重点安排，指出最容易延误的事项，并建议 2 段不被打扰的专注时间。",
            featured = true,
            directSend = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-note",
            shortLabel = "记个灵感",
            iconKind = "mic",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "随手倾倒零散想法，整理成清晰笔记",
            subtitle = "直接说或贴草稿，Ada 自动归类保存",
            prompt = "我刚想到一个关于「」的想法，先发几句零散草稿，帮我整理成条理清晰的笔记：",
            slots = listOf(
              AssistantIdeaSlot("主题", listOf("产品新交互", "下阶段 OKR", "一篇分享提纲")),
            ),
          ),
          heroColdStartItem(true),
        ),
      ),
      AssistantIdeaFloor(
        id = "setup",
        label = "连接进阶",
        subtitle = "扩展工具授权与协作习惯",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-connect",
            shortLabel = "连常用工具",
            iconKind = "plug",
            tone = AssistantIdeaTone.ACCENT,
            title = "一键接入日历、邮件或 GitHub",
            subtitle = "授权后 Ada 能查日程、读邮件并追踪 PR",
            prompt = "帮我看看有哪些常用工具（如日历、Gmail、GitHub）可以直接一键连接，并带我完成配置。",
            navigateHref = "/capabilities/connections",
          ),
          AssistantIdeaItem(
            id = "ada-idea-habit",
            shortLabel = "教新习惯",
            iconKind = "sliders",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "给 Ada 定制一条专属协作约定",
            subtitle = "定制汇报格式、提醒时间或回复风格",
            prompt = "记住一条长期协作习惯：以后当我让你处理「」时，默认按「」的方式回复我。",
            slots = listOf(
              AssistantIdeaSlot("场景", listOf("每日早报", "调研对比", "会议纪要")),
              AssistantIdeaSlot("习惯", listOf("先给 3 条核心结论，再附细节", "控制在一屏内看完", "附带明确下一步建议")),
            ),
          ),
        ),
      ),
    )
  } else {
    listOf(
      AssistantIdeaFloor(
        id = "delegate",
        label = "Delegate",
        subtitle = "Hand off background work",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-research",
            shortLabel = "Research",
            iconKind = "search",
            tone = AssistantIdeaTone.ACCENT,
            title = "Research a topic into a comparison brief",
            subtitle = "Web deep dive saved straight to your notes",
            prompt = "Help me get this done: research \"\" and save a structured comparison brief with key takeaways to my notes.",
            slots = listOf(
              AssistantIdeaSlot("topic", listOf("Mobile AI UX patterns", "Coding agent comparison", "Personal knowledge tools")),
            ),
            featured = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-plan",
            shortLabel = "Action plan",
            iconKind = "checklist",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "Turn a goal into a clear action plan",
            subtitle = "Break down milestones and the first concrete step",
            prompt = "Help me get this done: break \"\" into a 3-stage plan and suggest the first step I can take today.",
            slots = listOf(
              AssistantIdeaSlot("goal", listOf("Ship mobile onboarding update", "Prepare next week's review", "Start a weekly review habit")),
            ),
          ),
          AssistantIdeaItem(
            id = "ada-idea-summary",
            shortLabel = "Summarize",
            iconKind = "doc",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "Distill notes or articles into clear takeaways",
            subtitle = "Extract decisions, owners, and action items",
            prompt = "Summarize the \"\" I'm about to share into key takeaways and an action checklist.",
            slots = listOf(
              AssistantIdeaSlot("source", listOf("meeting notes", "research article", "team discussion")),
            ),
          ),
        ),
      ),
      AssistantIdeaFloor(
        id = "follow",
        label = "Follow Up",
        subtitle = "Track updates without nagging",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-follow",
            shortLabel = "Follow up",
            iconKind = "bell",
            tone = AssistantIdeaTone.ACCENT,
            title = "Keep following an item and notify on updates",
            subtitle = "Ada tracks progress and pings you when it matters",
            prompt = "Keep following up on \"\", watching for \"\", and remind me when there is an update or before it is due.",
            slots = listOf(
              AssistantIdeaSlot("item", listOf("next week's release QA", "contract sign-off", "PR review comments")),
              AssistantIdeaSlot("signal", listOf("blockers & replies", "status changes", "24h before deadline")),
            ),
            featured = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-watch",
            shortLabel = "Watch topic",
            iconKind = "eye",
            tone = AssistantIdeaTone.WARNING,
            title = "Add a focus rule to watch a topic",
            subtitle = "Filter noise and alert only on important shifts",
            prompt = "Keep a close watch on updates about \"\" and only alert me when a decision or major change happens.",
            slots = listOf(
              AssistantIdeaSlot("topic", listOf("competitor mobile releases", "priority customer tickets", "new model API updates")),
            ),
          ),
          AssistantIdeaItem(
            id = "ada-idea-risk",
            shortLabel = "Check risks",
            iconKind = "shield",
            tone = AssistantIdeaTone.WARNING,
            title = "Check this week's projects for slip risks",
            subtitle = "Spot blockers early from recent task activity",
            prompt = "Review \"\" for this week, flag any likely delays or blockers, and suggest what to unblock first.",
            slots = listOf(
              AssistantIdeaSlot("scope", listOf("all active projects", "mobile release track", "my high-priority tasks")),
            ),
          ),
        ),
      ),
      AssistantIdeaFloor(
        id = "schedule",
        label = "Briefings",
        subtitle = "Scheduled digests to mobile",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-brief",
            shortLabel = "Daily brief",
            iconKind = "clock",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "Schedule an automated digest",
            subtitle = "Runs on time in the cloud and notifies your phone",
            prompt = "Set up an automation for me: every \"day at 8:30 AM\", summarize \"\" and send me a short brief.",
            slots = listOf(
              AssistantIdeaSlot("cadence", listOf("day at 8:30 AM", "Monday at 9:00 AM", "evening at 9:00 PM")),
              AssistantIdeaSlot("topic", listOf("today's schedule & pending items", "top AI product news", "key project changes")),
            ),
            featured = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-weekly",
            shortLabel = "Weekly recap",
            iconKind = "calendar",
            tone = AssistantIdeaTone.SUCCESS,
            title = "Draft a weekly progress recap every Friday",
            subtitle = "Summarize completed tasks into a clean update",
            prompt = "Set up a weekly automation: every Friday at \"5:30 PM\", summarize what I finished this week into a concise draft recap.",
            slots = listOf(
              AssistantIdeaSlot("time", listOf("5:30 PM", "4:00 PM", "Sunday 8:00 PM")),
            ),
          ),
        ),
      ),
      AssistantIdeaFloor(
        id = "daily",
        label = "Daily Flow",
        subtitle = "Planning, capture & memory",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-today",
            shortLabel = "Plan today",
            iconKind = "calendar",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "Plan today and protect focus blocks",
            subtitle = "Review priorities and carve out uninterrupted time",
            prompt = "Review my schedule for today and tomorrow, flag what could slip, and suggest 2 uninterrupted focus blocks.",
            featured = true,
            directSend = true,
          ),
          AssistantIdeaItem(
            id = "ada-idea-note",
            shortLabel = "Quick note",
            iconKind = "mic",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "Capture rough thoughts into a tidy note",
            subtitle = "Dictate or paste ideas; Ada organizes and saves them",
            prompt = "I have some rough thoughts on \"\". Let me share a few notes and turn them into a clean structured note:",
            slots = listOf(
              AssistantIdeaSlot("topic", listOf("product UX ideas", "next quarter goals", "an outline")),
            ),
          ),
          heroColdStartItem(false),
        ),
      ),
      AssistantIdeaFloor(
        id = "setup",
        label = "Connect",
        subtitle = "Tools & working preferences",
        items = listOf(
          AssistantIdeaItem(
            id = "ada-idea-connect",
            shortLabel = "Connect apps",
            iconKind = "plug",
            tone = AssistantIdeaTone.ACCENT,
            title = "Connect Calendar, Email or GitHub",
            subtitle = "Let Ada read schedules, inbox threads, and PRs",
            prompt = "Show me which everyday tools like Calendar, Gmail, or GitHub I can connect and guide me through setup.",
            navigateHref = "/capabilities/connections",
          ),
          AssistantIdeaItem(
            id = "ada-idea-habit",
            shortLabel = "Set habit",
            iconKind = "sliders",
            tone = AssistantIdeaTone.NEUTRAL,
            title = "Teach Ada a preferred response habit",
            subtitle = "Save a durable rule for format, tone, or timing",
            prompt = "Remember a working preference: whenever I ask for \"\", reply \"\" by default.",
            slots = listOf(
              AssistantIdeaSlot("scenario", listOf("daily briefs", "research comparisons", "meeting recaps")),
              AssistantIdeaSlot("style", listOf("with 3 key takeaways first", "short enough for one screen", "with clear next steps")),
            ),
          ),
        ),
      ),
    )
  }
}
