import Foundation

extension SpaceNativeBridge {
    func handleLivingSpaceRequest(requestId: String, method: String, params: [String: Any]) async {
        let client = GatewayClient(configuration: configuration)
        do {
            switch method {
            case "context.getMemorySlice":
                let slices = (params["slices"] as? [String]) ?? []
                let res = try await client.fetchSpaceMemorySlices(appOrExtensionID: space.extensionId, slices: slices)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            default:
                sendError(requestId: requestId, code: 4003, message: "Unsupported Living Space method '\(method)'")
            }
        } catch {
            sendError(requestId: requestId, code: 4004, message: error.localizedDescription)
        }
    }
}
