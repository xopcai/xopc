import Contacts
import ContactsUI
import EventKit
import Foundation
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers

extension DeviceDataTools {
    func allowPhotoAccess(allowBackground: Bool = false) async throws {
        var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status == .notDetermined {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
            status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        }
        guard status == .authorized || status == .limited else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        try Task.checkCancellation()
        if !allowBackground {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
        }
    }

    func listPhotos(allowBackground: Bool) async throws -> Data {
        try await allowPhotoAccess(allowBackground: allowBackground)
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.fetchLimit = 20
        let assets = PHAsset.fetchAssets(with: .image, options: options)
        let result: [[String: Any]] = (0 ..< assets.count).map { index in
            let asset = assets.object(at: index)
            return ["id": asset.localIdentifier, "capturedAt": Int64(max(0, (asset.creationDate?.timeIntervalSince1970 ?? 0) * 1000))]
        }
        return try JSONSerialization.data(withJSONObject: ["type": "json", "value": result])
    }

    func photo(_ id: String?) throws -> PHAsset {
        guard let id, !id.isEmpty, id.utf16.count <= 512 else { throw DeviceDataFailure(code: "INVALID_ARGUMENTS") }
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject, asset.mediaType == .image else {
            throw DeviceDataFailure(code: "PERMISSION_DENIED")
        }
        return asset
    }

    private final class PhotoLoadState: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<Data, Error>?
        private var pendingResult: Result<Data, Error>?
        private var completed = false
        private var cancelled = false
        private var requestID: PHImageRequestID = PHInvalidImageRequestID

        func attach(continuation: CheckedContinuation<Data, Error>) {
            lock.lock()
            if let result = pendingResult {
                pendingResult = nil
                completed = true
                lock.unlock()
                continuation.resume(with: result)
                return
            }
            if cancelled {
                completed = true
                lock.unlock()
                continuation.resume(throwing: CancellationError())
                return
            }
            self.continuation = continuation
            lock.unlock()
        }

        func setRequestID(_ id: PHImageRequestID) {
            lock.lock()
            let shouldCancel = cancelled
            requestID = id
            lock.unlock()
            if shouldCancel, id != PHInvalidImageRequestID {
                PHImageManager.default().cancelImageRequest(id)
            }
        }

        func finish(_ result: Result<Data, Error>) {
            lock.lock()
            guard !completed else {
                lock.unlock()
                return
            }
            completed = true
            let cont = continuation
            continuation = nil
            if cont == nil {
                pendingResult = result
                lock.unlock()
                return
            }
            lock.unlock()
            cont?.resume(with: result)
        }

