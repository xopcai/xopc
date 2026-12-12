import SwiftUI
import UIKit
import VisionKit

/// Bridges VisionKit's native document scanner so users can scan pages directly into the active note block.
struct NoteDocumentScannerView: UIViewControllerRepresentable {
    let onScanData: ([Data]) -> Void
    let onCancel: () -> Void

    static var isSupported: Bool {
        VNDocumentCameraViewController.isSupported
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onScanData: onScanData, onCancel: onCancel)
    }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let controller = VNDocumentCameraViewController()
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_: VNDocumentCameraViewController, context _: Context) {}

    @MainActor
    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let onScanData: ([Data]) -> Void
        let onCancel: () -> Void

        init(onScanData: @escaping ([Data]) -> Void, onCancel: @escaping () -> Void) {
            self.onScanData = onScanData
            self.onCancel = onCancel
        }

        nonisolated func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
            MainActor.assumeIsolated {
                controller.dismiss(animated: true)
                onCancel()
            }
        }

        nonisolated func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError _: Error) {
            MainActor.assumeIsolated {
                controller.dismiss(animated: true)
                onCancel()
            }
        }

        nonisolated func documentCameraViewController(
            _ controller: VNDocumentCameraViewController,
            didFinishWith scan: VNDocumentCameraScan
        ) {
            var pages: [Data] = []
            for idx in 0 ..< scan.pageCount {
                let image = scan.imageOfPage(at: idx)
                if let jpeg = image.jpegData(compressionQuality: 0.85) {
                    pages.append(jpeg)
                }
            }
            let capturedPages = pages
            MainActor.assumeIsolated {
                controller.dismiss(animated: true)
                onScanData(capturedPages)
            }
        }
    }
}
