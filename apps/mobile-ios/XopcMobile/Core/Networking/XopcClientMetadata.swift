import Foundation

enum XopcClientMetadata {
    static let kindHeader = "X-Xopc-Client-Kind"
    static let versionHeader = "X-Xopc-Client-Version"
    static let buildHeader = "X-Xopc-Client-Build"
    static let platformHeader = "X-Xopc-Client-Platform"
    static let kind = "ios"
    static let platform = "ios"

    static let version: String = {
        let raw = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return isValidSemver(raw) ? raw : "0.0.0"
    }()

    static let build: String? = {
        let raw = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !raw.isEmpty, raw.count <= 32,
              raw.range(of: "^[0-9A-Za-z._-]+$", options: .regularExpression) != nil
        else { return nil }
        return raw
    }()

    static let userAgent: String = {
        let osVersion = ProcessInfo.processInfo.operatingSystemVersion
        let osVer = "\(osVersion.majorVersion).\(osVersion.minorVersion).\(osVersion.patchVersion)"
        var parts = [platform, osVer]
        if let build {
            parts.append("build/\(build)")
        }
        return "xopc-\(kind)/\(version) (\(parts.joined(separator: "; ")))"
    }()

    static func apply(to request: inout URLRequest) {
        request.setValue(kind, forHTTPHeaderField: kindHeader)
        request.setValue(version, forHTTPHeaderField: versionHeader)
        request.setValue(platform, forHTTPHeaderField: platformHeader)
        if let build {
            request.setValue(build, forHTTPHeaderField: buildHeader)
        }
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
    }

    private static func isValidSemver(_ value: String) -> Bool {
        value.count >= 5 && value.count <= 64 && value.range(
            of: "^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$",
            options: .regularExpression
        ) != nil
    }
}
