import SwiftUI
import UIKit

struct ChatSidebarPresentation<Sidebar: View>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var colorScheme
    let isOpen: Bool
    let canOpenBySwipe: Bool
    var isMenuOpen: Bool = false
    let onSetOpen: (Bool) -> Void
    @ViewBuilder let sidebar: () -> Sidebar

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(isOpen)
            .overlay {
                ChatSidebarOverlayRepresentable(
                    config: ChatSidebarOverlayConfig(
                        isOpen: isOpen, canOpenBySwipe: canOpenBySwipe, isMenuOpen: isMenuOpen,
                        reduceMotion: reduceMotion, colorScheme: colorScheme, onSetOpen: onSetOpen
                    ),
                    content: ChatSidebarHostedContent(
                        sidebar: sidebar(), mobileTheme: mobileTheme, locale: locale, openURL: openURL
                    )
                )
                .ignoresSafeArea()
                .accessibilityHidden(!isOpen)
            }
    }
}

struct ChatSidebarSlide {
    let from, target: CGFloat
    let start, duration: TimeInterval

    init(from: CGFloat, target: CGFloat, velocity: CGFloat, reduceMotion: Bool, start: TimeInterval) {
        self.from = from; self.target = target; self.start = start
        let remaining = target - from
        let base = MobileMotion.standardDuration * sqrt(abs(remaining))
        let flick = remaining * velocity > 0 ? 1.6 * abs(remaining / velocity) : base
        duration = reduceMotion || remaining == 0 ? 0 : max(0.08, min(base, flick))
    }

    /// Sample the same ease-out curve only when another gesture interrupts the slide.
    func position(at time: TimeInterval) -> CGFloat {
        guard duration > 0, time < start + duration else { return target }
        return from + (target - from) * UnitCurve.easeOut.value(at: max(0, time - start) / duration)
    }

    static func shouldSwitch(travel: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
        width > 0 && speed > -550 && (travel >= min(width * 0.32, 96) || (travel >= 24 && speed >= 550))
    }
}

private struct ChatSidebarOverlayConfig {
    let isOpen, canOpenBySwipe, isMenuOpen, reduceMotion: Bool
    let colorScheme: ColorScheme
    let onSetOpen: (Bool) -> Void
}

private struct ChatSidebarHostedContent<Sidebar: View>: View {
    let sidebar: Sidebar
    let mobileTheme: MobileTheme
    let locale: Locale
    let openURL: OpenURLAction

    var body: some View {
        sidebar
            .environment(\.mobileTheme, mobileTheme)
            .environment(\.locale, locale)
            .environment(\.openURL, openURL)
            .tint(mobileTheme.action)
            .foregroundStyle(mobileTheme.foreground)
            .mobileTextStyle(.body)
    }
}

private struct ChatSidebarOverlayRepresentable<Sidebar: View>: UIViewControllerRepresentable {
    let config: ChatSidebarOverlayConfig
    let content: ChatSidebarHostedContent<Sidebar>

    func makeUIViewController(context _: Context) -> ChatSidebarOverlayController<Sidebar> {
        ChatSidebarOverlayController(content: content)
    }

    func updateUIViewController(_ controller: ChatSidebarOverlayController<Sidebar>, context _: Context) {
        controller.update(config: config, content: content)
    }

    static func dismantleUIViewController(_ controller: ChatSidebarOverlayController<Sidebar>, coordinator _: ()) {
        controller.tearDown()
    }
}

private final class ChatSidebarPassthroughView: UIView {
    var capturesTouches = false
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        capturesTouches ? super.hitTest(point, with: event) : nil
    }
}

