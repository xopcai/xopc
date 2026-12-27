import Contacts
import ContactsUI
import EventKit
import Foundation
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers

struct DeviceDataRequest: Decodable, Sendable {
    struct Arguments: Decodable, Sendable {
        let field: String?
        let startAt: Int64?
        let endAt: Int64?
        let query: String?
        let title: String?
        let id: String?
        let album: String?
        let workspaceId: String?
        let relativePath: String?
        let uploadUrl: String?
        let maxBytes: Int?
        let artifactUri: String?
        let downloadUrl: String?
        let expectedSha256: String?
        let expectedSize: Int?
    }

    struct UploadGrant: Decodable, Sendable { let path: String; let token: String; let maxBytes: Int; let expiresAt: Int64 }
    let invocationId: String
    let toolName: String
    let descriptorRevision: String
    let confirmationRequired: Bool
    let gatewayCapabilityAuthorized: Bool?
    let deadlineAt: Int64
    let arguments: Arguments
    let uploadGrant: UploadGrant?
}

struct DeviceDataSelection: Sendable {
    let name: String
    let mimeType: String
    let data: Data
}

struct DeviceDataFailure: Error { let code: String }

@MainActor
final class DeviceDataTools: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, @preconcurrency CNContactPickerDelegate {
    static let shared = DeviceDataTools()
    private var selection: CheckedContinuation<DeviceDataSelection, Error>?
    private var contactSelection: CheckedContinuation<Data, Error>?
    private var confirmation: CheckedContinuation<Bool, Never>?
    private var presented: UIViewController?
    private var field = "phone"
    private var busy = false
    private var activeInvocation: String?
    private var background: NSObjectProtocol?

