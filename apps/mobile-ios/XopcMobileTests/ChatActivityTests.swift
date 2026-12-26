import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

struct ChatActivityTests {
    @Test func liveActivityBuildsUnifiedTimelineWithMilestonesAndGroupedToolSteps() {
        var progress = AssistantRunProgress(runID: "r")
        #expect(progress.runningTool == nil)

        applyTimelineEvents(to: &progress)

        #expect(progress.completedToolCount == 4)
        let workRows = progress.executionDrawerRows(isAssistant: false)
        #expect(workRows == [
            LiveStepRow(id: "ms:2", kind: "milestone", title: "梳理移动端现状", target: nil, count: 1, meta: nil, status: "done"),
            LiveStepRow(id: "c1", kind: "tool", title: "检索代码库实现", target: nil, count: 2, meta: "1.2s", status: "done"),
            LiveStepRow(id: "c3", kind: "tool", title: "运行自动化测试", target: "pnpm test", count: 1, meta: "已超时 · 1.5s", status: "error"),
            LiveStepRow(id: "ms:3", kind: "milestone", title: "正在核对关键细节", target: nil, count: 1, meta: nil, status: "running")
        ])
        let adaRows = progress.executionDrawerRows(isAssistant: true)
        #expect(adaRows == [
            LiveStepRow(id: "ms:2", kind: "milestone", title: "梳理思路", target: nil, count: 1, meta: nil, status: "done"),
            LiveStepRow(id: "c1", kind: "tool", title: "查找相关内容", target: nil, count: 2, meta: nil, status: "done"),
            LiveStepRow(id: "c3", kind: "tool", title: "运行自动化测试", target: nil, count: 1, meta: nil, status: "error"),
            LiveStepRow(id: "ms:3", kind: "milestone", title: "正在核对细节", target: nil, count: 1, meta: nil, status: "running")
        ])
    }

    @Test func historyAggregatesCompletedToolStepCountsPerTurn() throws {
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"step","turnId":"turn-1","role":"assistant","content":"","rawContent":[
            {"type":"tool_use","id":"t1","name":"web_search","status":"done"},
            {"type":"tool_use","id":"t2","name":"read_file","status":"done"}]},
         {"id":"final","turnId":"turn-1","role":"assistant","content":"完成","rawContent":[
            {"type":"text","text":"完成","presentation":"answer"}]}]
        """#.utf8))
        let rows = AssistantState.timeline(from: messages)
        #expect(rows.count == 1)
        #expect(rows.first?.executionStepCount == 2)
    }

    private func applyTimelineEvents(to progress: inout AssistantRunProgress) {
        // Opener status is not recorded as a drawer milestone
        progress.apply(.init(name: "run_start", sequence: 1, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: nil, stage: nil,
                             liveStatus: .init(seq: 1, phase: "analyzing", source: "opener", text: "正在分析代码与架构", ambientText: "正在分析代码架构")))
        // Thinking heading becomes a milestone
        progress.apply(.init(name: "progress", sequence: 2, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: nil, stage: "thinking",
                             liveStatus: .init(seq: 2, phase: "thinking", source: "thinking", text: "正在梳理移动端现状", ambientText: "正在梳理思路")))
        // Internal discovery tool is hidden
        progress.apply(.init(name: "tool_start", sequence: 3, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "tool_search", stage: nil,
                             toolCallId: "d1", toolActivity: .init(isInternal: true)))
        progress.apply(.init(name: "tool_end", sequence: 4, messageId: nil, delta: nil, offset: nil,
                             status: "success", errorMessage: nil, toolName: "tool_search", stage: nil,
                             toolCallId: "d1", toolActivity: .init(isInternal: true)))
        progress.apply(.init(name: "tool_start", sequence: 5, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c1", toolActivity: .init(label: "检索代码库实现", ambientLabel: "查找相关内容")))
        progress.apply(.init(name: "tool_end", sequence: 6, messageId: nil, delta: nil, offset: nil,
                             status: "error", errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c1", toolActivity: .init(detail: "退出码 1", durationMs: 300)))
        progress.apply(.init(name: "tool_start", sequence: 7, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c2", toolActivity: .init(label: "检索代码库实现", ambientLabel: "查找相关内容")))
        progress.apply(.init(name: "tool_end", sequence: 8, messageId: nil, delta: nil, offset: nil,
                             status: "success", errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c2", toolActivity: .init(durationMs: 900)))
        progress.apply(.init(name: "tool_start", sequence: 9, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c3", toolActivity: .init(label: "运行自动化测试")))
        progress.apply(.init(name: "progress", sequence: 10, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: "tool_update",
                             toolCallId: "c3", toolActivity: .init(label: "运行自动化测试", target: "pnpm test")))
        progress.apply(.init(name: "tool_end", sequence: 11, messageId: nil, delta: nil, offset: nil,
                             status: "error", errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c3", toolActivity: .init(detail: "已超时", durationMs: 1500)))
        // Narrator milestone remains active at the tail
        progress.apply(.init(name: "progress", sequence: 12, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: nil, stage: "narrator",
                             liveStatus: .init(seq: 3, phase: "verifying", source: "narrator", text: "正在核对关键细节", ambientText: "正在核对细节")))
    }

    @Test func timelineScrollMetricsFollowsBottomAndShiftsUpOnKeyboardShrink() {
        let metrics = ChatTimelineScrollMetrics()
        let initial = metrics.update(contentHeight: 1000, containerHeight: 730, topInset: 128, bottomInset: 24, offsetY: 294)
        #expect(!initial.shrank)
        #expect(metrics.wasAtBottom)
        #expect(metrics.bottomOffsetYIfShort == nil)

        let shrunk = metrics.update(contentHeight: 1000, containerHeight: 390, topInset: 128, bottomInset: 24, offsetY: 294)
        #expect(shrunk.shrank)
        #expect(shrunk.wasAtBottomBeforeUpdate)
        #expect(metrics.maxOffsetY == 634)
        #expect(metrics.bottomOffsetYIfShort == 634)
        #expect(metrics.targetOffsetYOnShrink(result: shrunk, keepBottomAnchored: true, shiftWithKeyboard: true) == 634)

        let midMetrics = ChatTimelineScrollMetrics()
        _ = midMetrics.update(contentHeight: 1400, containerHeight: 730, topInset: 128, bottomInset: 24, offsetY: 100)
        let midShrunk = midMetrics.update(contentHeight: 1400, containerHeight: 390, topInset: 128, bottomInset: 24, offsetY: 100)
        #expect(midMetrics.targetOffsetYOnShrink(result: midShrunk, keepBottomAnchored: false, shiftWithKeyboard: true) == 440)
        #expect(midMetrics.targetOffsetYOnShrink(result: midShrunk, keepBottomAnchored: false, shiftWithKeyboard: false) == nil)
    }

    @MainActor
    @Test func chatTimelineScrollViewMovesMessagesUpWhenContainerShrinksForKeyboard() async {
        let model = KeyboardScrollHarnessModel()
        let commands = ChatTimelineScrollCommands()
        let host = UIHostingController(rootView: KeyboardScrollHarnessView(model: model, commands: commands))
        let window = if let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
            UIWindow(windowScene: scene)
        } else {
            UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        }
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        try? await Task.sleep(for: .milliseconds(200))

        let scrollView = firstScrollView(in: host.view)
        #expect(scrollView != nil)
        let beforeBounds = scrollView?.bounds.height ?? 0
        let beforeOffset = scrollView?.contentOffset.y ?? 0

        // Simulate tapping composer + keyboard shrinking the ScrollView height by 340pt.
        model.focused = true
        model.height = 360
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        try? await Task.sleep(for: .milliseconds(400))

        let afterBounds = scrollView?.bounds.height ?? 0
        let afterOffset = scrollView?.contentOffset.y ?? 0
        let maxOffset = scrollView.map {
            $0.contentSize.height + $0.adjustedContentInset.bottom - $0.bounds.height
        } ?? 0
        #expect(afterBounds < beforeBounds - 250,
                "Expected ScrollView bounds to shrink (beforeBounds=\(beforeBounds), afterBounds=\(afterBounds))")
        #expect(afterOffset > beforeOffset + 250,
                "Expected messages to move up on keyboard shrink (before=\(beforeOffset), after=\(afterOffset), max=\(maxOffset))")
        #expect(abs(afterOffset - maxOffset) < 20,
                "Expected timeline anchored at bottom above keyboard (after=\(afterOffset), max=\(maxOffset))")
        window.isHidden = true
    }

    @MainActor
    private func firstScrollView(in view: UIView) -> UIScrollView? {
        if let scroll = view as? UIScrollView {
            return scroll
        }
        for child in view.subviews {
            if let match = firstScrollView(in: child) {
                return match
            }
        }
        return nil
    }
}

@MainActor
private final class KeyboardScrollHarnessModel: ObservableObject {
    @Published var height: CGFloat = 700
    @Published var focused = false
}

private struct KeyboardScrollHarnessView: View {
    @ObservedObject var model: KeyboardScrollHarnessModel
    let commands: ChatTimelineScrollCommands

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                ForEach(0 ..< 25, id: \.self) { idx in
                    Text("Message \(idx)")
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                }
            }
            .padding(16)
        }
        .contentMargins(.bottom, 24, for: .scrollContent)
        .modifier(ChatTimelineAlignment(
            commands: commands,
            keepBottomAnchored: true,
            shiftWithKeyboard: model.focused,
            onJumpCompleted: { _ in }
        ))
        .frame(width: 390, height: model.height)
        .frame(maxHeight: .infinity, alignment: .top)
    }
}
