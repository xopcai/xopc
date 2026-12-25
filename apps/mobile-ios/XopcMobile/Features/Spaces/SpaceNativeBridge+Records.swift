import Foundation

extension SpaceNativeBridge {
    func handleRecordsRequest(requestId: String, method: String, params: [String: Any]) async {
        switch method {
        case "records.list":
            guard let collection = params["collection"] as? String, !collection.isEmpty else {
                sendError(requestId: requestId, code: 4002, message: "collection is required")
                return
            }
            let reviewState = params["reviewState"] as? String
            let limit = params["limit"] as? Int
            let offset = params["offset"] as? Int
            await handleRecordsList(
                requestId: requestId,
                collection: collection,
                reviewState: reviewState,
                limit: limit,
                offset: offset
            )

        case "records.review":
            guard let collection = params["collection"] as? String,
                  let recordId = params["recordId"] as? String,
                  let decision = params["decision"] as? String,
                  !collection.isEmpty, !recordId.isEmpty, !decision.isEmpty
            else {
                sendError(requestId: requestId, code: 4002, message: "collection, recordId, and decision are required")
                return
            }
            await handleRecordsReview(
                requestId: requestId,
                collection: collection,
                recordId: recordId,
                decision: decision,
                params: params
            )

        case "records.upsert":
            guard let collection = params["collection"] as? String, !collection.isEmpty else {
                sendError(requestId: requestId, code: 4002, message: "collection is required")
                return
            }
            await handleRecordsUpsert(requestId: requestId, collection: collection, params: params)

        case "records.delete":
            guard let collection = params["collection"] as? String,
                  let recordId = params["recordId"] as? String,
                  !collection.isEmpty, !recordId.isEmpty
            else {
                sendError(requestId: requestId, code: 4002, message: "collection and recordId are required")
                return
            }
            await handleRecordsDelete(requestId: requestId, collection: collection, recordId: recordId)

        default:
            break
        }
    }

    private func handleRecordsList(
        requestId: String,
        collection: String,
        reviewState: String? = nil,
        limit: Int? = nil,
        offset: Int? = nil
    ) async {
        let client = GatewayClient(configuration: configuration)
        if let reviewState, !reviewState.isEmpty, reviewState != "accepted" {
            do {
                let raw = try await client.fetchSpaceRecordsRaw(
                    appOrExtensionID: space.extensionId,
                    collection: collection,
                    reviewState: reviewState,
                    limit: limit,
                    offset: offset
                )
                markConnectivity(offline: false)
                sendSuccess(requestId: requestId, result: raw.foundationObject)
            } catch {
                sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
            }
            return
        }
        do {
            let remote = try await client.fetchSpaceRecords(
                appOrExtensionID: space.extensionId,
                collection: collection,
                reviewState: reviewState
            )
            await recordsStore.saveServerRecords(scope: accountScope, records: remote.records)
            markConnectivity(offline: false)
            let merged = await recordsStore.listRecords(scope: accountScope, extensionID: space.extensionId, collection: collection)
            sendSuccess(requestId: requestId, result: [
                "collection": collection,
                "records": merged.map { $0.dictionaryRepresentation() },
                "cursorMs": remote.cursorMs,
                "offline": false
            ])
        } catch {
            markConnectivity(offline: true)
            let cached = await recordsStore.listRecords(scope: accountScope, extensionID: space.extensionId, collection: collection)
            sendSuccess(requestId: requestId, result: [
                "collection": collection,
                "records": cached.map { $0.dictionaryRepresentation() },
                "cursorMs": Int64(Date().timeIntervalSince1970 * 1000),
                "offline": true
            ])
        }
    }

    private func handleRecordsReview(
        requestId: String,
        collection: String,
        recordId: String,
        decision: String,
        params: [String: Any]
    ) async {
        var payload: [String: Any] = ["decision": decision]
        if let patchData = params["patchData"] as? [String: Any] {
            payload["patchData"] = patchData
        }
        if let expectedVersion = params["expectedVersion"] as? Int {
            payload["expectedVersion"] = expectedVersion
        }
        if let clientMutationId = params["clientMutationId"] as? String {
            payload["clientMutationId"] = clientMutationId
        }
        do {
            guard JSONSerialization.isValidJSONObject(payload) else {
                sendError(requestId: requestId, code: 4002, message: "Invalid review payload")
                return
            }
            let body = try JSONSerialization.data(withJSONObject: payload)
            let client = GatewayClient(configuration: configuration)
            let result = try await client.reviewSpaceRecord(
                appOrExtensionID: space.extensionId,
                collection: collection,
                recordID: recordId,
                body: body
            )
            markConnectivity(offline: false)
            sendSuccess(requestId: requestId, result: result.foundationObject)
        } catch {
            sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
        }
    }

    private func handleRecordsUpsert(requestId: String, collection: String, params: [String: Any]) async {
        let recordId = params["recordId"] as? String
        let dataObj = params["data"] as? [String: Any] ?? [:]
        let dataJSON = JSONSerialization.isValidJSONObject(dataObj)
            ? (try? JSONSerialization.data(withJSONObject: dataObj, options: [.sortedKeys]))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            : "{}"
        onUserRecordInteraction?()
        let optimistic = await recordsStore.enqueueUpsert(
            scope: accountScope,
            extensionID: space.extensionId,
            collection: collection,
            recordID: recordId,
            dataJSON: dataJSON
        )
        let syncedNow = await flushPendingMutations()
        sendSuccess(requestId: requestId, result: [
            "record": optimistic.dictionaryRepresentation(),
            "deduplicated": false,
            "queuedOffline": !syncedNow
        ])
    }

    private func handleRecordsDelete(requestId: String, collection: String, recordId: String) async {
        let deleted = await recordsStore.enqueueDelete(
            scope: accountScope,
            extensionID: space.extensionId,
            collection: collection,
            recordID: recordId
        )
        let syncedNow = await flushPendingMutations()
        sendSuccess(requestId: requestId, result: [
            "record": (deleted?.dictionaryRepresentation() as Any?) ?? NSNull(),
            "deduplicated": false,
            "queuedOffline": !syncedNow
        ])
    }

    @discardableResult
    func flushPendingMutations() async -> Bool {
        let pending = await recordsStore.pendingMutations(scope: accountScope, extensionID: space.extensionId)
        guard !pending.isEmpty else {
            onConnectivityChanged?(isOffline, 0)
            return true
        }
        let client = GatewayClient(configuration: configuration)
        do {
            let response = try await client.syncSpaceRecordMutations(
                appOrExtensionID: space.extensionId,
                mutations: pending
            )
            await recordsStore.applySyncResponse(scope: accountScope, extensionID: space.extensionId, response: response)
            markConnectivity(offline: false)
            let remaining = await recordsStore.pendingMutationCount(scope: accountScope, extensionID: space.extensionId)
            onConnectivityChanged?(false, remaining)
            return true
        } catch {
            markConnectivity(offline: true)
            onConnectivityChanged?(true, pending.count)
            return false
        }
    }

    private func markConnectivity(offline: Bool) {
        guard isOffline != offline else { return }
        isOffline = offline
        Task { [weak self] in
            guard let self else { return }
            let pending = await recordsStore.pendingMutationCount(scope: accountScope, extensionID: space.extensionId)
            onConnectivityChanged?(offline, pending)
            dispatchHostMessage([
                "source": "xopc-host",
                "type": "event",
                "event": "connectivity.changed",
                "data": ["state": offline ? "offline" : "online", "pendingMutations": pending]
            ])
        }
    }
}