    var foregroundPresenter: UIViewController? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first(where: { $0.activationState == .foregroundActive }),
              var presenter = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController else { return nil }
        while let next = presenter.presentedViewController {
            presenter = next
        }
        return presenter
    }

    func prepareCapabilityPermission(_ name: String) async throws {
        guard !busy else { throw DeviceDataFailure(code: "TOOL_BUSY") }
        busy = true
        defer { busy = false }
        switch name {
        case "mobile.calendar.query_events", "mobile.calendar.query_free_busy":
            guard try await EKEventStore().requestFullAccessToEvents() else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        case "mobile.calendar.create_event":
            try await allowCalendarWriteAccess(EKEventStore())
        case "mobile.contacts.find_by_name":
            guard try await CNContactStore().requestAccess(for: .contacts) else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        case "mobile.media.list_recent", "mobile.media.read_image", "mobile.media.add_to_album":
            try await allowPhotoAccess()
        case "mobile.device.get_location":
            try await DeviceLocation.shared.preparePermission()
        default:
            break
        }
        try Task.checkCancellation()
    }

    private static let backgroundReadableTools: Set<String> = [
        "mobile.calendar.query_events",
        "mobile.calendar.query_free_busy",
        "mobile.contacts.find_by_name",
        "mobile.media.list_recent",
        "mobile.media.read_image"
    ]

    func acquire(_ request: DeviceDataRequest, capabilityScope: String?) async throws -> Data {
        guard !busy else { throw DeviceDataFailure(code: "TOOL_BUSY") }
        let allowBackground = Self.backgroundReadableTools.contains(request.toolName)
        if !allowBackground {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
        } else if foregroundPresenter == nil, !UIApplication.shared.isProtectedDataAvailable {
            throw DeviceDataFailure(code: "DEVICE_LOCKED")
        }
        busy = true; activeInvocation = request.invocationId
        if !allowBackground {
            background = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { self.cancel() }
            }
        }
        defer {
            if let background {
                NotificationCenter.default.removeObserver(background)
            }; background = nil; busy = false; activeInvocation = nil
        }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            try await authorizeWriteCapability(request, scope: capabilityScope)
            return try await acquireContent(request, allowBackground: allowBackground)
        } onCancel: { Task {
            @MainActor in if self.activeInvocation == request.invocationId {
                self.cancel()
            }
        } }
    }

    private func authorizeWriteCapability(_ request: DeviceDataRequest, scope: String?) async throws {
        guard request.gatewayCapabilityAuthorized != true,
              let capability = Self.writeCapabilityTitle(request.toolName)
        else { return }
        guard let scope else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        let key = "device-capability.\(scope).\(request.toolName)"
        guard !UserDefaults.standard.bool(forKey: key) else { return }
        guard await confirm("允许后，当前 Gateway 可以继续使用「" + capability + "」。", title: "允许 Gateway 使用「" + capability + "」？") else {
            throw DeviceDataFailure(code: "USER_DENIED")
        }
        try Task.checkCancellation()
        UserDefaults.standard.set(true, forKey: key)
    }

    private static func writeCapabilityTitle(_ toolName: String) -> String? {
        switch toolName {
        case "mobile.calendar.create_event": "创建日程"
        case "mobile.media.add_to_album": "整理相册"
        default: nil
        }
    }

    private func acquireContent(_ request: DeviceDataRequest, allowBackground: Bool) async throws -> Data {
        switch request.toolName {
        case "mobile.contacts.find_by_name":
            return try await findContacts(request.arguments.query, allowBackground: allowBackground)
        case "mobile.calendar.create_event":
            return try await createEvent(request.arguments)
        case "mobile.media.list_recent":
            return try await listPhotos(allowBackground: allowBackground)
        case "mobile.media.read_image":
            try await allowPhotoAccess(allowBackground: allowBackground)
            let asset = try photo(request.arguments.id)
            let image = try await loadPhoto(asset)
            return try JSONEncoder().encode(SelectionWire(name: "photo.jpg", mimeType: "image/jpeg", data: image))
        case "mobile.media.add_to_album":
            return try await addPhotoToAlbum(request.arguments)
        case "mobile.artifact.export":
            return try await exportArtifact(request.arguments)
        case "mobile.artifact.import":
            return try await importArtifact(request.arguments)
        case "mobile.contacts.pick":
            return try await pickContact(field: request.arguments.field ?? "phone")
        default:
            if request.toolName.hasPrefix("mobile.calendar.") {
                return try await calendarContent(request, allowBackground: allowBackground)
            }
            return try await acquireSelectedFile(request.toolName)
        }
    }

    private func acquireSelectedFile(_ toolName: String) async throws -> Data {
        let selected = try await selectFile(toolName)
        return try JSONEncoder().encode(SelectionWire(name: selected.name, mimeType: selected.mimeType, data: selected.data))
    }

    private func pickContact(field selectedField: String) async throws -> Data {
        field = selectedField
        return try await withCheckedThrowingContinuation { continuation in
            contactSelection = continuation
            let picker = CNContactPickerViewController(); picker.delegate = self
            picker.displayedPropertyKeys = [field == "phone" ? CNContactPhoneNumbersKey : CNContactEmailAddressesKey]
            picker.predicateForEnablingContact = NSPredicate(format: "\(field == "phone" ? "phoneNumbers" : "emailAddresses").@count > 0")
            picker.predicateForSelectionOfContact = NSPredicate(value: false)
            picker.predicateForSelectionOfProperty = NSPredicate(format: "key == %@", field == "phone" ? CNContactPhoneNumbersKey : CNContactEmailAddressesKey)
            present(picker)
        }
    }

    struct SelectionWire: Codable, Sendable { let name: String; let mimeType: String; let data: Data }
    private func present(_ controller: UIViewController) {
        guard let presenter = foregroundPresenter else { cancel(); return }
        presented = controller; presenter.present(controller, animated: true)
    }

    func confirm(_ message: String, title: String) async -> Bool {
        await withCheckedContinuation { continuation in
            confirmation = continuation
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "拒绝", style: .cancel) { _ in self.confirmation?.resume(returning: false); self.confirmation = nil; self.presented = nil })
            alert.addAction(UIAlertAction(title: "允许", style: .default) { _ in self.confirmation?.resume(returning: true); self.confirmation = nil; self.presented = nil })
            present(alert)
        }
    }

    private func cancel() {
        confirmation?.resume(returning: false); confirmation = nil
        selection?.resume(throwing: CancellationError()); selection = nil
        contactSelection?.resume(throwing: CancellationError()); contactSelection = nil
        presented?.dismiss(animated: false); presented = nil
    }

    private func finish(_ result: Result<DeviceDataSelection, Error>) {
        selection?.resume(with: result); selection = nil
        presented?.dismiss(animated: true); presented = nil
    }

    private func selectFile(_ name: String) async throws -> DeviceDataSelection {
        try await withCheckedThrowingContinuation { continuation in
            selection = continuation
            if name == "mobile.media.pick" {
                var configuration = PHPickerConfiguration(); configuration.filter = .images; configuration.selectionLimit = 1
                let picker = PHPickerViewController(configuration: configuration); picker.delegate = self; present(picker)
            } else if name == "mobile.camera.capture" {
                guard UIImagePickerController.isSourceTypeAvailable(.camera) else { finish(.failure(DeviceDataFailure(code: "PERMISSION_DENIED"))); return }
                let picker = UIImagePickerController(); picker.sourceType = .camera; picker.delegate = self; present(picker)
            } else {
                let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true); picker.delegate = self; picker.allowsMultipleSelection = false; present(picker)
            }
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard controller === presented else { return }; finish(.failure(DeviceDataFailure(code: "USER_DENIED")))
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard controller === presented, selection != nil, let url = urls.first else { return }
        let access = url.startAccessingSecurityScopedResource(); defer {
            if access {
                url.stopAccessingSecurityScopedResource()
            }
        }
        do {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size <= 10 * 1024 * 1024 else { throw DeviceDataFailure(code: "RESULT_TOO_LARGE") }
            let data = try Data(contentsOf: url)
            guard data.count <= 10 * 1024 * 1024 else { throw DeviceDataFailure(code: "RESULT_TOO_LARGE") }
            finish(.success(DeviceDataSelection(name: String(url.lastPathComponent.prefix(255)), mimeType: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream", data: data)))
        } catch { finish(.failure(error)) }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard picker === presented else { return }
        guard let item = results.first, selection != nil else { finish(.failure(DeviceDataFailure(code: "USER_DENIED"))); return }
        // The provider supplies only the user-selected image; re-encoding excludes photo metadata.
        item.itemProvider.loadObject(ofClass: UIImage.self) { image, _ in
            let data = (image as? UIImage)?.jpegData(compressionQuality: 0.85)
            Task { @MainActor in
                guard self.presented === picker, self.selection != nil else { return }
                guard let data, data.count <= 10 * 1024 * 1024 else { self.finish(.failure(DeviceDataFailure(code: "RESULT_TOO_LARGE"))); return }
                self.finish(.success(DeviceDataSelection(name: "selected-photo.jpg", mimeType: "image/jpeg", data: data)))
            }
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        guard picker === presented else { return }; finish(.failure(DeviceDataFailure(code: "USER_DENIED")))
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard picker === presented, selection != nil else { return }
        guard let image = info[.originalImage] as? UIImage,
              let data = image.jpegData(compressionQuality: 0.85), data.count <= 10 * 1024 * 1024
        else { finish(.failure(DeviceDataFailure(code: "RESULT_TOO_LARGE"))); return }
        finish(.success(DeviceDataSelection(name: "camera-photo.jpg", mimeType: "image/jpeg", data: data)))
    }

    func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
        guard picker === presented else { return }; contactSelection?.resume(throwing: DeviceDataFailure(code: "USER_DENIED")); contactSelection = nil; presented = nil
    }

    func contactPicker(_ picker: CNContactPickerViewController, didSelect contactProperty: CNContactProperty) {
        guard picker === presented, let continuation = contactSelection else { return }
        let contact = contactProperty.contact
        let name = String((CNContactFormatter.string(from: contact, style: .fullName) ?? "Selected contact").prefix(500))
        let phone = (contactProperty.value as? CNPhoneNumber)?.stringValue
        let email = contactProperty.value as? String
        let value: [String: Any] = ["id": UUID().uuidString, "name": name.isEmpty ? "Selected contact" : name,
                                    "phones": field == "phone" ? phone.map { [String($0.prefix(100))] } ?? [] : [],
                                    "emails": field == "email" ? email.map { [String($0.prefix(320))] } ?? [] : []]
        do { try continuation.resume(returning: JSONSerialization.data(withJSONObject: ["type": "json", "value": value])) }
        catch { continuation.resume(throwing: error) }
        contactSelection = nil; presented = nil
    }
}
