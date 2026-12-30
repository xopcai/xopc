import Foundation

private struct ConfigResponseEnvelope: Decodable {
    let ok: Bool?
    let payload: ConfigPayload?
}

private struct ConfigPayload: Decodable {
    let config: ConfigComplianceRoot?
}

private struct ConfigComplianceRoot: Decodable {
    let compliance: ComplianceConfigState?
}

private struct CompliancePatchBody: Encodable {
    let compliance: CompliancePatchPayload
}

private struct CompliancePatchPayload: Encodable {
    let profile: String?
    let identity: ComplianceIdentityPatch?
}

extension GatewayClient {
    func fetchComplianceConfig() async throws -> ComplianceConfigState? {
        let envelope: ConfigResponseEnvelope = try await request(path: "/api/config")
        return envelope.payload?.config?.compliance
    }

    func patchComplianceConfig(
        profile: String? = nil,
        identity: ComplianceIdentityPatch? = nil
    ) async throws -> ComplianceConfigState? {
        let body = try encoder.encode(
            CompliancePatchBody(compliance: CompliancePatchPayload(profile: profile, identity: identity))
        )
        let _: ConfigResponseEnvelope = try await request(
            path: "/api/config",
            method: "PATCH",
            body: body
        )
        return try await fetchComplianceConfig()
    }
}
