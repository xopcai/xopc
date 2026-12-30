import SwiftUI
import UIKit

enum RealtimeVoiceImageEncoder {
    struct EncodedImage: Equatable, Sendable {
        let mimeType: String
        let dataURL: String
        let byteCount: Int
    }

    static let defaultMaxDimension: CGFloat = 1024
    /// Keeps the complete JSON WebSocket control frame comfortably under the 64 KiB gateway `maxPayload`.
    static let defaultMaxDataURLBytes = 48000

    static func encodeJPEGDataURL(
        from rawData: Data,
        maxDimension: CGFloat = defaultMaxDimension,
        maxDataURLBytes: Int = defaultMaxDataURLBytes
    ) -> EncodedImage? {
        guard let image = UIImage(data: rawData) else { return nil }
        return encodeJPEGDataURL(
            image: image,
            maxDimension: maxDimension,
            maxDataURLBytes: maxDataURLBytes
        )
    }

    static func encodeJPEGDataURL(
        image: UIImage,
        maxDimension: CGFloat = defaultMaxDimension,
        maxDataURLBytes: Int = defaultMaxDataURLBytes
    ) -> EncodedImage? {
        let dimensions: [CGFloat] = [maxDimension, min(maxDimension, 768), min(maxDimension, 512), min(maxDimension, 384)]
        let qualities: [CGFloat] = [0.76, 0.62, 0.48, 0.34, 0.24]
        for dimension in dimensions {
            let scaled = resizedImage(image, maxDimension: dimension)
            for quality in qualities {
                guard let jpegData = scaled.jpegData(compressionQuality: quality) else { continue }
                let dataURL = "data:image/jpeg;base64,\(jpegData.base64EncodedString())"
                if dataURL.utf8.count <= maxDataURLBytes {
                    return EncodedImage(mimeType: "image/jpeg", dataURL: dataURL, byteCount: jpegData.count)
                }
            }
        }
        return nil
    }

    private static func resizedImage(_ image: UIImage, maxDimension: CGFloat) -> UIImage {
        let size = image.size
        guard size.width > 0, size.height > 0 else { return image }
        let longestSide = max(size.width, size.height)
        guard longestSide > maxDimension else { return image }
        let scale = maxDimension / longestSide
        let targetSize = CGSize(
            width: max(1, (size.width * scale).rounded()),
            height: max(1, (size.height * scale).rounded())
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
        return renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: targetSize)) }
    }
}

