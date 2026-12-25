import SwiftUI

struct SpaceApprovalSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let approval: SpacePendingApproval
    let onDecide: (Bool) -> Void

    private var iconName: String {
        switch approval.kind {
        case .permission: "shield.lefthalf.filled"
        case .automationProposal: "clock.badge.checkmark"
        case .resourceRequest: "link.badge.plus"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: iconName)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                Text(approval.title)
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
            }

            Text(approval.summary)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)

            if !approval.details.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(approval.details, id: \.self) { line in
                        HStack(alignment: .top, spacing: 8) {
                            Circle()
                                .fill(mobileTheme.action)
                                .frame(width: 6, height: 6)
                                .padding(.top, 6)
                            Text(line)
                                .font(.footnote)
                                .foregroundStyle(mobileTheme.foreground)
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: 12))
            }

            HStack(spacing: 12) {
                Button {
                    onDecide(true)
                } label: {
                    Text("允许继续")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 46)
                        .foregroundStyle(mobileTheme.onAction)
                        .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)

                Button {
                    onDecide(false)
                } label: {
                    Text("取消")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 46)
                        .foregroundStyle(mobileTheme.foreground)
                        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(20)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
    }
}

struct SpaceConflictResolutionSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let conflicts: [SpaceRecordConflictItem]
    let onKeepServer: (SpaceRecordConflictItem) -> Void
    let onKeepClient: (SpaceRecordConflictItem) -> Void

    var body: some View {
        NavigationStack {
            List {
                ForEach(conflicts) { conflict in
                    VStack(alignment: .leading, spacing: 10) {
                        Text("\(conflict.collection) · \(conflict.recordId)")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                        Text("电脑端已更新至 v\(conflict.serverRecord.version)，与手机离线修改冲突：")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("电脑端版本").font(.caption2.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
                            Text(conflict.serverRecord.dataJSON).font(.caption.monospaced()).lineLimit(4)
                        }
                        if let clientJSON = conflict.clientDataJSON {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("手机离线版本").font(.caption2.weight(.semibold)).foregroundStyle(mobileTheme.action)
                                Text(clientJSON).font(.caption.monospaced()).lineLimit(4)
                            }
                        }
                        HStack(spacing: 10) {
                            Button("采用手机修改") { onKeepClient(conflict) }
                                .buttonStyle(.borderedProminent)
                                .tint(mobileTheme.action)
                            Button("保留电脑端") { onKeepServer(conflict) }
                                .buttonStyle(.bordered)
                        }
                    }
                    .padding(.vertical, 6)
                }
            }
            .navigationTitle("离线同步冲突")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }
}
