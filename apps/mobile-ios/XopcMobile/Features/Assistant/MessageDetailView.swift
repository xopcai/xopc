import SwiftUI

struct MessageDetailView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    let message: TimelineMessage
    let configuration: GatewayConfiguration
    let conversationID: String?
    let assistantState: AssistantState?

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: AppLocalization.string("消息详情", locale: locale),
                closeID: "message-detail-close",
                onClose: { dismiss() }
            )
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let timestampMs = message.timestampMs {
                        Text(verbatim: ChatTimestamp.formatSeparator(timestampMs, locale: locale))
                            .mobileTextStyle(.caption)
                            .monospacedDigit()
                            .foregroundStyle(mobileTheme.tertiary)
                            .padding(.top, 14)
                            .accessibilityIdentifier("message-detail-timestamp")
                    }
                    if !message.markdownParts.isEmpty {
                        MarkdownBodyView(parts: message.markdownParts, configuration: configuration, conversationID: conversationID)
                            .padding(.vertical, 22)
                    } else if message.text.isEmpty {
                        Text("无文本内容")
                            .padding(.vertical, 22)
                    } else {
                        Text(verbatim: message.text)
                            .textSelection(.enabled)
                            .padding(.vertical, 22)
                    }
                    if !message.references.isEmpty {
                        Divider()
                        Text("引用").font(.headline).padding(.top, 18)
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(message.references) { reference in
                                Label(reference.title, systemImage: reference.kind.systemImage)
                            }
                        }
                        .padding(.vertical, 14)
                    }
                    if !message.attachments.isEmpty {
                        Divider()
                        Text("附件").font(.headline).padding(.top, 18)
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(message.attachments) { attachment in
                                if attachment.isImage, let uri = attachment.imageSource {
                                    MarkdownImageView(
                                        alt: attachment.name ?? "图片",
                                        source: uri,
                                        configuration: configuration,
                                        conversationID: conversationID,
                                        compact: true,
                                        gallery: message.attachments.filter(\.isImage)
                                    )
                                } else if attachment.isAudio, let conversationID {
                                    ChatAudioAttachmentView(
                                        attachment: attachment,
                                        configuration: configuration,
                                        conversationID: conversationID
                                    )
                                } else {
                                    ChatAttachmentPreview(
                                        attachment: attachment,
                                        configuration: configuration,
                                        conversationID: conversationID
                                    )
                                }
                            }
                        }
                        .padding(.vertical, 14)
                    }
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 28)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(mobileTheme.panel)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("message-detail-content")
        .mobileSheetPreset(.large)
    }
}