struct RealtimeVoiceApprovalCardView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let approval: RealtimeVoiceApprovalRequest
    let isSubmitting: Bool
    let onDecision: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text(riskLabel)
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .foregroundStyle(riskForeground)
                    .background(riskBackground, in: .capsule)
                Text(approval.operation)
                    .font(.caption.monospaced())
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }

            Text(approval.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)

            if !approval.summary.isEmpty {
                Text(approval.summary)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let target = approval.target, !target.isEmpty {
                detailRow(label: AppLocalization.string("操作目标", locale: locale), value: target)
            }

            if let impact = approval.impact, !impact.isEmpty {
                detailRow(label: AppLocalization.string("影响范围", locale: locale), value: impact)
            }

            let previewRows = approval.formattedArgumentsPreview
            if !previewRows.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(previewRows.prefix(4), id: \.key) { row in
                        HStack(alignment: .top, spacing: 6) {
                            Text(row.key)
                                .font(.caption2.monospaced())
                                .foregroundStyle(mobileTheme.tertiary)
                            Text(row.value)
                                .font(.caption2.monospaced())
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(2)
                        }
                    }
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(mobileTheme.input, in: .rect(cornerRadius: 10))
            }

            HStack(spacing: 6) {
                Image(systemName: approval.requiresExplicitButtonTap ? "hand.tap.fill" : "waveform")
                    .font(.caption2)
                    .foregroundStyle(approval.requiresExplicitButtonTap ? mobileTheme.danger : mobileTheme.secondary)
                Text(confirmationHint)
                    .font(.caption2.weight(approval.requiresExplicitButtonTap ? .semibold : .regular))
                    .foregroundStyle(approval.requiresExplicitButtonTap ? mobileTheme.danger : mobileTheme.secondary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                approval.requiresExplicitButtonTap ? mobileTheme.dangerSoft : mobileTheme.input,
                in: .rect(cornerRadius: 10)
            )
            .accessibilityIdentifier("voice-approval-safety-guard")

            HStack(spacing: 10) {
                Button {
                    onDecision(false)
                } label: {
                    Text(AppLocalization.string("拒绝", locale: locale))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
                }
                .buttonStyle(.plain)
                .disabled(isSubmitting)
                .accessibilityIdentifier("voice-approval-deny")

                Button {
                    onDecision(true)
                } label: {
                    Text(AppLocalization.string("允许继续", locale: locale))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(approval.riskLevel == .high ? Color.white : mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(
                            approval.riskLevel == .high ? mobileTheme.danger : mobileTheme.action,
                            in: .rect(cornerRadius: mobileTheme.corner(12))
                        )
                }
                .buttonStyle(.plain)
                .disabled(isSubmitting)
                .accessibilityIdentifier("voice-approval-approve")
            }
        }
        .padding(16)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(20)))
        .accessibilityIdentifier("voice-approval-card")
    }

    private func detailRow(label: String, value: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text(label)
                .font(.caption2.weight(.medium))
                .foregroundStyle(mobileTheme.tertiary)
            Text(value)
                .font(.caption)
                .foregroundStyle(mobileTheme.foreground)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var riskLabel: String {
        switch approval.riskLevel {
        case .low: AppLocalization.string("低风险", locale: locale)
        case .medium: AppLocalization.string("中风险", locale: locale)
        case .high: AppLocalization.string("高风险", locale: locale)
        }
    }

    private var riskForeground: Color {
        switch approval.riskLevel {
        case .low: mobileTheme.success
        case .medium: mobileTheme.warningForeground
        case .high: mobileTheme.danger
        }
    }

    private var riskBackground: Color {
        switch approval.riskLevel {
        case .low: mobileTheme.successSoft
        case .medium: mobileTheme.warningFill
        case .high: mobileTheme.dangerSoft
        }
    }

    private var confirmationHint: String {
        if approval.riskLevel == .high {
            return AppLocalization.string("高风险操作，需要点击屏幕按钮确认", locale: locale)
        }
        if !approval.allowVoiceConfirm {
            return AppLocalization.string("此操作需要点击屏幕按钮确认", locale: locale)
        }
        return AppLocalization.string("可语音确认或点击按钮", locale: locale)
    }
}

