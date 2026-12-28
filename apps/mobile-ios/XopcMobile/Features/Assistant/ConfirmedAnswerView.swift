import Foundation
import SwiftUI

struct ConfirmedAnswerView: View {
    let message: TimelineMessage
    let configuration: GatewayConfiguration
    let conversationID: String?
    let animate: Bool
    var inlineSelection: InlineMarkdownSelectionConfig?
    var onDisplayedTextChange: ((String) -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var displayed = ""
    @State private var initializedMessageID: String?
    @State private var completedMessageID: String?
    @State private var pacer = AdaptiveStreamPacer()
    @State private var latestText = ""
    @State private var latestPending = false
    @State private var latestRevealAnswer = false
    @State private var paceTask: Task<Void, Never>?

    private var pacingAllowed: Bool {
        animate && !reduceMotion && scenePhase == .active
    }

    private var shouldPaceMessage: Bool {
        guard pacingAllowed else { return false }
        if message.conversationSurface {
            return message.isPending || (initializedMessageID == message.id && displayed != message.text)
        }
        return message.revealAnswer && completedMessageID != message.id
    }

    private var effectiveText: String {
        if initializedMessageID == message.id {
            return displayed
        }
        guard pacingAllowed else { return message.text }
        let opening = AdaptiveStreamPacer.initialDisplayCount(
            for: message.text.count,
            isPending: message.isPending,
            conversationSurface: message.conversationSurface,
            revealAnswer: message.revealAnswer && completedMessageID != message.id
        )
        return opening >= message.text.count ? message.text : String(message.text.prefix(opening))
    }

    var body: some View {
        let renderedText = effectiveText
        let catchingUp = renderedText != message.text
        let streaming = (message.isPending && message.conversationSurface) || catchingUp
        let usePersistedParts = !streaming && !message.markdownParts.isEmpty && renderedText == message.text

        MarkdownBodyView(
            parts: usePersistedParts ? message.markdownParts : [],
            configuration: configuration,
            conversationID: conversationID,
            markdown: usePersistedParts ? nil : renderedText,
            streaming: streaming,
            inlineSelection: streaming ? nil : inlineSelection
        )
        .onAppear {
            syncForCurrentMessage(isInitial: true)
        }
        .onDisappear {
            cancelPacing()
        }
        .onChange(of: message.id) {
            syncForCurrentMessage(isInitial: true)
        }
        .onChange(of: message.text) {
            syncForCurrentMessage(isInitial: false)
        }
        .onChange(of: message.isPending) {
            latestPending = message.isPending
            if !message.isPending, message.revealAnswer, displayed == message.text {
                completedMessageID = message.id
            }
            if !message.isPending, displayed != message.text, pacingAllowed {
                startPacingIfNeeded()
            }
        }
        .onChange(of: message.revealAnswer) {
            latestRevealAnswer = message.revealAnswer
            syncForCurrentMessage(isInitial: false)
        }
        .onChange(of: pacingAllowed) { _, allowed in
            if !allowed {
                flushImmediately()
            } else {
                syncForCurrentMessage(isInitial: false)
            }
        }
    }

    private static func nowMs() -> Double {
        ProcessInfo.processInfo.systemUptime * 1000.0
    }

    private func cancelPacing() {
        paceTask?.cancel()
        paceTask = nil
    }

    private func publishDisplayed(_ text: String) {
        if displayed != text {
            displayed = text
        }
        onDisplayedTextChange?(text)
    }

    private func flushImmediately() {
        cancelPacing()
        latestText = message.text
        latestPending = message.isPending
        latestRevealAnswer = message.revealAnswer
        initializedMessageID = message.id
        pacer.reset(to: message.text.count)
        publishDisplayed(message.text)
        if message.revealAnswer {
            completedMessageID = message.id
        }
    }

    private func syncForCurrentMessage(isInitial: Bool) {
        latestText = message.text
        latestPending = message.isPending
        latestRevealAnswer = message.revealAnswer

        let messageChanged = initializedMessageID != message.id
        if isInitial || messageChanged {
            cancelPacing()
            initializedMessageID = message.id
            guard pacingAllowed else {
                pacer.reset(to: message.text.count)
                publishDisplayed(message.text)
                if message.revealAnswer {
                    completedMessageID = message.id
                }
                return
            }
            let opening = AdaptiveStreamPacer.initialDisplayCount(
                for: message.text.count,
                isPending: message.isPending,
                conversationSurface: message.conversationSurface,
                revealAnswer: message.revealAnswer && completedMessageID != message.id
            )
            let initialText = opening >= message.text.count ? message.text : String(message.text.prefix(opening))
            pacer.reset(to: message.text.count)
            publishDisplayed(initialText)
            if opening < message.text.count {
                startPacingIfNeeded()
            } else if message.revealAnswer, !message.isPending {
                completedMessageID = message.id
            }
            return
        }

        guard shouldPaceMessage else {
            flushImmediately()
            return
        }

        if !message.text.hasPrefix(displayed) {
            cancelPacing()
            pacer.reset(to: message.text.count)
            publishDisplayed(message.text)
            if message.revealAnswer, !message.isPending {
                completedMessageID = message.id
            }
            return
        }

        pacer.observe(targetCount: message.text.count, nowMs: Self.nowMs())
        if displayed.count < message.text.count {
            startPacingIfNeeded()
        }
    }

    private func startPacingIfNeeded() {
        guard paceTask == nil, pacingAllowed else { return }
        paceTask = Task { @MainActor in
            defer { paceTask = nil }
            while !Task.isCancelled {
                guard shouldContinuePacingStep() else { break }
                let intervalMs = AdaptiveStreamPacer.commitIntervalMs(for: latestText)
                do {
                    try await Task.sleep(for: .milliseconds(intervalMs))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                guard advancePacerStep() else { break }
            }
        }
    }

    private func shouldContinuePacingStep() -> Bool {
        let target = latestText
        if !target.hasPrefix(displayed) {
            pacer.reset(to: target.count)
            publishDisplayed(target)
            return false
        }
        if displayed.count >= target.count {
            if !latestPending, latestRevealAnswer {
                completedMessageID = message.id
            }
            return false
        }
        return true
    }

    private func advancePacerStep() -> Bool {
        let updatedTarget = latestText
        if !updatedTarget.hasPrefix(displayed) {
            pacer.reset(to: updatedTarget.count)
            publishDisplayed(updatedTarget)
            return false
        }
        let ended = !latestPending
        let nextCount = pacer.nextCount(
            displayedCount: displayed.count,
            targetCount: updatedTarget.count,
            nowMs: Self.nowMs(),
            streamEnded: ended
        )
        if nextCount != displayed.count {
            let nextText = nextCount >= updatedTarget.count ? updatedTarget : String(updatedTarget.prefix(nextCount))
            publishDisplayed(nextText)
        }
        if nextCount >= updatedTarget.count {
            if ended, latestRevealAnswer {
                completedMessageID = message.id
            }
            return false
        }
        return true
    }
}
