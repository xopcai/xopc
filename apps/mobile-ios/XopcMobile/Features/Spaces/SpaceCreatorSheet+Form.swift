import PhotosUI
import SwiftUI
import UIKit

extension SpaceCreatorSheet {
    // MARK: - Compose View

    var composeContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let remixTargetPackage {
                HStack(spacing: 8) {
                    Image(systemName: "wand.and.stars")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                    Text("基于「\(remixTargetPackage.displayName)」二次定制")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
            }

            VStack(alignment: .leading, spacing: 10) {
                TextField(
                    remixTargetPackage == nil
                        ? "描述你想做的小应用，例如：每天记喝了多少杯咖啡，算有没有超过 400mg…"
                        : "告诉 Ada 你想怎么改，例如：增加每周统计图、默认按人民币显示…",
                    text: $ideaText,
                    axis: .vertical
                )
                .lineLimit(4 ... 8)
                .font(.body)
                .foregroundStyle(mobileTheme.foreground)

                if let referencePreviewImage {
                    HStack(spacing: 10) {
                        ZStack(alignment: .topTrailing) {
                            Image(uiImage: referencePreviewImage)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 64, height: 64)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            Button {
                                referenceImage = nil
                                self.referencePreviewImage = nil
                                selectedPhotoItem = nil
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.panel)
                                    .background(mobileTheme.foreground, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .offset(x: 5, y: -5)
                        }
                        Text("已附带参考图，Ada 会参考排版与核心功能生成手机应用")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                }
            }
            .padding(14)
            .frame(minHeight: 132, alignment: .topLeading)
            .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))

            VStack(alignment: .leading, spacing: 8) {
                Text("快捷补充（点选即拼入）")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(quickAdditiveChips, id: \.self) { chip in
                            Button {
                                selectionFeedback &+= 1
                                let trimmed = ideaText.trimmingCharacters(in: .whitespacesAndNewlines)
                                ideaText = trimmed.isEmpty ? "需要\(chip)" : "\(trimmed)，加上\(chip)"
                            } label: {
                                Text("+ \(chip)")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(mobileTheme.grouped, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            HStack(spacing: 10) {
                Button {
                    showPhotoPicker = true
                } label: {
                    Image(systemName: "photo")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: MobileDesignTokens.buttonHeightLg, height: MobileDesignTokens.buttonHeightLg)
                        .background(mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("选择参考图")

                holdToSpeakControl

                Button {
                    Task { await submitFreeCompose(skipStoreMatch: false) }
                } label: {
                    Group {
                        if submitting {
                            ProgressView().tint(mobileTheme.onAction)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.body.weight(.bold))
                        }
                    }
                    .frame(width: MobileDesignTokens.buttonHeightLg, height: MobileDesignTokens.buttonHeightLg)
                    .foregroundStyle(mobileTheme.onAction)
                    .background(canSubmitCompose ? mobileTheme.action : mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(!canSubmitCompose || submitting)
                .accessibilityLabel("开始制作")
            }
            .padding(.top, 4)
        }
    }

    private var canSubmitCompose: Bool {
        !ideaText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || referenceImage != nil
    }

    private var holdToSpeakControl: some View {
        let label: String = if transcribingVoice {
            "正在识别语音…"
        } else if holdingVoice {
            cancellingVoice ? "松开取消录音" : String(format: "正在聆听 %.0fs · 松开填入", voiceRecorder.duration)
        } else {
            "按住说话"
        }

        return HStack(spacing: 8) {
            Image(systemName: holdingVoice ? "waveform" : "mic.fill")
                .font(.subheadline.weight(.semibold))
            Text(label)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(cancellingVoice ? mobileTheme.danger : (holdingVoice ? mobileTheme.onAction : mobileTheme.foreground))
        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
        .background(
            cancellingVoice
                ? mobileTheme.dangerSoft
                : (holdingVoice ? mobileTheme.action : mobileTheme.input),
            in: Capsule()
        )
        .contentShape(Capsule())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    if !holdingVoice {
                        startVoiceCapture()
                    }
                    cancellingVoice = value.translation.height < -60
                }
                .onEnded { value in
                    finishVoiceCapture(cancelled: value.translation.height < -60)
                }
        )
    }

    // MARK: - Micro-Recipe View

    private func recipeGroups(_ preset: SpaceCreatorRecipePreset) -> some View {
        ForEach(preset.groups) { group in
            VStack(alignment: .leading, spacing: 8) {
                Text(group.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(group.options, id: \.self) { option in
                            let selected = recipeSelections[group.id]?.contains(option) ?? false
                            Button {
                                selectionFeedback &+= 1
                                var set = recipeSelections[group.id] ?? []
                                if group.multiSelect {
                                    if selected {
                                        set.remove(option)
                                    } else {
                                        set.insert(option)
                                    }
                                } else {
                                    set = [option]
                                }
                                recipeSelections[group.id] = set
                            } label: {
                                HStack(spacing: 5) {
                                    if selected {
                                        Image(systemName: "checkmark")
                                            .font(.caption2.weight(.bold))
                                    }
                                    Text(option)
                                        .font(.footnote.weight(selected ? .semibold : .regular))
                                }
                                .foregroundStyle(selected ? mobileTheme.action : mobileTheme.foreground)
                                .padding(.horizontal, 14)
                                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                                .background(selected ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }

    func recipeContent(_ preset: SpaceCreatorRecipePreset) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("点选你的习惯，2 秒开始制作")
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)

            recipeGroups(preset)

            if showRecipeExtraField {
                TextField("补充你的特殊想法（可选）…", text: $recipeExtraNote, axis: .vertical)
                    .lineLimit(2 ... 4)
                    .padding(12)
                    .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                    .font(.subheadline)
            } else {
                Button {
                    showRecipeExtraField = true
                } label: {
                    Label("还有额外想法？点此补充一句", systemImage: "plus.circle")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                }
                .buttonStyle(.plain)
            }

            Button {
                Task { await submitRecipe(preset) }
            } label: {
                HStack(spacing: 8) {
                    if submitting {
                        ProgressView().tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "sparkles")
                    }
                    Text(submitting ? "正在启动制作…" : "立即生成应用")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
    }

    // MARK: - Store High-Match Card

    @ViewBuilder
    private func storeMatchHeading(_ item: StoreAppItem) -> some View {
        HStack(spacing: 12) {
            Text("✨")
                .font(.title2)
                .frame(width: 48, height: 48)
                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    Text(item.displayName)
                        .font(.headline)
                        .foregroundStyle(mobileTheme.foreground)
                    if item.verified {
                        Image(systemName: "checkmark.seal.fill")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                Text(item.description)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
            }
        }

        Text("仅本地数据 · 离线可用 · 已完成手机深浅色适配")
            .font(.caption2)
            .foregroundStyle(mobileTheme.tertiary)
    }

    func storeMatchContent(_ item: StoreAppItem) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 12) {
                storeMatchHeading(item)

                Button {
                    Task { await installMatchedStoreApp(item, withCustomIdea: false) }
                } label: {
                    HStack(spacing: 8) {
                        if submitting {
                            ProgressView().tint(mobileTheme.onAction)
                        }
                        Text("直接装好并打开（约 2 秒）")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                    .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(submitting)

                Button {
                    Task { await installMatchedStoreApp(item, withCustomIdea: true) }
                } label: {
                    Text("基于它按我刚才的要求改版 (Remix)")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(submitting)
            }
            .padding(16)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))

            Button {
                Task { await submitFreeCompose(skipStoreMatch: true) }
            } label: {
                Text("不需要模板，按我的想法从零全新制作 ›")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
    }
}