struct RealtimeVoiceArtifactCardView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL

    let artifact: RealtimeVoiceArtifact
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: iconName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                Text(kindLabel)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(mobileTheme.accentSoft, in: .capsule)
                Text(artifact.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }

            if !artifact.content.isEmpty {
                if artifact.kind == .code || artifact.kind == .table {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(artifact.content)
                            .font(.caption.monospaced())
                            .foregroundStyle(mobileTheme.foreground)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(10)
                    .background(mobileTheme.input, in: .rect(cornerRadius: 10))
                } else {
                    Text(artifact.content)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            HStack(spacing: 10) {
                if !artifact.content.isEmpty {
                    Button {
                        UIPasteboard.general.string = artifact.content
                        copied = true
                        Task {
                            try? await Task.sleep(for: .seconds(1.5))
                            copied = false
                        }
                    } label: {
                        Label(
                            AppLocalization.string(copied ? "已复制" : "复制", locale: locale),
                            systemImage: copied ? "checkmark" : "doc.on.doc"
                        )
                        .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }

                if let urlString = artifact.url, let parsedURL = URL(string: urlString),
                   let scheme = parsedURL.scheme?.lowercased(), ["http", "https", "xopc"].contains(scheme)
                {
                    Button {
                        openURL(parsedURL)
                    } label: {
                        Label(AppLocalization.string("打开链接", locale: locale), systemImage: "arrow.up.right.square")
                            .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: 16))
        .accessibilityIdentifier("voice-artifact-card")
    }

    private var iconName: String {
        switch artifact.kind {
        case .code: "chevron.left.forwardslash.chevron.right"
        case .table: "tablecells"
        case .file: "doc.text"
        case .link: "link"
        case .summary: "text.alignleft"
        case .card, .unknown: "rectangle.text.below.rectangle"
        }
    }

    private var kindLabel: String {
        switch artifact.kind {
        case .code: AppLocalization.string("代码", locale: locale)
        case .table: AppLocalization.string("表格", locale: locale)
        case .file: AppLocalization.string("文件产物", locale: locale)
        case .link: AppLocalization.string("链接", locale: locale)
        case .summary: AppLocalization.string("摘要", locale: locale)
        case .card, .unknown: AppLocalization.string("卡片", locale: locale)
        }
    }
}

struct RealtimeVoiceWorkspaceDrawer: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let call: RealtimeVoiceCall

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if !call.pendingApprovals.isEmpty {
                            sectionHeader(
                                title: AppLocalization.string("审批请求", locale: locale),
                                count: call.pendingApprovals.count,
                                tint: mobileTheme.danger
                            )
                            ForEach(call.pendingApprovals) { approval in
                                RealtimeVoiceApprovalCardView(
                                    approval: approval,
                                    isSubmitting: call.isResolvingApproval(approval.requestId),
                                    onDecision: { approved in
                                        Task { await call.respondToApproval(requestId: approval.requestId, approved: approved) }
                                    }
                                )
                            }
                        }

                        if !call.artifacts.isEmpty {
                            sectionHeader(
                                title: AppLocalization.string("助手产物", locale: locale),
                                count: call.artifacts.count,
                                tint: mobileTheme.action
                            )
                            ForEach(call.artifacts) { artifact in
                                RealtimeVoiceArtifactCardView(artifact: artifact)
                            }
                        }

                        sectionHeader(
                            title: AppLocalization.string("实时字幕", locale: locale),
                            count: call.transcriptItems.count,
                            tint: mobileTheme.secondary
                        )

                        if call.transcriptItems.isEmpty, call.pendingApprovals.isEmpty, call.artifacts.isEmpty {
                            Text(AppLocalization.string("通话中的字幕、审批与助手产物会实时显示在这里", locale: locale))
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.secondary)
                                .multilineTextAlignment(.center)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 32)
                        } else if !call.transcriptItems.isEmpty {
                            VStack(alignment: .leading, spacing: 10) {
                                ForEach(call.transcriptItems) { item in
                                    transcriptRow(item)
                                }
                                Color.clear.frame(height: 1).id("workspace-transcript-bottom")
                            }
                        }
                    }
                    .padding(16)
                }
                .background(mobileTheme.canvas)
                .onChange(of: call.transcriptItems.count) {
                    withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
                        proxy.scrollTo("workspace-transcript-bottom", anchor: .bottom)
                    }
                }
            }
            .navigationTitle(AppLocalization.string("实时工作区", locale: locale))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(AppLocalization.string("关闭", locale: locale)) {
                        dismiss()
                    }
                }
            }
        }
        .accessibilityIdentifier("voice-workspace-drawer")
    }

    private func sectionHeader(title: String, count: Int, tint: Color) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            if count > 0 {
                Text("\(count)")
                    .font(.caption2.monospacedDigit().weight(.semibold))
                    .foregroundStyle(tint)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(tint.opacity(0.14), in: .capsule)
            }
            Spacer(minLength: 0)
        }
    }

    private func transcriptRow(_ item: RealtimeVoiceTranscriptItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(speakerLabel(for: item.role))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(item.role == .assistant ? mobileTheme.action : mobileTheme.secondary)
                if !item.isFinal {
                    Text(AppLocalization.string("输入中…", locale: locale))
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.tertiary)
                }
                Spacer(minLength: 0)
                Text(item.timestamp, style: .time)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(mobileTheme.tertiary)
            }
            Text(item.role == .attachment ? AppLocalization.string(item.text, locale: locale) : item.text)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
        .background(item.role == .assistant ? mobileTheme.assistantBubble : mobileTheme.panel, in: .rect(cornerRadius: 14))
    }

    private func speakerLabel(for role: RealtimeVoiceTranscriptItem.Role) -> String {
        switch role {
        case .user: AppLocalization.string("你", locale: locale)
        case .assistant: call.name.isEmpty ? AppLocalization.string("助手", locale: locale) : call.name
        case .attachment: AppLocalization.string("发送图片", locale: locale)
        }
    }
}

