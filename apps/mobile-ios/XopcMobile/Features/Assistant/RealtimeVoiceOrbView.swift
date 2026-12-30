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
                    if activePulse, !muted, showRipple, diameter >= 120 {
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

                if muted, showMuteGlyph {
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
        for step in 0 ... steps {
            let theta = (Double(step) / Double(steps)) * (.pi * 2)
            let primaryWave = sin(theta * 3 + phase) * Double(amplitude)
            let secondaryWave = cos(theta * 2 - phase * 0.72) * Double(amplitude) * 0.6
            let pointRadius = baseRadius + CGFloat(primaryWave + secondaryWave)
            let point = CGPoint(
                x: center.x + CGFloat(cos(theta)) * pointRadius,
                y: center.y + CGFloat(sin(theta)) * pointRadius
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
