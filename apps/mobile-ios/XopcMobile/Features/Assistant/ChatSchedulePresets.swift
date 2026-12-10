import SwiftUI

extension ChatScheduleStarterTemplate {
    static var presets: [ChatScheduleStarterTemplate] {
        [
            ChatScheduleStarterTemplate(
                id: "pr",
                labelKey: "chat_schedule_template_pr_label",
                systemImage: "arrow.triangle.pull",
                mode: .watch,
                intervalMinutes: 15,
                promptKey: "chat_schedule_template_pr_prompt",
                stopConditionKey: "chat_schedule_template_pr_stop"
            ),
            ChatScheduleStarterTemplate(
                id: "build",
                labelKey: "chat_schedule_template_build_label",
                systemImage: "hammer",
                mode: .watch,
                intervalMinutes: 5,
                promptKey: "chat_schedule_template_build_prompt",
                stopConditionKey: "chat_schedule_template_build_stop"
            ),
            ChatScheduleStarterTemplate(
                id: "digest",
                labelKey: "chat_schedule_template_digest_label",
                systemImage: "text.badge.checkmark",
                mode: .direct,
                intervalMinutes: 60,
                promptKey: "chat_schedule_template_digest_prompt",
                stopConditionKey: nil
            )
        ]
    }
}

extension ChatScheduleStopSuggestion {
    static func presets(locale: Locale) -> [ChatScheduleStopSuggestion] {
        [
            ChatScheduleStopSuggestion(
                id: "pr",
                label: AppLocalization.string("chat_schedule_stop_chip_pr_label", locale: locale),
                value: AppLocalization.string("chat_schedule_stop_chip_pr_value", locale: locale)
            ),
            ChatScheduleStopSuggestion(
                id: "ci",
                label: AppLocalization.string("chat_schedule_stop_chip_ci_label", locale: locale),
                value: AppLocalization.string("chat_schedule_stop_chip_ci_value", locale: locale)
            ),
            ChatScheduleStopSuggestion(
                id: "noop",
                label: AppLocalization.string("chat_schedule_stop_chip_noop_label", locale: locale),
                value: AppLocalization.string("chat_schedule_stop_chip_noop_value", locale: locale)
            )
        ]
    }
}