struct RealtimeVoiceOrbView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let tint: Color
    let muted: Bool
    let activePulse: Bool
    let energetic: Bool
    var diameter: CGFloat = 196
    var showRipple: Bool = true
    var showMuteGlyph: Bool = true

    var body: some View {
        TimelineView(.animation(paused: !activePulse)) { timeline in
            let elapsed = activePulse ? timeline.date.timeIntervalSinceReferenceDate : 0
            let speed: Double = energetic ? 2.4 : 1.15
            let phase = elapsed * speed
            let breathe = activePulse ? CGFloat((sin(phase) + 1) * 0.5) : 0
            let haloColor = muted ? mobileTheme.input : mobileTheme.accentSoft

            ZStack {
                Canvas { context, size in
                    let center = CGPoint(x: size.width / 2, y: size.height / 2)
                    let radius = min(size.width, size.height) / 2

                    // Atmospheric soft mist halo
                    let haloScale: CGFloat = activePulse ? (0.94 + breathe * (energetic ? 0.12 : 0.06)) : 0.96
                    let haloRadius = radius * 0.94 * haloScale
                    let haloRect = CGRect(
                        x: center.x - haloRadius,
                        y: center.y - haloRadius,
                        width: haloRadius * 2,
                        height: haloRadius * 2
                    )
                    context.fill(
                        Path(ellipseIn: haloRect),
                        with: .radialGradient(
                            Gradient(colors: [
                                haloColor.opacity(muted ? 0.55 : (energetic ? 0.92 : 0.72)),
                                haloColor.opacity(0.0)
                            ]),
                            center: center,
                            startRadius: radius * 0.18,
                            endRadius: haloRadius
                        )
                    )

                    // Subtle expanding acoustic ripple
                    if activePulse && !muted && showRipple && diameter >= 120 {
                        let rippleProgress = CGFloat((elapsed * (energetic ? 0.52 : 0.28)).truncatingRemainder(dividingBy: 1.0))
                        let rippleRadius = radius * (0.54 + rippleProgress * 0.42)
                        let rippleRect = CGRect(
                            x: center.x - rippleRadius,
                            y: center.y - rippleRadius,
                            width: rippleRadius * 2,
                            height: rippleRadius * 2
                        )
                        context.stroke(
                            Path(ellipseIn: rippleRect),
                            with: .color(tint.opacity(Double(1 - rippleProgress) * (energetic ? 0.34 : 0.18))),
                            lineWidth: 1.5
                        )
                    }

                    // Organic fluid secondary lobe
                    let amp = radius * (muted ? 0.015 : (energetic ? 0.065 : 0.032))
                    let baseR = radius * (0.54 + breathe * (energetic ? 0.045 : 0.02))
                    let outerPath = fluidBlobPath(
                        center: center,
                        baseRadius: baseR * 1.12,
                        amplitude: amp * 1.15,
                        phase: phase * 0.85 + 0.5
                    )
                    context.fill(
                        outerPath,
                        with: .color(tint.opacity(muted ? 0.22 : (energetic ? 0.34 : 0.22)))
                    )

                    // Sculpted luminous primary fluid body (stays luminous in both Light and Dark mode)
                    let bodyPath = fluidBlobPath(
                        center: center,
                        baseRadius: baseR,
                        amplitude: amp * 0.82,
                        phase: -phase * 1.05 + 2.1
                    )
                    let highlightCenter = CGPoint(
                        x: center.x - radius * 0.16 + CGFloat(cos(phase * 0.6)) * radius * 0.04,
                        y: center.y - radius * 0.18 + CGFloat(sin(phase * 0.7)) * radius * 0.04
                    )
                    context.fill(
                        bodyPath,
                        with: .radialGradient(
                            Gradient(colors: [
                                Color.white.opacity(muted ? 0.24 : 0.62),
                                tint.opacity(muted ? 0.44 : (energetic ? 0.88 : 0.78)),
                                tint.opacity(muted ? 0.60 : 0.96)
                            ]),
                            center: highlightCenter,
                            startRadius: radius * 0.04,
                            endRadius: baseR * 1.15
                        )
                    )
                }

                if muted && showMuteGlyph {
                    Image(systemName: "mic.slash.fill")
                        .font(.system(size: max(14, diameter * 0.18), weight: .medium))
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .frame(width: diameter, height: diameter)
        }
    }

    private func fluidBlobPath(
        center: CGPoint,
        baseRadius: CGFloat,
        amplitude: CGFloat,
        phase: Double
    ) -> Path {
        var path = Path()
        let steps = 64
        for step in 0...steps {
            let theta = (Double(step) / Double(steps)) * (.pi * 2)
            let w1 = sin(theta * 3 + phase) * Double(amplitude)
            let w2 = cos(theta * 2 - phase * 0.72) * Double(amplitude) * 0.6
            let r = baseRadius + CGFloat(w1 + w2)
            let point = CGPoint(
                x: center.x + CGFloat(cos(theta)) * r,
                y: center.y + CGFloat(sin(theta)) * r
            )
            if step == 0 {
                path.move(to: point)
            } else {
                path.addLine(to: point)
            }
        }
        path.closeSubpath()
        return path
    }
}
