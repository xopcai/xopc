import SwiftUI

struct SpaceRefineBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Binding var instruction: String
    let isSubmitting: Bool
    let statusMessage: String?
    let onSubmit: () -> Void
    let onClose: () -> Void

    private let quickChips = ["加一个筛选", "优化手机排版", "加每日提醒"]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("让 Ada 修改这个空间", systemImage: "sparkles")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.body)
                        .foregroundStyle(mobileTheme.secondary)
                }
                .buttonStyle(.plain)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(quickChips, id: \.self) { chip in
                        Button {
                            instruction = instruction.isEmpty ? chip : "\(instruction) \(chip)"
                        } label: {
                            Text(chip)
                                .font(.caption)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(mobileTheme.card, in: Capsule())
                                .foregroundStyle(mobileTheme.foreground)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            HStack(spacing: 8) {
                TextField("描述你想调整的布局、字段或提醒…", text: $instruction, axis: .vertical)
                    .lineLimit(1...3)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: 16))
                    .font(.subheadline)

                Button(action: onSubmit) {
                    Group {
                        if isSubmitting {
                            ProgressView().tint(mobileTheme.onAction)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.subheadline.weight(.bold))
                        }
                    }
                    .frame(width: 40, height: 40)
                    .foregroundStyle(mobileTheme.onAction)
                    .background(mobileTheme.action, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(isSubmitting || instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if let statusMessage {
                Text(statusMessage)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
        }
        .padding(14)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 20))
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .padding(.horizontal, 12)
    }
}
