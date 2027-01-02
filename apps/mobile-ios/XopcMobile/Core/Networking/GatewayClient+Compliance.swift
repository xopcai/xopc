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

extension GatewayClient {
    func fetchComplianceConfig() async throws -> ComplianceConfigState? {
        let envelope: ConfigResponseEnvelope = try await request(path: "/api/config")
        return envelope.payload?.config?.compliance
    }
}
