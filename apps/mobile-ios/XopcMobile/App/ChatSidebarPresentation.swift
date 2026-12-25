import SwiftUI

struct ChatSidebarPresentation<Sidebar: View>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let isOpen: Bool
    let canOpenBySwipe: Bool
    var isMenuOpen: Bool = false
    var onPrepareOpen: (() -> Void)?
    let onSetOpen: (Bool) -> Void
    @ViewBuilder let sidebar: () -> Sidebar

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(isOpen)
            .overlay {
                GeometryReader { geometry in
                    let width = min(350, geometry.size.width * 0.84)
                    ChatSidebarLayer(width: width, isOpen: isOpen, canOpenBySwipe: canOpenBySwipe,
                                     isMenuOpen: isMenuOpen, reduceMotion: reduceMotion,
                                     onPrepareOpen: onPrepareOpen,
                                     onSetOpen: onSetOpen, sidebar: sidebar())
                }
                .accessibilityHidden(!isOpen)
            }
    }
}

struct ChatSidebarSlide {
    let from: CGFloat
    let target: CGFloat
    let start: TimeInterval
    let duration: TimeInterval

    init(from: CGFloat, target: CGFloat, velocity: CGFloat, reduceMotion: Bool, start: TimeInterval) {
        self.from = from
        self.target = target
        self.start = start
        let remaining = target - from
        let base = MobileMotion.standardDuration * sqrt(abs(remaining))
        let flick = remaining * velocity > 0 ? 1.6 * abs(remaining / velocity) : base
        duration = reduceMotion || remaining == 0 ? 0 : max(0.08, min(base, flick))
    }

    /// Sample the same ease-out curve only when another gesture interrupts the slide.
    func position(at time: TimeInterval) -> CGFloat {
        guard duration > 0, time < start + duration else { return target }
        let progress = UnitCurve.easeOut.value(at: max(0, time - start) / duration)
        return from + (target - from) * progress
    }

    static func shouldSwitch(travel: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
        width > 0 && speed > -550 && (travel >= min(width * 0.32, 96) || (travel >= 24 && speed >= 550))
    }
}

private struct ChatSidebarLayer<Sidebar: View>: View {
    let width: CGFloat
    let isOpen: Bool
    let canOpenBySwipe: Bool
    let isMenuOpen: Bool
    let reduceMotion: Bool
    let onPrepareOpen: (() -> Void)?
    let onSetOpen: (Bool) -> Void
    let sidebar: Sidebar

    private struct Destination: Equatable {
        var open: Bool
        var release: Int
    }

    @State private var release = 0
    @State private var mounted = false
    @State private var reveal: CGFloat = 0
    @State private var dragOrigin: CGFloat?
    @State private var slide: ChatSidebarSlide?
    @State private var releaseVelocity: CGFloat = 0

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .background {
                if canOpenBySwipe {
                    HorizontalSwipeCapture(rightOnly: true, reserveBackEdge: true, reserveTrailingEdge: true,
                                           respectsHorizontalScroll: true, onDrag: drag,
                                           onEnd: { finish($0, velocity: $1, opening: true) })
                }
            }
            .overlay {
                Color.black.opacity(0.4 * reveal)
                    .ignoresSafeArea()
                    .onTapGesture { onSetOpen(false) }
                    .allowsHitTesting(isOpen || dragOrigin != nil)
                    .accessibilityHidden(true)
            }
            .overlay(alignment: .leading) {
                if mounted {
                    sidebar
                        .frame(width: width)
                        .background {
                            if isOpen, !isMenuOpen {
                                HorizontalSwipeCapture(leftOnly: true,
                                                       onDrag: drag,
                                                       onEnd: { finish($0, velocity: $1, opening: false) })
                            }
                        }
                        .offset(x: (reveal - 1) * width)
                        .allowsHitTesting(isOpen)
                        .accessibilityHidden(!isOpen)
                }
            }
            .allowsHitTesting(isOpen || dragOrigin != nil)
            // Even a cancelled drag entirely between two frames must settle.
            .onChange(of: Destination(open: isOpen, release: release), initial: true) { _, destination in
                dragOrigin = nil
                if destination.open {
                    mounted = true
                }
                settle(open: destination.open)
            }
            .onChange(of: canOpenBySwipe) { _, enabled in
                if !enabled, !isOpen, dragOrigin != nil {
                    finish(0, velocity: 0, opening: true)
                }
            }
    }

    private func drag(_ distance: CGFloat) {
        guard width > 0 else { return }
        let origin = dragOrigin ?? slide?.position(at: CACurrentMediaTime()) ?? reveal
        if dragOrigin == nil {
            dragOrigin = origin
            slide = nil
            mounted = true
            if !isOpen {
                onPrepareOpen?()
            }
        }
        reveal = min(1, max(0, origin + distance / width))
    }

    private func finish(_ distance: CGFloat, velocity: CGFloat, opening: Bool) {
        guard let origin = dragOrigin else { return }
        dragOrigin = nil
        release += 1
        guard width > 0, distance != 0 || velocity != 0 else { return }
        let final = min(1, max(0, origin + distance / width))
        let travel = (opening ? final : 1 - final) * width
        releaseVelocity = velocity / width
        if ChatSidebarSlide.shouldSwitch(travel: travel, speed: opening ? velocity : -velocity, width: width) {
            onSetOpen(opening)
        }
    }

    private func settle(open: Bool) {
        let now = CACurrentMediaTime()
        let next = ChatSidebarSlide(from: slide?.position(at: now) ?? reveal, target: open ? 1 : 0,
                                    velocity: releaseVelocity, reduceMotion: reduceMotion, start: now)
        slide = next
        releaseVelocity = 0
        withAnimation(next.duration > 0 ? .easeOut(duration: next.duration) : nil) { reveal = next.target }
    }
}

enum SidebarConversationAction: String {
    case markRead = "mark-read", pin, unpin, rename, share, archive, unarchive, delete
}

func sidebarGlyph(_ icon: String, size: CGFloat) -> some View {
    Image(icon).renderingMode(.template).resizable().frame(width: size, height: size).accessibilityHidden(true)
}
