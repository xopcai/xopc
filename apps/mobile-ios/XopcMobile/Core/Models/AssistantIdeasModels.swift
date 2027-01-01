// swiftlint:disable file_length
import Foundation

enum AssistantIdeaTone: String, Equatable, Sendable {
    case accent
    case neutral
    case warning
    case success
}

struct AssistantIdeaSlot: Equatable, Sendable {
    let label: String
    let options: [String]
}

struct AssistantIdeaItem: Identifiable, Equatable, Sendable {
    let id: String
    let shortLabel: String
    let iconKind: String
    let tone: AssistantIdeaTone
    let title: String
    let subtitle: String
    let prompt: String
    let slots: [AssistantIdeaSlot]
    let featured: Bool
    let directSend: Bool
    let navigateHref: String?

    init(
        id: String,
        shortLabel: String,
        iconKind: String,
        tone: AssistantIdeaTone,
        title: String,
        subtitle: String,
        prompt: String,
        slots: [AssistantIdeaSlot] = [],
        featured: Bool = false,
        directSend: Bool = false,
        navigateHref: String? = nil
    ) {
        self.id = id
        self.shortLabel = shortLabel
        self.iconKind = iconKind
        self.tone = tone
        self.title = title
        self.subtitle = subtitle
        self.prompt = prompt
        self.slots = slots
        self.featured = featured
        self.directSend = directSend
        self.navigateHref = navigateHref
    }
}

struct AssistantIdeaFloor: Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let subtitle: String
    let items: [AssistantIdeaItem]
}

struct AssistantIdeaSlotSession: Equatable, Sendable {
    let item: AssistantIdeaItem
    var slotIndex: Int

    var currentSlot: AssistantIdeaSlot? {
        guard !item.slots.isEmpty else { return nil }
        let clamped = min(max(0, slotIndex), item.slots.count - 1)
        return item.slots[clamped]
    }
}

enum PendingAssistantIdeaAction: Sendable {
    case prefill(AssistantIdeaItem)
    case directSend(AssistantIdeaItem)
    case navigate(String)
}

struct AssistantIdeaPromptSegment: Equatable, Sendable {
    let text: String
    let isSlot: Bool
}

struct AssistantIdeaSlotReplacement: Equatable, Sendable {
    let text: String
    let nextSlotIndex: Int?
    let caretOffset: Int
}

// swiftlint:disable:next type_body_length
enum AssistantIdeasCatalog {
    static func isChinese(_ locale: Locale) -> Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    // swiftlint:disable:next cyclomatic_complexity
    static func symbolName(for iconKind: String) -> String {
        switch iconKind {
        case "search": "magnifyingglass"
        case "checklist": "checklist"
        case "doc": "doc.text"
        case "bell": "bell"
        case "eye": "eye"
        case "shield": "shield"
        case "clock": "clock"
        case "calendar": "calendar"
        case "mic": "mic"
        case "user": "person"
        case "plug": "puzzlepiece.extension"
        case "sliders": "slider.horizontal.3"
        default: "sparkles"
        }
    }

    static func heroColdStartItem(isZh: Bool) -> AssistantIdeaItem {
        if isZh {
            return AssistantIdeaItem(
                id: "ada-idea-profile",
                shortLabel: "认识我",
                iconKind: "user",
                tone: .accent,
                title: "1 分钟让我认识你",
                subtitle: "3 个轻问题建立个人记忆，后续协作更懂你",
                prompt: "先通过 3 个简短问题了解我的工作角色、当前重点目标和沟通偏好，帮我建立长期记忆画像。",
                directSend: true
            )
        }
        return AssistantIdeaItem(
            id: "ada-idea-profile",
            shortLabel: "Know me",
            iconKind: "user",
            tone: .accent,
            title: "Get to know me in 1 minute",
            subtitle: "3 brief questions to build your long-term memory profile",
            prompt: "Ask me 3 brief questions about my role, current priorities, and collaboration preferences to build my long-term memory profile.",
            directSend: true
        )
    }

