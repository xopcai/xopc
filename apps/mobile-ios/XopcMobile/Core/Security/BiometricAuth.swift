import Foundation
import LocalAuthentication

/// Biometric / device-passcode step-up gate for mobile Browser Vault actions.
@MainActor
enum BiometricAuth {
    enum Outcome: Equatable, Sendable {
        case authenticated
        case cancelled
        case failed(String)
    }

    static func authenticate(reason: String) async -> Outcome {
        let context = LAContext()
        context.localizedCancelTitle = String(localized: "取消")
        var canEvaluateError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &canEvaluateError) else {
            #if targetEnvironment(simulator)
                return .authenticated
            #else
                return .failed(canEvaluateError?.localizedDescription ?? String(localized: "设备未启用面容 ID、触控 ID 或锁屏密码"))
            #endif
        }
        return await withCheckedContinuation { continuation in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
                if success {
                    continuation.resume(returning: .authenticated)
                } else if let laError = error as? LAError,
                          laError.code == .userCancel || laError.code == .appCancel || laError.code == .systemCancel
                {
                    continuation.resume(returning: .cancelled)
                } else {
                    continuation.resume(returning: .failed(error?.localizedDescription ?? String(localized: "身份验证失败")))
                }
            }
        }
    }
}
