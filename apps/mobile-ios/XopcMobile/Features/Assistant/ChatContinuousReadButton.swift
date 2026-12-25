import SwiftUI

struct ChatContinuousReadButton: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let readAloud: ChatReadAloud
    let owner: UUID
    var isActive = true
    var searchOpen = false
    var onBeforeToggle: () -> Void = {}
    @State private var menuOpen = false

    private var isOwner: Bool {
        readAloud.owner == owner
    }

    private var continuousSelected: Bool {
        isOwner && readAloud.continuousEnabled
    }

    private var showPlayback: Bool {
        isActive && isOwner && readAloud.state != .idle
    }

    private var canToggle: Bool {
        isActive && isOwner && (continuousSelected || readAloud.canEnableContinuous)
    }

    private var statusTitle: LocalizedStringKey {
        switch readAloud.state {
        case .loading: "正在准备语音…"
        case .paused: "朗读已暂停"
        case .playing, .idle: "正在朗读"
        }
    }

    var body: some View {
        Group {
            if showPlayback {
                playbackButton
            } else {
                continuousToggleButton
            }
        }
        .onChange(of: showPlayback) {
            if !showPlayback {
                menuOpen = false
            }
        }
        .onChange(of: searchOpen) {
            if searchOpen {
                menuOpen = false
            }
        }
    }

    private var playbackButton: some View {
        Button {
            menuOpen.toggle()
        } label: {
            Group {
                if readAloud.state == .loading {
                    ProgressView()
                        .tint(mobileTheme.onAction)
                } else {
                    Image(systemName: readAloud.state == .paused ? "pause.fill" : "waveform")
                        .font(.title3)
                        .foregroundStyle(mobileTheme.onAction)
                }
            }
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(MobilePressStyle(radius: 22, restingBackground: mobileTheme.action))
        .accessibilityLabel(statusTitle)
        .accessibilityAddTraits(continuousSelected ? .isSelected : [])
        .accessibilityIdentifier(isActive ? "chat-header-read-aloud-playback" : "inactive-chat-header-read-aloud-playback")
        .popover(isPresented: $menuOpen, attachmentAnchor: .rect(.bounds), arrowEdge: .top) {
            playbackMenu
                .presentationCompactAdaptation(.popover)
        }
    }

    private var continuousToggleButton: some View {
        Button {
            onBeforeToggle()
            readAloud.toggleContinuous(owner: owner)
        } label: {
            Image(systemName: continuousSelected ? "speaker.wave.2.fill" : "speaker.slash")
                .font(.title3)
                .foregroundStyle(continuousSelected ? mobileTheme.action : mobileTheme.foreground)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(MobilePressStyle(
            radius: 22,
            restingBackground: continuousSelected ? mobileTheme.accentSoft : mobileTheme.panel
        ))
        .disabled(!canToggle)
        .opacity(canToggle ? 1 : 0.38)
        .accessibilityLabel(continuousSelected ? "停止连续朗读" : "连续朗读新回复")
        .accessibilityAddTraits(continuousSelected ? .isSelected : [])
        .accessibilityIdentifier(isActive ? "chat-header-continuous-read" : "inactive-chat-header-continuous-read")
    }

    private var playbackMenu: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(statusTitle)
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10)
                .padding(.top, 6)
                .padding(.bottom, 4)
            HStack(spacing: 2) {
                if readAloud.state == .playing || readAloud.state == .paused {
                    menuAction(readAloud.state == .paused ? "继续" : "暂停", id: "chat-read-aloud-toggle") {
                        readAloud.togglePlayback()
                    }
                }
                menuAction("停止", id: "chat-read-aloud-stop") {
                    readAloud.stop()
                }
            }
            if continuousSelected {
                HStack(spacing: 2) {
                    menuAction("停止连续朗读", id: "chat-read-aloud-stop-continuous") {
                        onBeforeToggle()
                        readAloud.toggleContinuous(owner: owner)
                    }
                }
            }
        }
        .padding(4)
        .frame(width: 176)
        .background(mobileTheme.panel)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-header-read-aloud-menu")
    }

    private func menuAction(_ title: LocalizedStringKey, id: String, action: @escaping () -> Void) -> some View {
        Button {
            menuOpen = false
            if showPlayback {
                action()
            }
        } label: {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .frame(maxWidth: .infinity, minHeight: 44)
                .padding(.horizontal, 6)
                .contentShape(RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous))
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(10), restingBackground: .clear))
        .accessibilityIdentifier(id)
    }
}