private final class ChatSidebarOverlayController<Sidebar: View>: UIViewController, UIGestureRecognizerDelegate {
    private static var prioritizedPanName: String { "xopc.horizontalSwipe.prioritized" }
    private static var sidebarPanName: String { "xopc.horizontalSwipe.sidebar" }
    private let passthroughView = ChatSidebarPassthroughView()
    private let scrimView = UIView(), drawerContainer = UIView()
    private var drawerHost: UIHostingController<ChatSidebarHostedContent<Sidebar>>?
    private var latestContent: ChatSidebarHostedContent<Sidebar>
    private var pendingContent: ChatSidebarHostedContent<Sidebar>?
    private var onSetOpen: (Bool) -> Void = { _ in }
    private var isOpen = false, canOpenBySwipe = false, isMenuOpen = false, reduceMotion = false, hasAppliedInitialState = false
    private var progress: CGFloat = 0
    private var dragOrigin: CGFloat?
    private var animator: UIViewPropertyAnimator?
    private var animatorTarget: CGFloat?
    private var prewarmTask: Task<Void, Never>?, offscreenSyncTask: Task<Void, Never>?
    private var pendingReportWorkItem: DispatchWorkItem?, pendingReportTarget: Bool?
    private var lastLayoutSize: CGSize = .zero
    private lazy var openPan = makePanGesture(action: #selector(handleOpenPan))
    private lazy var closePan = makePanGesture(action: #selector(handleClosePan))
    private var openCanScrollLeft = false, openCanScrollRight = false

    init(content: ChatSidebarHostedContent<Sidebar>) { latestContent = content; super.init(nibName: nil, bundle: nil) }
    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func tearDown() {
        prewarmTask?.cancel(); prewarmTask = nil
        offscreenSyncTask?.cancel(); offscreenSyncTask = nil
        cancelPendingReport(); stopAnimator(); detachGestures()
    }

    override func loadView() { passthroughView.backgroundColor = .clear; view = passthroughView }

    override func viewDidLoad() {
        super.viewDidLoad()
        scrimView.backgroundColor = .black; scrimView.alpha = 0
        scrimView.autoresizingMask = [.flexibleWidth, .flexibleHeight]; scrimView.frame = view.bounds
        scrimView.isAccessibilityElement = false; scrimView.accessibilityElementsHidden = true
        scrimView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(handleScrimTap)))
        view.addSubview(scrimView)
        drawerContainer.backgroundColor = .clear; drawerContainer.clipsToBounds = false
        view.addSubview(drawerContainer)
    }

    override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); syncWindowGestures() }
    override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); if view.window == nil { detachGestures() } }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let size = view.bounds.size
        guard size.width > 0, size.height > 0 else { return }
        if size != lastLayoutSize { lastLayoutSize = size; layoutDrawerContainer(for: size) }
        syncWindowGestures()
    }

    func update(config: ChatSidebarOverlayConfig, content: ChatSidebarHostedContent<Sidebar>) {
        latestContent = content; onSetOpen = config.onSetOpen
        isMenuOpen = config.isMenuOpen; reduceMotion = config.reduceMotion
        overrideUserInterfaceStyle = config.colorScheme == .dark ? .dark : .light
        let wasCanOpenBySwipe = canOpenBySwipe; canOpenBySwipe = config.canOpenBySwipe
        syncHostedContent(content)
        if config.canOpenBySwipe, drawerHost == nil, prewarmTask == nil { schedulePrewarm() }
        else if !config.canOpenBySwipe { prewarmTask?.cancel(); prewarmTask = nil }
        if wasCanOpenBySwipe, !config.canOpenBySwipe, !isOpen, dragOrigin != nil { finishDrag(distance: 0, velocity: 0, opening: true) }
        applyOpenStateChange(config.isOpen); updateInteractivity(); syncWindowGestures()
    }

    @objc private func handleScrimTap() { guard isOpen else { return }; cancelPendingReport(); onSetOpen(false) }
    @objc private func handleOpenPan() { handlePan(openPan, opening: true) }
    @objc private func handleClosePan() { handlePan(closePan, opening: false) }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let window = view.window else { return false }
        if gestureRecognizer === openPan { return shouldReceiveOpenPan(touch: touch, in: window) }
        if gestureRecognizer === closePan {
            return isOpen && !isMenuOpen && view.bounds.contains(touch.location(in: view))
                && !isExcludedInteractiveControl(touch.view, stoppingAt: window)
        }
        return false
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === openPan {
            return HorizontalSwipeDecision.shouldBegin(
                offset: openPan.translation(in: nil), leftOnly: false, rightOnly: true,
                canScrollLeft: openCanScrollLeft, canScrollRight: openCanScrollRight
            )
        }
        guard gestureRecognizer === closePan else { return false }
        return HorizontalSwipeDecision.shouldBegin(
            offset: closePan.translation(in: nil), leftOnly: true, rightOnly: false,
            canScrollLeft: false, canScrollRight: false
        )
    }

    func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { false }
    func gestureRecognizer(_: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
        other.name == Self.prioritizedPanName
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === openPan, other.name == "xopc.swipeToReply.pan" { return false }
        guard let scroll = other.view as? UIScrollView else { return false }
        if other === scroll.panGestureRecognizer {
            let handlesHorizontal = scroll.alwaysBounceHorizontal || horizontalScrollRange(scroll) != nil
            if gestureRecognizer === openPan, handlesHorizontal {
                return !HorizontalSwipeDecision.horizontalScrollCanConsumeSwipe(
                    leftOnly: false, rightOnly: true,
                    canScrollLeft: openCanScrollLeft, canScrollRight: openCanScrollRight
                )
            }
            return true
        }
        return other is UIPanGestureRecognizer
    }
}

