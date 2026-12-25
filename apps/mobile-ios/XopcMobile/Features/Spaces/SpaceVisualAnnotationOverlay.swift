import SwiftUI
import UIKit

struct SpaceVisualAnnotationOverlay: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let snapshot: UIImage
    let onCancel: () -> Void
    let onComplete: (UIImage, MobileAppImagePayload) -> Void

    @State private var strokes: [[CGPoint]] = []
    @State private var currentStroke: [CGPoint] = []
    @State private var canvasSize: CGSize = .zero

    var body: some View {
        ZStack {
            mobileTheme.canvas.ignoresSafeArea()

            VStack(spacing: 0) {
                HStack {
                    Button("取消", action: onCancel)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                    Spacer()
                    Text("圈出想调整的区域")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                    Button("完成") {
                        let rendered = renderCompositeImage()
                        let data = resizeAndCompressJPEG(rendered, maxDimension: 1024, quality: 0.72)
                        let payload = MobileAppImagePayload(
                            mimeType: "image/jpeg",
                            base64: data.base64EncodedString(),
                            fileName: "annotated-screen.jpg"
                        )
                        onComplete(rendered, payload)
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                    .disabled(strokes.isEmpty)
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.vertical, 8)
                .background(mobileTheme.panel)

                GeometryReader { proxy in
                    ZStack {
                        Image(uiImage: snapshot)
                            .resizable()
                            .scaledToFit()
                            .frame(width: proxy.size.width, height: proxy.size.height)

                        Canvas { context, _ in
                            let allStrokes = strokes + (currentStroke.isEmpty ? [] : [currentStroke])
                            for points in allStrokes where points.count > 1 {
                                var path = Path()
                                path.addLines(points)
                                context.stroke(
                                    path,
                                    with: .color(mobileTheme.action.opacity(0.88)),
                                    style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round)
                                )
                            }
                        }
                        .gesture(
                            DragGesture(minimumDistance: 0)
                                .onChanged { value in
                                    currentStroke.append(value.location)
                                }
                                .onEnded { _ in
                                    if currentStroke.count > 1 {
                                        strokes.append(currentStroke)
                                    }
                                    currentStroke = []
                                }
                        )
                    }
                    .onAppear { canvasSize = proxy.size }
                    .onChange(of: proxy.size) { _, next in canvasSize = next }
                }
                .padding(12)

                HStack(spacing: 16) {
                    Button {
                        if !strokes.isEmpty {
                            strokes.removeLast()
                        }
                    } label: {
                        Label("撤销一笔", systemImage: "arrow.uturn.backward")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(strokes.isEmpty ? mobileTheme.tertiary : mobileTheme.foreground)
                            .padding(.horizontal, 14)
                            .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                            .background(mobileTheme.input, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(strokes.isEmpty)

                    Spacer()

                    Text(strokes.isEmpty ? "用手指直接画圈或划线标记" : "已标记 \(strokes.count) 处，点右上角完成")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.vertical, 12)
                .background(mobileTheme.panel)
            }
        }
    }

    private func renderCompositeImage() -> UIImage {
        let imageSize = snapshot.size
        let fittedRect = aspectFitRect(for: imageSize, inside: canvasSize)
        let scaleX = imageSize.width / max(fittedRect.width, 1)
        let scaleY = imageSize.height / max(fittedRect.height, 1)

        let renderer = UIGraphicsImageRenderer(size: imageSize)
        return renderer.image { ctx in
            snapshot.draw(in: CGRect(origin: .zero, size: imageSize))
            let cgImage = ctx.cgContext
            cgImage.setStrokeColor(UIColor(mobileTheme.action).withAlphaComponent(0.9).cgColor)
            cgImage.setLineWidth(max(5 * scaleX, 6))
            cgImage.setLineCap(.round)
            cgImage.setLineJoin(.round)

            for stroke in strokes where stroke.count > 1 {
                let mapped = stroke.map { point in
                    CGPoint(
                        x: (point.x - fittedRect.minX) * scaleX,
                        y: (point.y - fittedRect.minY) * scaleY
                    )
                }
                cgImage.beginPath()
                cgImage.move(to: mapped[0])
                for point in mapped.dropFirst() {
                    cgImage.addLine(to: point)
                }
                cgImage.strokePath()
            }
        }
    }

    private func aspectFitRect(for content: CGSize, inside container: CGSize) -> CGRect {
        guard content.width > 0, content.height > 0, container.width > 0, container.height > 0 else {
            return CGRect(origin: .zero, size: container)
        }
        let ratio = min(container.width / content.width, container.height / content.height)
        let width = content.width * ratio
        let height = content.height * ratio
        return CGRect(
            x: (container.width - width) / 2,
            y: (container.height - height) / 2,
            width: width,
            height: height
        )
    }
}
