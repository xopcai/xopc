import AVFoundation
import UIKit
import Vision
import VisionKit

struct MobileScanResult: Sendable {
    let mode: String
    let text: String
    let pageCount: Int
}

enum MobileAppToolError: Error, Sendable {
    case failure(code: String, message: String)

    var code: String {
        switch self {
        case let .failure(code, _): code
        }
    }

    var message: String {
        switch self {
        case let .failure(_, message): message
        }
    }
}

@MainActor
final class MobileAppDocumentScanner: NSObject {
    static let shared = MobileAppDocumentScanner()

    private var activeContinuation: CheckedContinuation<MobileScanResult, Error>?
    private weak var activePresenter: UIViewController?

    func scan(mode: String) async throws -> MobileScanResult {
        guard activeContinuation == nil else {
            throw MobileAppToolError.failure(code: "RESOURCE_BUSY", message: "Another scan is already active")
        }
        guard let presenter = Self.topViewController() else {
            throw MobileAppToolError.failure(code: "ENDPOINT_NOT_FOREGROUND", message: "No active foreground screen")
        }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                activeContinuation = continuation
                if mode == "document" {
                    presentDocumentCamera(from: presenter)
                } else {
                    presentQRScanner(from: presenter)
                }
            }
        } onCancel: {
            Task { @MainActor in
                self.cancelActiveScan()
            }
        }
    }

    func cancelActiveScan() {
        let presenter = activePresenter
        activePresenter = nil
        presenter?.dismiss(animated: true)
        finish(with: .failure(CancellationError()))
    }

    private func presentDocumentCamera(from presenter: UIViewController) {
        guard VNDocumentCameraViewController.isSupported else {
            finish(with: .failure(MobileAppToolError.failure(
                code: "CAPABILITY_UNSUPPORTED",
                message: "Document scanner is unavailable on this device"
            )))
            return
        }
        let camera = VNDocumentCameraViewController()
        camera.delegate = self
        activePresenter = camera
        presenter.present(camera, animated: true)
    }

    private func presentQRScanner(from presenter: UIViewController) {
        let controller = MobileQRScannerController { [weak self] result in
            guard let self else { return }
            self.activePresenter = nil
            switch result {
            case let .success(code):
                self.finish(with: .success(MobileScanResult(mode: "qr", text: String(code.prefix(50_000)), pageCount: 1)))
            case let .failure(error):
                self.finish(with: .failure(error))
            }
        }
        let nav = UINavigationController(rootViewController: controller)
        nav.modalPresentationStyle = .fullScreen
        activePresenter = nav
        presenter.present(nav, animated: true)
    }

    private func finish(with result: Result<MobileScanResult, Error>) {
        guard let continuation = activeContinuation else { return }
        activeContinuation = nil
        switch result {
        case let .success(value): continuation.resume(returning: value)
        case let .failure(error): continuation.resume(throwing: error)
        }
    }

    static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let root = scenes.first(where: { $0.activationState == .foregroundActive })?.windows.first(where: \.isKeyWindow)?.rootViewController
            ?? scenes.first?.windows.first(where: \.isKeyWindow)?.rootViewController
        var current = root
        while let presented = current?.presentedViewController {
            current = presented
        }
        return current
    }

    private nonisolated static func recognizeText(in cgImages: [CGImage]) -> String {
        var pageTexts: [String] = []
        for image in cgImages {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            request.recognitionLanguages = ["zh-Hans", "en-US"]
            let handler = VNImageRequestHandler(cgImage: image, options: [:])
            do {
                try handler.perform([request])
                let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
                let joined = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                if !joined.isEmpty {
                    pageTexts.append(joined)
                }
            } catch {
                continue
            }
        }
        return String(pageTexts.joined(separator: "\n\n---\n\n").prefix(50_000))
    }
}

extension MobileAppDocumentScanner: VNDocumentCameraViewControllerDelegate {
    nonisolated func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        Task { @MainActor in
            self.activePresenter = nil
            controller.dismiss(animated: true)
            self.finish(with: .failure(CancellationError()))
        }
    }

    nonisolated func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        Task { @MainActor in
            self.activePresenter = nil
            controller.dismiss(animated: true)
            self.finish(with: .failure(MobileAppToolError.failure(code: "PERMISSION_DENIED", message: error.localizedDescription)))
        }
    }

    nonisolated func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        let pageCount = scan.pageCount
        let cgImages: [CGImage] = (0..<pageCount).compactMap { scan.imageOfPage(at: $0).cgImage }
        Task { @MainActor in
            self.activePresenter = nil
            controller.dismiss(animated: true)
            Task.detached(priority: .userInitiated) {
                let text = Self.recognizeText(in: cgImages)
                await MainActor.run {
                    self.finish(with: .success(MobileScanResult(mode: "document", text: text, pageCount: pageCount)))
                }
            }
        }
    }
}

@MainActor
private final class MobileQRScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let onComplete: (Result<String, Error>) -> Void
    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var completed = false

    init(onComplete: @escaping (Result<String, Error>) -> Void) {
        self.onComplete = onComplete
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        title = "扫码"
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .cancel,
            target: self,
            action: #selector(handleCancel)
        )
        setupCamera()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if session.isRunning {
            session.stopRunning()
        }
    }

    private func setupCamera() {
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input)
        else {
            completeOnce(.failure(MobileAppToolError.failure(
                code: "PERMISSION_DENIED",
                message: "Camera unavailable for QR scanning"
            )))
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            completeOnce(.failure(MobileAppToolError.failure(
                code: "CAPABILITY_UNSUPPORTED",
                message: "Barcode output unavailable"
            )))
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr, .ean13, .ean8, .code128, .pdf417, .aztec, .dataMatrix]
        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        previewLayer = preview
        session.startRunning()
    }

    @objc private func handleCancel() {
        completeOnce(.failure(CancellationError()))
    }

    nonisolated func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let value = object.stringValue,
              !value.isEmpty
        else { return }
        Task { @MainActor in
            self.completeOnce(.success(value))
        }
    }

    private func completeOnce(_ result: Result<String, Error>) {
        guard !completed else { return }
        completed = true
        if session.isRunning {
            session.stopRunning()
        }
        dismiss(animated: true) {
            self.onComplete(result)
        }
    }
}