private extension ChatSidebarOverlayController {
    var drawerWidth: CGFloat {
        view.bounds.width > 0 ? min(350, view.bounds.width * 0.84) : 0
    }

    func makePanGesture(action: Selector) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer(target: self, action: action)
        pan.name = Self.sidebarPanName
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        pan.delegate = self
        return pan
    }

    func layoutDrawerContainer(for size: CGSize) {
        let width = min(350, size.width * 0.84)
        drawerContainer.bounds = CGRect(origin: .zero, size: CGSize(width: width, height: size.height))
        drawerContainer.center = CGPoint(x: width / 2, y: size.height / 2)
        drawerHost?.view.frame = drawerContainer.bounds
        if animator?.isRunning != true { applyVisualProgress(progress) }
    }

    func syncHostedContent(_ content: ChatSidebarHostedContent<Sidebar>) {
        if dragOrigin != nil || animator?.isRunning == true { pendingContent = content; return }
        guard let host = drawerHost else { return }
        if isOpen {
            offscreenSyncTask?.cancel(); offscreenSyncTask = nil
            host.rootView = content; host.overrideUserInterfaceStyle = overrideUserInterfaceStyle
        } else {
            // Coalesce offscreen updates while hidden so streaming chat updates do not thrash the drawer.
            pendingContent = content; scheduleOffscreenSync()
        }
    }

    func scheduleOffscreenSync() {
        offscreenSyncTask?.cancel()
        offscreenSyncTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.offscreenSyncTask = nil; self.flushPendingContentIfIdle()
        }
    }

    func applyOpenStateChange(_ newIsOpen: Bool) {
        if let pending = pendingReportTarget {
            if newIsOpen == pending { pendingReportTarget = nil } else { return }
        }
        if !hasAppliedInitialState {
            hasAppliedInitialState = true; isOpen = newIsOpen
            if newIsOpen { mountIfNeeded(); applyVisualProgress(1) } else { applyVisualProgress(0) }
        } else if isOpen != newIsOpen {
            isOpen = newIsOpen
            if dragOrigin == nil { animateTo(open: newIsOpen, velocity: 0) }
        }
    }

    func schedulePrewarm() {
        prewarmTask = Task { @MainActor [weak self] in
            // Let the initial screen render before laying out the offscreen drawer.
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            guard let self, !Task.isCancelled, self.canOpenBySwipe, self.drawerHost == nil else { return }
            self.mountIfNeeded()
            self.drawerContainer.layoutIfNeeded()
        }
    }

    func mountIfNeeded() {
        guard drawerHost == nil else { return }
        prewarmTask?.cancel(); prewarmTask = nil
        offscreenSyncTask?.cancel(); offscreenSyncTask = nil; pendingContent = nil
        let host = UIHostingController(rootView: latestContent)
        host.view.backgroundColor = .clear; host.overrideUserInterfaceStyle = overrideUserInterfaceStyle
        addChild(host)
        host.view.frame = drawerContainer.bounds; host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        drawerContainer.addSubview(host.view); host.didMove(toParent: self)
        drawerHost = host; updateInteractivity()
    }

    func flushPendingContentIfIdle() {
        guard dragOrigin == nil, animator?.isRunning != true, let pending = pendingContent else { return }
        pendingContent = nil; drawerHost?.rootView = pending; drawerHost?.overrideUserInterfaceStyle = overrideUserInterfaceStyle
    }

    func currentVisualProgress() -> CGFloat {
        let width = drawerWidth
        if animator?.isRunning == true, width > 0, let translationX = drawerContainer.layer.presentation()?.affineTransform().tx {
            return min(1, max(0, 1 + translationX / width))
        }
        return progress
    }

    func applyVisualProgress(_ value: CGFloat) {
        let clamped = min(1, max(0, value))
        progress = clamped; scrimView.alpha = 0.4 * clamped
        if drawerWidth > 0 { drawerContainer.transform = CGAffineTransform(translationX: (clamped - 1) * drawerWidth, y: 0) }
    }

    func updateInteractivity() {
        let active = isOpen || dragOrigin != nil
        passthroughView.capturesTouches = active; scrimView.isUserInteractionEnabled = active
        drawerContainer.isUserInteractionEnabled = isOpen; drawerHost?.view.accessibilityElementsHidden = !isOpen
    }

    func detachGestures() { openPan.view?.removeGestureRecognizer(openPan); closePan.view?.removeGestureRecognizer(closePan) }

    func syncWindowGestures() {
        let targetWindow = view.window
        attach(openPan, to: (canOpenBySwipe && !isOpen) ? targetWindow : nil)
        attach(closePan, to: (isOpen && !isMenuOpen) ? targetWindow : nil)
    }

    func attach(_ gesture: UIGestureRecognizer, to window: UIWindow?) {
        guard gesture.view !== window else { return }
        gesture.view?.removeGestureRecognizer(gesture); window?.addGestureRecognizer(gesture)
    }

    func cancelPendingReport() { pendingReportWorkItem?.cancel(); pendingReportWorkItem = nil; pendingReportTarget = nil }

    func handlePan(_ pan: UIPanGestureRecognizer, opening: Bool) {
        let distance = pan.translation(in: nil).x
        switch pan.state {
        case .began, .changed: updateDrag(distance: distance)
        case .ended: finishDrag(distance: distance, velocity: pan.velocity(in: nil).x, opening: opening)
        case .cancelled, .failed: finishDrag(distance: 0, velocity: 0, opening: opening)
        default: break
        }
    }

    func updateDrag(distance: CGFloat) {
        let width = drawerWidth
        guard width > 0 else { return }
        if dragOrigin == nil {
            let origin = currentVisualProgress()
            cancelPendingReport()
            offscreenSyncTask?.cancel(); offscreenSyncTask = nil
            stopAnimator()
            mountIfNeeded()
            dragOrigin = origin
            updateInteractivity()
        }
        let next = min(1, max(0, (dragOrigin ?? 0) + distance / width))
        if next != progress { applyVisualProgress(next) }
    }

    func finishDrag(distance: CGFloat, velocity: CGFloat, opening: Bool) {
        guard let origin = dragOrigin else { return }
        dragOrigin = nil
        let width = drawerWidth
        let hasMotion = width > 0 && (distance != 0 || velocity != 0)
        let final = width > 0 ? min(1, max(0, origin + distance / width)) : (opening ? 0 : 1)
        let travel = (opening ? final : 1 - final) * width
        let shouldSwitch = hasMotion && ChatSidebarSlide.shouldSwitch(
            travel: travel, speed: opening ? velocity : -velocity, width: width
        )
        let targetOpen = shouldSwitch ? opening : isOpen
        if shouldSwitch { isOpen = targetOpen }
        animateTo(open: targetOpen, velocity: hasMotion ? velocity / width : 0)
        updateInteractivity()
        syncWindowGestures()
        if shouldSwitch { scheduleOpenReport(targetOpen) }
    }

    func scheduleOpenReport(_ open: Bool) {
        cancelPendingReport()
        pendingReportTarget = open
        // Yield one frame so CoreAnimation commits the settle spring before SwiftUI diffs AppRootView.
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.pendingReportWorkItem = nil
            self.onSetOpen(open)
        }
        pendingReportWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16), execute: work)
    }

    func stopAnimator() {
        guard let existing = animator else { return }
        animator = nil; animatorTarget = nil
        existing.stopAnimation(true)
    }

    func animateTo(open: Bool, velocity: CGFloat) {
        let target: CGFloat = open ? 1 : 0
        if animator?.isRunning == true, animatorTarget == target { return }
        let start = currentVisualProgress()
        stopAnimator()
        if open { mountIfNeeded() }
        let slide = ChatSidebarSlide(from: start, target: target, velocity: velocity,
                                     reduceMotion: reduceMotion, start: CACurrentMediaTime())
        if slide.duration <= 0 {
            applyVisualProgress(target)
            flushPendingContentIfIdle()
            return
        }
        applyVisualProgress(start)
        let remaining = target - start
        let springSpeed = (remaining != 0 && velocity * remaining > 0) ? min(14, abs(velocity / remaining)) : 0
        let timing = UISpringTimingParameters(dampingRatio: 1.0, initialVelocity: CGVector(dx: springSpeed, dy: 0))
        let nextAnimator = UIViewPropertyAnimator(duration: slide.duration, timingParameters: timing)
        animator = nextAnimator; animatorTarget = target
        nextAnimator.addAnimations { [weak self] in self?.applyVisualProgress(target) }
        nextAnimator.addCompletion { [weak self] position in
            guard let self, self.animator === nextAnimator else { return }
            self.animator = nil; self.animatorTarget = nil
            if position == .end { self.progress = target; self.flushPendingContentIfIdle() }
        }
        nextAnimator.startAnimation()
    }

    func shouldReceiveOpenPan(touch: UITouch, in window: UIWindow) -> Bool {
        guard canOpenBySwipe, !isOpen, view.bounds.contains(touch.location(in: view)) else { return false }
        let touchX = touch.location(in: window).x
        guard touchX >= 24, touchX <= window.bounds.width - 24,
              !isExcludedInteractiveControl(touch.view, stoppingAt: window),
              !isCoveredByPresentedModal(in: window)
        else { return false }
        openCanScrollLeft = false; openCanScrollRight = false
        var target = touch.view
        while let current = target, current !== window {
            if let scroll = current as? UIScrollView, scroll.isScrollEnabled, let range = horizontalScrollRange(scroll) {
                openCanScrollLeft = openCanScrollLeft || scroll.contentOffset.x > range.lowerBound + 1
                openCanScrollRight = openCanScrollRight || scroll.contentOffset.x < range.upperBound - 1
            }
            target = current.superview
        }
        return true
    }

    func isCoveredByPresentedModal(in window: UIWindow) -> Bool {
        var presented = window.rootViewController?.presentedViewController
        while let controller = presented {
            if !controller.isBeingDismissed, let presentedView = controller.viewIfLoaded,
               !view.isDescendant(of: presentedView) { return true }
            presented = controller.presentedViewController
        }
        return false
    }

    func isExcludedInteractiveControl(_ startView: UIView?, stoppingAt window: UIWindow) -> Bool {
        var target = startView
        while let current = target, current !== window {
            if current is UISlider || current is UISwitch || current is UITextView { return true }
            target = current.superview
        }
        return false
    }

    func horizontalScrollRange(_ scroll: UIScrollView) -> ClosedRange<CGFloat>? {
        let inset = scroll.adjustedContentInset
        let start = -inset.left
        let end = scroll.contentSize.width - scroll.bounds.width + inset.right
        return end > start + 1 ? start ... end : nil
    }
}

enum SidebarConversationAction: String {
    case markRead = "mark-read", pin, unpin, rename, share, archive, unarchive, delete
}

func sidebarGlyph(_ icon: String, size: CGFloat) -> some View {
    Image(icon).renderingMode(.template).resizable().frame(width: size, height: size).accessibilityHidden(true)
}