    static func floors(isZh: Bool, isColdStart: Bool) -> [AssistantIdeaFloor] {
        var result: [AssistantIdeaFloor] = []
        if isColdStart {
            result.append(onboardingFloor(isZh: isZh))
        }
        result.append(contentsOf: standardFloors(isZh: isZh))
        return result
    }

    static func quickCollarItems(isZh: Bool, isColdStart: Bool) -> [AssistantIdeaItem] {
        let all = standardFloors(isZh: isZh).flatMap(\.items)
        let byID = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
        let orderedIDs = isColdStart
            ? ["ada-idea-profile", "ada-idea-brief", "ada-idea-follow", "ada-idea-research"]
            : ["ada-idea-research", "ada-idea-follow", "ada-idea-brief", "ada-idea-today"]
        return orderedIDs.compactMap { byID[$0] }
    }

    static func slotRanges(in text: String) -> [Range<String.Index>] {
        let zhRanges = matchedRanges(in: text, open: "「", close: "」")
        if !zhRanges.isEmpty {
            return zhRanges
        }
        return matchedRanges(in: text, open: "\"", close: "\"")
    }

    static func hasSlots(in text: String) -> Bool {
        !slotRanges(in: text).isEmpty
    }

    static func initialSlotIndex(for text: String) -> Int {
        let ranges = slotRanges(in: text)
        guard !ranges.isEmpty else { return 0 }
        if let emptyIndex = ranges.firstIndex(where: { text.distance(from: $0.lowerBound, to: $0.upperBound) == 2 }) {
            return emptyIndex
        }
        return 0
    }

    static func caretOffset(for text: String) -> Int {
        let ranges = slotRanges(in: text)
        guard !ranges.isEmpty else { return text.utf16.count }
        let idx = initialSlotIndex(for: text)
        let target = ranges[min(idx, ranges.count - 1)]
        let inside = text.index(after: target.lowerBound)
        return inside.utf16Offset(in: text)
    }

    static func replaceSlot(
        in text: String,
        slotIndex: Int,
        value: String,
        totalSlots: Int
    ) -> AssistantIdeaSlotReplacement {
        let ranges = slotRanges(in: text)
        guard !ranges.isEmpty else {
            return AssistantIdeaSlotReplacement(text: text, nextSlotIndex: nil, caretOffset: text.utf16.count)
        }
        let targetIndex = min(max(0, slotIndex), ranges.count - 1)
        let target = ranges[targetIndex]
        let usesChineseBrackets = text[target.lowerBound] == "「"
        let wrapped = usesChineseBrackets ? "「\(value)」" : "\"\(value)\""
        var updated = text
        updated.replaceSubrange(target, with: wrapped)

        let nextIndex = slotIndex + 1
        if nextIndex < totalSlots {
            let updatedRanges = slotRanges(in: updated)
            if updatedRanges.indices.contains(nextIndex) {
                let nextRange = updatedRanges[nextIndex]
                let caret = updated.index(after: nextRange.lowerBound).utf16Offset(in: updated)
                return AssistantIdeaSlotReplacement(text: updated, nextSlotIndex: nextIndex, caretOffset: caret)
            }
        }
        return AssistantIdeaSlotReplacement(text: updated, nextSlotIndex: nil, caretOffset: updated.utf16.count)
    }

    static func parsePromptSegments(_ text: String, emptyPlaceholder: String) -> [AssistantIdeaPromptSegment] {
        let ranges = slotRanges(in: text)
        guard !ranges.isEmpty else {
            return [AssistantIdeaPromptSegment(text: text, isSlot: false)]
        }
        var segments: [AssistantIdeaPromptSegment] = []
        var cursor = text.startIndex
        for range in ranges {
            if cursor < range.lowerBound {
                segments.append(.init(text: String(text[cursor ..< range.lowerBound]), isSlot: false))
            }
            let innerStart = text.index(after: range.lowerBound)
            let innerEnd = text.index(before: range.upperBound)
            let inner = innerStart < innerEnd ? String(text[innerStart ..< innerEnd]) : ""
            let isZhBracket = text[range.lowerBound] == "「"
            let display: String = if inner.isEmpty {
                isZhBracket ? "「\(emptyPlaceholder)」" : "\"\(emptyPlaceholder)\""
            } else {
                String(text[range])
            }
            segments.append(.init(text: display, isSlot: true))
            cursor = range.upperBound
        }
        if cursor < text.endIndex {
            segments.append(.init(text: String(text[cursor ..< text.endIndex]), isSlot: false))
        }
        return segments
    }

