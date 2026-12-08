import CoreGraphics
import Foundation

/// Exact inverse coordinate mapper between SwiftUI container coordinates (with pinch-to-zoom,
/// pan offset, and `aspectFit` / `object-fit: contain` letterboxing) and normalized `[0, 1]`
/// remote browser viewport coordinates.
struct BrowserCoordinateMapper: Sendable {
    static let minZoomScale: CGFloat = 1.0
    static let maxZoomScale: CGFloat = 4.0

    /// Returns the letterboxed content rectangle centered inside `containerSize` preserving `contentSize` aspect ratio.
    static func fittedRect(containerSize: CGSize, contentSize: CGSize) -> CGRect {
        guard containerSize.width > 0, containerSize.height > 0,
              contentSize.width > 0, contentSize.height > 0
        else {
            return .zero
        }
        let scale = min(containerSize.width / contentSize.width, containerSize.height / contentSize.height)
        let width = contentSize.width * scale
        let height = contentSize.height * scale
        let originX = (containerSize.width - width) / 2.0
        let originY = (containerSize.height - height) / 2.0
        return CGRect(x: originX, y: originY, width: width, height: height)
    }

    /// Maps a touch point in `containerSize` space (after `.scaleEffect(zoomScale, anchor: .center).offset(panOffset)`)
    /// back into normalized `[0, 1] x [0, 1]` remote viewport coordinates.
    ///
    /// When `clamped` is `false`, points falling outside the fitted video area (in letterbox bars) return `nil`.
    /// When `clamped` is `true`, points are clamped into `[0, 1] x [0, 1]`, ideal for continuous slider drag gestures.
    static func normalizedPoint(
        viewPoint: CGPoint,
        containerSize: CGSize,
        contentSize: CGSize,
        zoomScale: CGFloat = 1.0,
        panOffset: CGSize = .zero,
        clamped: Bool = false
    ) -> CGPoint? {
        let fitted = fittedRect(containerSize: containerSize, contentSize: contentSize)
        guard fitted.width > 0, fitted.height > 0 else { return nil }
        let safeZoom = max(minZoomScale, zoomScale)
        let centerX = containerSize.width / 2.0
        let centerY = containerSize.height / 2.0

        // Invert SwiftUI `.scaleEffect(safeZoom, anchor: .center).offset(panOffset)`.
        let unzoomedX = centerX + (viewPoint.x - centerX - panOffset.width) / safeZoom
        let unzoomedY = centerY + (viewPoint.y - centerY - panOffset.height) / safeZoom

        let rawX = (unzoomedX - fitted.minX) / fitted.width
        let rawY = (unzoomedY - fitted.minY) / fitted.height

        if !clamped, rawX < 0 || rawX > 1 || rawY < 0 || rawY > 1 {
            return nil
        }
        return CGPoint(
            x: min(1.0, max(0.0, rawX)),
            y: min(1.0, max(0.0, rawY))
        )
    }

    /// Forward transform from normalized `[0, 1]` remote viewport coordinates to container screen coordinates.
    static func viewPoint(
        normalizedPoint: CGPoint,
        containerSize: CGSize,
        contentSize: CGSize,
        zoomScale: CGFloat = 1.0,
        panOffset: CGSize = .zero
    ) -> CGPoint {
        let fitted = fittedRect(containerSize: containerSize, contentSize: contentSize)
        guard fitted.width > 0, fitted.height > 0 else { return .zero }
        let safeZoom = max(minZoomScale, zoomScale)
        let unzoomedX = fitted.minX + normalizedPoint.x * fitted.width
        let unzoomedY = fitted.minY + normalizedPoint.y * fitted.height
        let centerX = containerSize.width / 2.0
        let centerY = containerSize.height / 2.0
        return CGPoint(
            x: centerX + (unzoomedX - centerX) * safeZoom + panOffset.width,
            y: centerY + (unzoomedY - centerY) * safeZoom + panOffset.height
        )
    }

    /// Clamps pan offset so the zoomed content can never be dragged completely out of the container.
    static func clampedPanOffset(
        _ proposed: CGSize,
        containerSize: CGSize,
        contentSize: CGSize,
        zoomScale: CGFloat
    ) -> CGSize {
        let safeZoom = min(maxZoomScale, max(minZoomScale, zoomScale))
        guard safeZoom > 1.001 else { return .zero }
        let fitted = fittedRect(containerSize: containerSize, contentSize: contentSize)
        guard fitted.width > 0, fitted.height > 0 else { return .zero }
        let maxX = max(0, (fitted.width * safeZoom - containerSize.width) / 2.0)
        let maxY = max(0, (fitted.height * safeZoom - containerSize.height) / 2.0)
        return CGSize(
            width: min(maxX, max(-maxX, proposed.width)),
            height: min(maxY, max(-maxY, proposed.height))
        )
    }
}
