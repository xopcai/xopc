import Foundation
import Testing
@testable import XopcMobile

struct XopcLinkTests {
    @Test func readsV5DualRouteAndP2pOnlyPairingInvitations() throws {
        let dual = try GatewayPairingInvitation.parse(buildV5Link(includeOrigin: true, includeDiscovery: true))
        #expect(dual.version == 5)
        #expect(dual.origins.map(\.absoluteString) == ["https://gateway.example.com"])
        #expect(dual.p2pLink?.endpointId == String(repeating: "ab", count: 32))
        #expect(dual.p2pLink?.relayUrl.absoluteString == "https://relay.xopc.ai/")
        #expect(dual.p2pLink?.discoveryUrl?.absoluteString == "https://discovery.xopc.ai/pkarr")

        let p2pOnly = try GatewayPairingInvitation.parse(buildV5Link(includeOrigin: false, includeDiscovery: false))
        #expect(p2pOnly.version == 5)
        #expect(p2pOnly.origins.isEmpty)
        #expect(p2pOnly.p2pLink?.discoveryUrl == nil)
    }

    @Test func transportApplyLocalGuardOnlyTargetsLoopback() async throws {
        let transport = XopcLinkTransport()
        #expect(await transport.isNativeAvailable == false)
        var remote = try URLRequest(url: #require(URL(string: "https://gateway.example.com/api/health")))
        await transport.applyLocalGuard(to: &remote)
        #expect(remote.value(forHTTPHeaderField: XopcLinkTransport.localGuardHeader) == nil)
    }

    private func buildV5Link(includeOrigin: Bool, includeDiscovery: Bool) -> String {
        var bytes: [UInt8] = [5]
        bytes.append(contentsOf: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x41, 0x11, 0x81, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11])
        bytes.append(contentsOf: [UInt8](repeating: 0x07, count: 32))
        bytes.append(contentsOf: [0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x42, 0x22, 0x82, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22])
        bytes.append(contentsOf: [UInt8](repeating: 0x09, count: 32))
        let expiry: UInt32 = 1_893_456_000
        bytes.append(contentsOf: [
            UInt8((expiry >> 24) & 0xFF),
            UInt8((expiry >> 16) & 0xFF),
            UInt8((expiry >> 8) & 0xFF),
            UInt8(expiry & 0xFF)
        ])
        bytes.append(includeDiscovery ? 0b0000_0011 : 0b0000_0001)
        bytes.append(contentsOf: [UInt8](repeating: 0xAB, count: 32))
        appendAscii(to: &bytes, "https://relay.xopc.ai/")
        if includeDiscovery {
            appendAscii(to: &bytes, "https://discovery.xopc.ai/pkarr")
        }
        if includeOrigin {
            bytes.append(1)
            appendAscii(to: &bytes, "https://gateway.example.com")
        } else {
            bytes.append(0)
        }
        let encoded = Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "https://link.xopc.ai/c#\(encoded)"
    }

    private func appendAscii(to bytes: inout [UInt8], _ value: String) {
        let utf8 = Array(value.utf8)
        bytes.append(contentsOf: [UInt8((utf8.count >> 8) & 0xFF), UInt8(utf8.count & 0xFF)])
        bytes.append(contentsOf: utf8)
    }
}