    private static func matchedRanges(in text: String, open: Character, close: Character) -> [Range<String.Index>] {
        var ranges: [Range<String.Index>] = []
        var index = text.startIndex
        while index < text.endIndex {
            guard text[index] == open else {
                index = text.index(after: index)
                continue
            }
            var search = text.index(after: index)
            var foundClose: String.Index?
            while search < text.endIndex {
                if text[search] == close {
                    foundClose = search
                    break
                }
                if open != close, text[search] == open {
                    break
                }
                search = text.index(after: search)
            }
            if let closeIndex = foundClose {
                let end = text.index(after: closeIndex)
                ranges.append(index ..< end)
                index = end
            } else {
                index = text.index(after: index)
            }
        }
        return ranges
    }

    // swiftlint:disable:next function_body_length
    private static func onboardingFloor(isZh: Bool) -> AssistantIdeaFloor {
        if isZh {
            let hero = heroColdStartItem(isZh: true)
            let onboardingProfile = AssistantIdeaItem(
                id: "ada-ob-profile",
                shortLabel: hero.shortLabel,
                iconKind: hero.iconKind,
                tone: hero.tone,
                title: hero.title,
                subtitle: hero.subtitle,
                prompt: hero.prompt,
                directSend: hero.directSend
            )
            return AssistantIdeaFloor(
                id: "onboarding",
                label: "快速上手",
                subtitle: "3 步让 Ada 更懂你",
                items: [
                    onboardingProfile,
                    AssistantIdeaItem(
                        id: "ada-ob-brief",
                        shortLabel: "开启早报",
                        iconKind: "clock",
                        tone: .accent,
                        title: "开启每日早报推送",
                        subtitle: "每天准点唤醒，整理热点与待办发到手机",
                        prompt: "帮我设一个自动化：每天「早上 8:30」，整理「AI 行业动态与我的待办」并推送早报给我。",
                        slots: [
                            AssistantIdeaSlot(label: "时间", options: ["早上 8:30", "早上 9:00", "中午 12:30", "每周一早 9:00"]),
                            AssistantIdeaSlot(label: "内容", options: ["AI 行业动态与我的待办", "今日日程与重点提醒", "GitHub 与项目进展"])
                        ]
                    ),
                    AssistantIdeaItem(
                        id: "ada-ob-connect",
                        shortLabel: "连常用工具",
                        iconKind: "plug",
                        tone: .neutral,
                        title: "连接日历 / 邮件 / GitHub",
                        subtitle: "一键 OAuth 授权后，Ada 能主动发现风险与线索",
                        prompt: "帮我看看有哪些常用工具（如日历、Gmail、GitHub）可以直接一键连接，并带我完成首次配置。",
                        navigateHref: "/capabilities/connections"
                    )
                ]
            )
        }
        let hero = heroColdStartItem(isZh: false)
        let onboardingProfile = AssistantIdeaItem(
            id: "ada-ob-profile",
            shortLabel: hero.shortLabel,
            iconKind: hero.iconKind,
            tone: hero.tone,
            title: hero.title,
            subtitle: hero.subtitle,
            prompt: hero.prompt,
            directSend: hero.directSend
        )
        return AssistantIdeaFloor(
            id: "onboarding",
            label: "Quick Start",
            subtitle: "3 steps to personalize Ada",
            items: [
                onboardingProfile,
                AssistantIdeaItem(
                    id: "ada-ob-brief",
                    shortLabel: "Daily brief",
                    iconKind: "clock",
                    tone: .accent,
                    title: "Turn on a daily morning brief",
                    subtitle: "Wakes on schedule and pushes a concise digest to your phone",
                    prompt: "Set up an automation for me: every \"day at 8:30 AM\", summarize \"AI news and my priorities\" and push a brief to me.",
                    slots: [
                        AssistantIdeaSlot(label: "time", options: ["day at 8:30 AM", "day at 9:00 AM", "weekday at 8:30 AM"]),
                        AssistantIdeaSlot(label: "topic", options: ["AI news and my priorities", "today's schedule and tasks", "GitHub & project updates"])
                    ]
                ),
                AssistantIdeaItem(
                    id: "ada-ob-connect",
                    shortLabel: "Connect apps",
                    iconKind: "plug",
                    tone: .neutral,
                    title: "Connect Calendar, Email or GitHub",
                    subtitle: "Authorize in one click so Ada can surface timely updates",
                    prompt: "Show me which everyday tools like Calendar, Gmail, or GitHub I can connect and guide me through setup.",
                    navigateHref: "/capabilities/connections"
                )
            ]
        )
    }

