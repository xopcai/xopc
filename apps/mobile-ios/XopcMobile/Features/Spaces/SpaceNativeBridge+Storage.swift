import Foundation

extension SpaceNativeBridge {
    private func storagePrefix() -> String {
        "xopc.space.storage.\(accountScope).\(space.extensionId)."
    }

    private func storageKey(_ key: String) -> String {
        storagePrefix() + key
    }

    func handleStorageRequest(requestId: String, method: String, params: [String: Any]) throws {
        switch method {
        case "storage.get":
            let key = params["key"] as? String ?? ""
            let saved = UserDefaults.standard.string(forKey: storageKey(key))
            if let saved, let data = saved.data(using: .utf8),
               let parsed = try? JSONSerialization.jsonObject(with: data)
            {
                sendSuccess(requestId: requestId, result: parsed)
            } else {
                sendSuccess(requestId: requestId, result: NSNull())
            }

        case "storage.set":
            let key = params["key"] as? String ?? ""
            if let val = params["value"],
               JSONSerialization.isValidJSONObject(val),
               let encoded = try? JSONSerialization.data(withJSONObject: val),
               let str = String(data: encoded, encoding: .utf8)
            {
                UserDefaults.standard.set(str, forKey: storageKey(key))
            } else if let val = params["value"], JSONSerialization.isValidJSONObject([val]) {
                let wrapped = try JSONSerialization.data(withJSONObject: [val])
                if let str = String(data: wrapped, encoding: .utf8) {
                    UserDefaults.standard.set(str, forKey: storageKey(key))
                }
            }
            sendSuccess(requestId: requestId, result: NSNull())

        case "storage.remove":
            let key = params["key"] as? String ?? ""
            UserDefaults.standard.removeObject(forKey: storageKey(key))
            sendSuccess(requestId: requestId, result: NSNull())

        case "storage.keys":
            let prefix = storagePrefix()
            let keys = UserDefaults.standard.dictionaryRepresentation().keys
                .filter { $0.hasPrefix(prefix) }
                .map { String($0.dropFirst(prefix.count)) }
            sendSuccess(requestId: requestId, result: keys)

        default:
            break
        }
    }

    func invokeCapabilityCall(
        client: GatewayClient,
        requestId: String,
        capabilityID: String,
        grant: (manifestDigest: String, grantRevision: String),
        params: [String: Any]
    ) async throws {
        guard let callObject = params["call"] else {
            sendError(requestId: requestId, code: 4002, message: "capability call payload is required")
            return
        }
        let bodyObject: [String: Any] = [
            "manifestDigest": grant.manifestDigest,
            "grantRevision": grant.grantRevision,
            "call": callObject
        ]
        guard JSONSerialization.isValidJSONObject(bodyObject) else {
            sendError(requestId: requestId, code: 4002, message: "capability call payload is invalid JSON")
            return
        }
        let requestBody = try JSONSerialization.data(withJSONObject: bodyObject)
        let result = try await client.invokeLocalAppCapability(
            extensionID: space.extensionId,
            capabilityID: capabilityID,
            body: requestBody
        )
        sendSuccess(requestId: requestId, result: result.foundationObject)
    }
}
