import Foundation

extension SpaceNativeBridge {
    func handleLivingSpaceRequest(requestId: String, method: String, params: [String: Any]) async {
        let client = GatewayClient(configuration: configuration)
        do {
            switch method {
            case "feeds.list":
                let res = try await client.fetchSpaceFeeds(appOrExtensionID: space.extensionId)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "feeds.syncNow":
                try await syncFeed(requestId: requestId, params: params, client: client)

            case "recipes.list":
                let res = try await client.fetchSpaceRecipes(appOrExtensionID: space.extensionId)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "recipes.run":
                try await runRecipe(requestId: requestId, params: params, client: client)

            case "recipes.listRuns":
                let limit = params["limit"] as? Int
                let res = try await client.fetchSpaceRecipeRuns(appOrExtensionID: space.extensionId, limit: limit)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "decisions.list":
                let status = params["status"] as? String
                let res = try await client.fetchSpaceDecisionPacks(appOrExtensionID: space.extensionId, status: status)
                sendSuccess(requestId: requestId, result: res.foundationObject)

            case "decisions.openReview":
                try await reviewDecisionPack(requestId: requestId, params: params, client: client)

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

    private func syncFeed(requestId: String, params: [String: Any], client: GatewayClient) async throws {
        guard let feedID = (params["feedId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !feedID.isEmpty
        else {
            sendError(requestId: requestId, code: 4002, message: "feedId is required")
            return
        }
        let res = try await client.syncSpaceFeed(appOrExtensionID: space.extensionId, feedID: feedID)
        sendSuccess(requestId: requestId, result: res.foundationObject)
    }

    private func runRecipe(requestId: String, params: [String: Any], client: GatewayClient) async throws {
        guard let recipeID = (params["recipeId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !recipeID.isEmpty
        else {
            sendError(requestId: requestId, code: 4002, message: "recipeId is required")
            return
        }
        var payload: [String: Any] = [
            "input": params["input"] as? [String: Any] ?? [:],
            "triggerKind": (params["triggerKind"] as? String) ?? "manual"
        ]
        if let idempotencyKey = params["idempotencyKey"] as? String {
            payload["idempotencyKey"] = idempotencyKey
        }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let res = try await client.runSpaceRecipe(
            appOrExtensionID: space.extensionId,
            recipeID: recipeID,
            body: body
        )
        sendSuccess(requestId: requestId, result: res.foundationObject)
    }

    private func reviewDecisionPack(requestId: String, params: [String: Any], client: GatewayClient) async throws {
        guard let packID = (params["packId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !packID.isEmpty
        else {
            sendError(requestId: requestId, code: 4002, message: "packId is required")
            return
        }
        let list = try await client.fetchSpaceDecisionPacks(appOrExtensionID: space.extensionId, status: "pending")
        let packs = (list.foundationObject as? [String: Any])?["packs"] as? [[String: Any]] ?? []
        guard let pack = packs.first(where: { ($0["id"] as? String) == packID }),
              let digest = pack["digest"] as? String, !digest.isEmpty
        else {
            sendError(requestId: requestId, code: 4004, message: "Pending decision pack not found")
            return
        }
        let title = (pack["title"] as? String) ?? "审批决策包"
        let summary = (pack["summary"] as? String) ?? "「\(space.name)」准备执行一项带外部影响的动作。"
        let actionKind = (pack["actionKind"] as? String) ?? "external_action"
        let approved = await requestNativeApproval(
            kind: .resourceRequest,
            title: title,
            summary: summary,
            details: [
                "决策包编号：\(packID)",
                "动作类型：\(actionKind)",
                "确认后将由宿主携带校验摘要安全执行。"
            ]
        )
        let reviewBody = try JSONSerialization.data(withJSONObject: [
            "decision": approved ? "approve" : "reject",
            "expectedDigest": digest
        ])
        let reviewResult = try await client.reviewSpaceDecisionPack(
            appOrExtensionID: space.extensionId,
            packID: packID,
            body: reviewBody
        )
        sendSuccess(requestId: requestId, result: reviewResult.foundationObject)
    }
}