    // swiftlint:disable:next function_body_length
    private static func standardFloors(isZh: Bool) -> [AssistantIdeaFloor] {
        if isZh {
            return [
                AssistantIdeaFloor(
                    id: "delegate",
                    label: "交办任务",
                    subtitle: "派给后台执行并交付成果",
                    items: [
                        AssistantIdeaItem(
                            id: "ada-idea-research",
                            shortLabel: "派个调研",
                            iconKind: "search",
                            tone: .accent,
                            title: "调研一个主题并整理成对比清单",
                            subtitle: "联网深挖要点，自动沉淀为结构化笔记",
                            prompt: "帮我完成一件事：深度调研「」，整理一份包含核心差异与结论的对比清单并保存为笔记。",
                            slots: [
                                AssistantIdeaSlot(label: "主题", options: ["移动端 AI 助手交互范式", "主流代码 Agent 对比", "个人知识库工具选型"])
                            ],
                            featured: true
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-plan",
                            shortLabel: "拆解方案",
                            iconKind: "checklist",
                            tone: .neutral,
                            title: "把模糊目标拆成可执行行动方案",
                            subtitle: "理清里程碑、优先级与今天就能开始的第 1 步",
                            prompt: "帮我完成一件事：把「」这个目标拆解成 3 个阶段的可执行方案，并给出今天就能开始的第 1 步。",
                            slots: [
                                AssistantIdeaSlot(label: "目标", options: ["两周内上线移动端新引导", "准备下周产品评审会", "建立个人周复盘习惯"])
                            ]
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-summary",
                            shortLabel: "整理纪要",
                            iconKind: "doc",
                            tone: .neutral,
                            title: "把长文或零散记录整理成结构化结论",
                            subtitle: "提炼决策、待办责任人与下一步行动",
                            prompt: "帮我把接下来发给你的「」整理成结构化纪要，单独列出核心结论和待办清单。",
                            slots: [
                                AssistantIdeaSlot(label: "材料类型", options: ["会议录音/草稿", "竞品调研链接", "群聊讨论记录"])
                            ]
                        )
                    ]
                ),
                AssistantIdeaFloor(
                    id: "follow",
                    label: "替我盯着",
                    subtitle: "持续跟进，有变化再提醒",
                    items: [
                        AssistantIdeaItem(
                            id: "ada-idea-follow",
                            shortLabel: "替我盯着",
                            iconKind: "bell",
                            tone: .accent,
                            title: "持续跟进一件事，有进展再提醒我",
                            subtitle: "无需反复追问，到点或状态变化主动汇报",
                            prompt: "帮我持续跟进「」，重点留意「」，有新进展或到截止前主动提醒我。",
                            slots: [
                                AssistantIdeaSlot(label: "事项", options: ["下周发版验收进度", "客户合同回签状态", "核心 PR 评审意见"]),
                                AssistantIdeaSlot(label: "关注点", options: ["阻塞风险与负责人回复", "状态变更", "截止前 24 小时提醒"])
                            ],
                            featured: true
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-watch",
                            shortLabel: "盯紧动态",
                            iconKind: "eye",
                            tone: .warning,
                            title: "添加关注规则，长期盯紧某个主题",
                            subtitle: "自动过滤噪音，只在重要变化时通知",
                            prompt: "以后重点帮我盯着「」相关的动态，只在我需要决策或有重大变化时提醒我。",
                            slots: [
                                AssistantIdeaSlot(label: "关注主题", options: ["竞品移动端大版本更新", "核心客户工单与反馈", "模型 API 新特性"])
                            ]
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-risk",
                            shortLabel: "巡检风险",
                            iconKind: "shield",
                            tone: .warning,
                            title: "帮我排查本周项目的潜在延期风险",
                            subtitle: "结合项目任务与近期进展提前预警",
                            prompt: "帮我巡检一下「」本周的推进状态，找出可能延期的阻塞点并给出处理建议。",
                            slots: [
                                AssistantIdeaSlot(label: "范围", options: ["所有进行中的项目", "移动端发版项目", "我负责的高优任务"])
                            ]
                        )
                    ]
                ),
                AssistantIdeaFloor(
                    id: "schedule",
                    label: "定时简报",
                    subtitle: "云端 7×24 准点唤醒并推送",
                    items: [
                        AssistantIdeaItem(
                            id: "ada-idea-brief",
                            shortLabel: "定时早报",
                            iconKind: "clock",
                            tone: .neutral,
                            title: "设一个准点唤醒的定时简报",
                            subtitle: "每天或每周自动汇总，推送精简摘要",
                            prompt: "帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。",
                            slots: [
                                AssistantIdeaSlot(label: "频率", options: ["天早上 8:30", "周一早上 9:00", "天晚上 9:00", "周五下午 5:00"]),
                                AssistantIdeaSlot(label: "主题", options: ["今日日程与待处理事项", "AI 产品与模型新动态", "项目本周关键变化"])
                            ],
                            featured: true
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-weekly",
                            shortLabel: "每周复盘",
                            iconKind: "calendar",
                            tone: .success,
                            title: "每周五自动整理本周进展与周报草稿",
                            subtitle: "沉淀工作成果，顺手生成简洁周报",
                            prompt: "帮我设一个每周自动化：每周五「下午 5:30」，汇总我本周完成的任务与推进的项目，生成一份简洁周报草稿。",
                            slots: [
                                AssistantIdeaSlot(label: "时间", options: ["下午 5:30", "下午 4:00", "周日晚上 8:00"])
                            ]
                        )
                    ]
                ),
                AssistantIdeaFloor(
                    id: "daily",
                    label: "效率日常",
                    subtitle: "随手梳理思路、日程与记忆",
                    items: [
                        AssistantIdeaItem(
                            id: "ada-idea-today",
                            shortLabel: "梳理今日",
                            iconKind: "calendar",
                            tone: .neutral,
                            title: "梳理今天安排并预留专注时段",
                            subtitle: "结合待办与日程，给出合理的节奏建议",
                            prompt: "帮我梳理一下今天和明天的重点安排，指出最容易延误的事项，并建议 2 段不被打扰的专注时间。",
                            featured: true,
                            directSend: true
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-note",
                            shortLabel: "记个灵感",
                            iconKind: "mic",
                            tone: .neutral,
                            title: "随手倾倒零散想法，整理成清晰笔记",
                            subtitle: "直接说或贴草稿，Ada 自动归类保存",
                            prompt: "我刚想到一个关于「」的想法，先发几句零散草稿，帮我整理成条理清晰的笔记：",
                            slots: [
                                AssistantIdeaSlot(label: "主题", options: ["产品新交互", "下阶段 OKR", "一篇分享提纲"])
                            ]
                        ),
                        heroColdStartItem(isZh: true)
                    ]
                ),
                AssistantIdeaFloor(
                    id: "setup",
                    label: "连接进阶",
                    subtitle: "扩展工具授权与协作习惯",
                    items: [
                        AssistantIdeaItem(
                            id: "ada-idea-connect",
                            shortLabel: "连常用工具",
                            iconKind: "plug",
                            tone: .accent,
                            title: "一键接入日历、邮件或 GitHub",
                            subtitle: "授权后 Ada 能查日程、读邮件并追踪 PR",
                            prompt: "帮我看看有哪些常用工具（如日历、Gmail、GitHub）可以直接一键连接，并带我完成配置。",
                            navigateHref: "/capabilities/connections"
                        ),
                        AssistantIdeaItem(
                            id: "ada-idea-habit",
                            shortLabel: "教新习惯",
                            iconKind: "sliders",
                            tone: .neutral,
                            title: "给 Ada 定制一条专属协作约定",
                            subtitle: "定制汇报格式、提醒时间或回复风格",
                            prompt: "记住一条长期协作习惯：以后当我让你处理「」时，默认按「」的方式回复我。",
                            slots: [
                                AssistantIdeaSlot(label: "场景", options: ["每日早报", "调研对比", "会议纪要"]),
                                AssistantIdeaSlot(label: "习惯", options: ["先给 3 条核心结论，再附细节", "控制在一屏内看完", "附带明确下一步建议"])
                            ]
                        )
                    ]
                )
            ]
        }

        return [
            AssistantIdeaFloor(
                id: "delegate",
                label: "Delegate",
                subtitle: "Hand off background work",
                items: [
                    AssistantIdeaItem(
                        id: "ada-idea-research",
                        shortLabel: "Research",
                        iconKind: "search",
                        tone: .accent,
                        title: "Research a topic into a comparison brief",
                        subtitle: "Web deep dive saved straight to your notes",
                        prompt: "Help me get this done: research \"\" and save a structured comparison brief with key takeaways to my notes.",
                        slots: [
                            AssistantIdeaSlot(label: "topic", options: ["Mobile AI UX patterns", "Coding agent comparison", "Personal knowledge tools"])
                        ],
                        featured: true
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-plan",
                        shortLabel: "Action plan",
                        iconKind: "checklist",
                        tone: .neutral,
                        title: "Turn a goal into a clear action plan",
                        subtitle: "Break down milestones and the first concrete step",
                        prompt: "Help me get this done: break \"\" into a 3-stage plan and suggest the first step I can take today.",
                        slots: [
                            AssistantIdeaSlot(label: "goal", options: ["Ship mobile onboarding update", "Prepare next week's review", "Start a weekly review habit"])
                        ]
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-summary",
                        shortLabel: "Summarize",
                        iconKind: "doc",
                        tone: .neutral,
                        title: "Distill notes or articles into clear takeaways",
                        subtitle: "Extract decisions, owners, and action items",
                        prompt: "Summarize the \"\" I'm about to share into key takeaways and an action checklist.",
                        slots: [
                            AssistantIdeaSlot(label: "source", options: ["meeting notes", "research article", "team discussion"])
                        ]
                    )
                ]
            ),
            AssistantIdeaFloor(
                id: "follow",
                label: "Follow Up",
                subtitle: "Track updates without nagging",
                items: [
                    AssistantIdeaItem(
                        id: "ada-idea-follow",
                        shortLabel: "Follow up",
                        iconKind: "bell",
                        tone: .accent,
                        title: "Keep following an item and notify on updates",
                        subtitle: "Ada tracks progress and pings you when it matters",
                        prompt: "Keep following up on \"\", watching for \"\", and remind me when there is an update or before it is due.",
                        slots: [
                            AssistantIdeaSlot(label: "item", options: ["next week's release QA", "contract sign-off", "PR review comments"]),
                            AssistantIdeaSlot(label: "signal", options: ["blockers & replies", "status changes", "24h before deadline"])
                        ],
                        featured: true
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-watch",
                        shortLabel: "Watch topic",
                        iconKind: "eye",
                        tone: .warning,
                        title: "Add a focus rule to watch a topic",
                        subtitle: "Filter noise and alert only on important shifts",
                        prompt: "Keep a close watch on updates about \"\" and only alert me when a decision or major change happens.",
                        slots: [
                            AssistantIdeaSlot(label: "topic", options: ["competitor mobile releases", "priority customer tickets", "new model API updates"])
                        ]
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-risk",
                        shortLabel: "Check risks",
                        iconKind: "shield",
                        tone: .warning,
                        title: "Check this week's projects for slip risks",
                        subtitle: "Spot blockers early from recent task activity",
                        prompt: "Review \"\" for this week, flag any likely delays or blockers, and suggest what to unblock first.",
                        slots: [
                            AssistantIdeaSlot(label: "scope", options: ["all active projects", "mobile release track", "my high-priority tasks"])
                        ]
                    )
                ]
            ),
            AssistantIdeaFloor(
                id: "schedule",
                label: "Briefings",
                subtitle: "Scheduled digests to mobile",
                items: [
                    AssistantIdeaItem(
                        id: "ada-idea-brief",
                        shortLabel: "Daily brief",
                        iconKind: "clock",
                        tone: .neutral,
                        title: "Schedule an automated digest",
                        subtitle: "Runs on time in the cloud and notifies your phone",
                        prompt: "Set up an automation for me: every \"day at 8:30 AM\", summarize \"\" and send me a short brief.",
                        slots: [
                            AssistantIdeaSlot(label: "cadence", options: ["day at 8:30 AM", "Monday at 9:00 AM", "evening at 9:00 PM"]),
                            AssistantIdeaSlot(label: "topic", options: ["today's schedule & pending items", "top AI product news", "key project changes"])
                        ],
                        featured: true
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-weekly",
                        shortLabel: "Weekly recap",
                        iconKind: "calendar",
                        tone: .success,
                        title: "Draft a weekly progress recap every Friday",
                        subtitle: "Summarize completed tasks into a clean update",
                        prompt: "Set up a weekly automation: every Friday at \"5:30 PM\", summarize what I finished this week into a concise draft recap.",
                        slots: [
                            AssistantIdeaSlot(label: "time", options: ["5:30 PM", "4:00 PM", "Sunday 8:00 PM"])
                        ]
                    )
                ]
            ),
            AssistantIdeaFloor(
                id: "daily",
                label: "Daily Flow",
                subtitle: "Planning, capture & memory",
                items: [
                    AssistantIdeaItem(
                        id: "ada-idea-today",
                        shortLabel: "Plan today",
                        iconKind: "calendar",
                        tone: .neutral,
                        title: "Plan today and protect focus blocks",
                        subtitle: "Review priorities and carve out uninterrupted time",
                        prompt: "Review my schedule for today and tomorrow, flag what could slip, and suggest 2 uninterrupted focus blocks.",
                        featured: true,
                        directSend: true
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-note",
                        shortLabel: "Quick note",
                        iconKind: "mic",
                        tone: .neutral,
                        title: "Capture rough thoughts into a tidy note",
                        subtitle: "Dictate or paste ideas; Ada organizes and saves them",
                        prompt: "I have some rough thoughts on \"\". Let me share a few notes and turn them into a clean structured note:",
                        slots: [
                            AssistantIdeaSlot(label: "topic", options: ["product UX ideas", "next quarter goals", "an outline"])
                        ]
                    ),
                    heroColdStartItem(isZh: false)
                ]
            ),
            AssistantIdeaFloor(
                id: "setup",
                label: "Connect",
                subtitle: "Tools & working preferences",
                items: [
                    AssistantIdeaItem(
                        id: "ada-idea-connect",
                        shortLabel: "Connect apps",
                        iconKind: "plug",
                        tone: .accent,
                        title: "Connect Calendar, Email or GitHub",
                        subtitle: "Let Ada read schedules, inbox threads, and PRs",
                        prompt: "Show me which everyday tools like Calendar, Gmail, or GitHub I can connect and guide me through setup.",
                        navigateHref: "/capabilities/connections"
                    ),
                    AssistantIdeaItem(
                        id: "ada-idea-habit",
                        shortLabel: "Set habit",
                        iconKind: "sliders",
                        tone: .neutral,
                        title: "Teach Ada a preferred response habit",
                        subtitle: "Save a durable rule for format, tone, or timing",
                        prompt: "Remember a working preference: whenever I ask for \"\", reply \"\" by default.",
                        slots: [
                            AssistantIdeaSlot(label: "scenario", options: ["daily briefs", "research comparisons", "meeting recaps"]),
                            AssistantIdeaSlot(label: "style", options: ["with 3 key takeaways first", "short enough for one screen", "with clear next steps"])
                        ]
                    )
                ]
            )
        ]
    }
}