        func cancel() {
            lock.lock()
            cancelled = true
            let id = requestID
            let cont: CheckedContinuation<Data, Error>?
            if !completed, let active = continuation {
                completed = true
                continuation = nil
                cont = active
            } else {
                cont = nil
            }
            lock.unlock()
            if id != PHInvalidImageRequestID {
                PHImageManager.default().cancelImageRequest(id)
            }
            cont?.resume(throwing: CancellationError())
        }
    }

    func loadPhoto(_ asset: PHAsset) async throws -> Data {
        let options = PHImageRequestOptions()
        options.deliveryMode = .highQualityFormat
        options.resizeMode = .exact
        options.isNetworkAccessAllowed = true
        let state = PhotoLoadState()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                state.attach(continuation: continuation)
                guard !Task.isCancelled else {
                    state.cancel()
                    return
                }
                let requestID = PHImageManager.default().requestImage(
                    for: asset,
                    targetSize: CGSize(width: 2048, height: 2048),
                    contentMode: .aspectFit,
                    options: options
                ) { image, info in
                    if (info?[PHImageResultIsDegradedKey] as? Bool) == true {
                        return
                    }
                    if (info?[PHImageCancelledKey] as? Bool) == true {
                        state.finish(.failure(CancellationError()))
                        return
                    }
                    guard let image, let data = image.jpegData(compressionQuality: 0.85) else {
                        state.finish(.failure(DeviceDataFailure(code: "PERMISSION_DENIED")))
                        return
                    }
                    guard data.count <= 10 * 1024 * 1024 else {
                        state.finish(.failure(DeviceDataFailure(code: "RESULT_TOO_LARGE")))
                        return
                    }
                    state.finish(.success(data))
                }
                state.setRequestID(requestID)
            }
        } onCancel: {
            state.cancel()
        }
    }

    func addPhotoToAlbum(_ arguments: DeviceDataRequest.Arguments) async throws -> Data {
        guard let album = arguments.album?.trimmingCharacters(in: .whitespacesAndNewlines),
              !album.isEmpty, album.utf16.count <= 100 else { throw DeviceDataFailure(code: "INVALID_ARGUMENTS") }
        try await allowPhotoAccess()
        let asset = try photo(arguments.id)
        try Task.checkCancellation()
        guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "title == %@", album)
        let albums = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: options)
        guard albums.count <= 1 else { throw DeviceDataFailure(code: "INVALID_ARGUMENTS") }
        let existing = albums.firstObject
        if let existing, !existing.canPerform(.addContent) {
            throw DeviceDataFailure(code: "PERMISSION_DENIED")
        }
        try await PHPhotoLibrary.shared().performChanges {
            if let existing, let change = PHAssetCollectionChangeRequest(for: existing) {
                change.addAssets([asset] as NSArray)
            } else if existing == nil {
                let change = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: album)
                change.addAssets([asset] as NSArray)
            }
        }
        return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["id": asset.localIdentifier]])
    }

    func findContacts(_ input: String?, allowBackground: Bool) async throws -> Data {
        guard let query = input?.trimmingCharacters(in: .whitespacesAndNewlines), !query.isEmpty, query.utf16.count <= 100 else {
            throw DeviceDataFailure(code: "INVALID_ARGUMENTS")
        }
        let store = CNContactStore()
        let status = CNContactStore.authorizationStatus(for: .contacts)
        if status == .notDetermined {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
            guard try await store.requestAccess(for: .contacts) else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        } else if status != .authorized {
            throw DeviceDataFailure(code: "PERMISSION_DENIED")
        }
        try Task.checkCancellation()
        if !allowBackground {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
        }
        let keys = [CNContactFormatter.descriptorForRequiredKeys(for: .fullName), CNContactPhoneNumbersKey as CNKeyDescriptor,
                    CNContactEmailAddressesKey as CNKeyDescriptor, CNContactIdentifierKey as CNKeyDescriptor]
        let predicate = CNContact.predicateForContacts(matchingName: query)
        let contacts = try store.unifiedContacts(matching: predicate, keysToFetch: keys)
        let matches: [[String: Any]] = contacts.prefix(20).compactMap { contact in
            guard let name = CNContactFormatter.string(from: contact, style: .fullName), !name.isEmpty else { return nil }
            return ["id": String(contact.identifier.prefix(512)), "name": String(name.prefix(500)),
                    "phones": contact.phoneNumbers.prefix(20).map { String($0.value.stringValue.prefix(100)) },
                    "emails": contact.emailAddresses.prefix(20).map { String(($0.value as String).prefix(320)) }]
        }
        return try JSONSerialization.data(withJSONObject: ["type": "json", "value": matches])
    }

    func createEvent(_ arguments: DeviceDataRequest.Arguments) async throws -> Data {
        guard let title = arguments.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty, title.utf16.count <= 500,
              let startAt = arguments.startAt, let endAt = arguments.endAt
        else {
            throw DeviceDataFailure(code: "INVALID_ARGUMENTS")
        }
        let start = Date(timeIntervalSince1970: Double(startAt) / 1000)
        let end = Date(timeIntervalSince1970: Double(endAt) / 1000)
        try Task.checkCancellation()
        let store = EKEventStore()
        try await allowCalendarWriteAccess(store)
        try Task.checkCancellation()
        guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
        guard let calendar = store.defaultCalendarForNewEvents else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        let event = EKEvent(eventStore: store)
        event.calendar = calendar
        event.title = title
        event.startDate = start
        event.endDate = end
        try store.save(event, span: .thisEvent)
        return try JSONSerialization.data(withJSONObject: ["type": "json", "value": ["id": event.eventIdentifier ?? event.calendarItemIdentifier]])
    }

    private func allowCalendarWriteAccess(_ store: EKEventStore) async throws {
        if EKEventStore.authorizationStatus(for: .event) != .fullAccess {
            guard try await store.requestWriteOnlyAccessToEvents() else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        }
    }

    func calendarContent(_ request: DeviceDataRequest, allowBackground: Bool) async throws -> Data {
        let store = EKEventStore()
        let status = EKEventStore.authorizationStatus(for: .event)
        if status == .notDetermined {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
            guard try await store.requestFullAccessToEvents() else { throw DeviceDataFailure(code: "PERMISSION_DENIED") }
        } else if status != .fullAccess {
            throw DeviceDataFailure(code: "PERMISSION_DENIED")
        }
        try Task.checkCancellation()
        if !allowBackground {
            guard foregroundPresenter != nil else { throw DeviceDataFailure(code: "ENDPOINT_NOT_FOREGROUND") }
        }
        guard let start = request.arguments.startAt, let end = request.arguments.endAt else { throw DeviceDataFailure(code: "INVALID_ARGUMENTS") }
        let predicate = store.predicateForEvents(
            withStart: Date(timeIntervalSince1970: Double(start) / 1000),
            end: Date(timeIntervalSince1970: Double(end) / 1000), calendars: nil
        )
        let events = store.events(matching: predicate).filter { $0.status != .canceled }.sorted { $0.startDate < $1.startDate }
        let entries: [[String: Any]] = events.prefix(50).map { event in
            var value: [String: Any] = [
                "startAt": Int64(event.startDate.timeIntervalSince1970 * 1000),
                "endAt": Int64(event.endDate.timeIntervalSince1970 * 1000),
                "allDay": event.isAllDay, "busy": event.availability != .free
            ]
            if !request.toolName.hasSuffix("free_busy") {
                value["title"] = String((event.title ?? "").prefix(500))
            }
            return value
        }
        let value: [String: Any] = ["capturedAt": Int64(Date().timeIntervalSince1970 * 1000), "startAt": start, "endAt": end,
                                    "timeZone": TimeZone.current.identifier, "accessScope": "all_accessible", "truncated": events.count > 50, "events": entries]
        return try JSONSerialization.data(withJSONObject: ["type": "json", "value": value])
    }
}
