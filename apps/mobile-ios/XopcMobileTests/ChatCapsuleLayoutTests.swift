import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

@MainActor
struct ChatCapsuleLayoutTests {
    @Test func fitsNarrowWidthsWithLongTextAndAccessibilityFonts() {
        for width in [160.0, 240.0, 320.0] {
            for size in [DynamicTypeSize.large, .accessibility3, .accessibility5] {
                let controller = UIHostingController(rootView:
                    ChatResultCapsuleLabel(
                        title: String(repeating: "LongUnbrokenFilename", count: 12) + ".pdf",
                        systemImage: "doc",
                        status: String(repeating: "正在核对结果", count: 8)
                    ).environment(\.dynamicTypeSize, size))
                let fitted = controller.sizeThatFits(in: CGSize(width: width, height: 10000))
                #expect(fitted.width <= width + 1)
                #expect(fitted.height >= 44)
            }
        }
    }
}
