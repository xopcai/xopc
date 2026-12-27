import AuthenticationServices
import CryptoKit
import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif

struct SocialProviderIcon: View {
    let provider: CloudSocialProvider

    var body: some View {
        switch provider {
        case .apple:
            Image(systemName: "apple.logo")
                .font(.system(size: 16, weight: .medium))
        case .google:
            GoogleBrandMark()
                .frame(width: 16, height: 16)
        case .github:
            GitHubBrandMark()
                .frame(width: 16, height: 16)
        case .oidc:
            Image(systemName: "key.fill")
                .font(.system(size: 14, weight: .medium))
        }
    }
}

private struct GoogleBrandMark: View {
    var body: some View {
        Canvas { context, size in
            let rect = CGRect(origin: .zero, size: size)
            let center = CGPoint(x: rect.midX, y: rect.midY)
            let radius = min(size.width, size.height) * 0.44
            let lineWidth = min(size.width, size.height) * 0.21

            func arc(start: Double, end: Double, color: Color) {
                var path = Path()
                path.addArc(center: center, radius: radius, startAngle: .degrees(start), endAngle: .degrees(end), clockwise: false)
                context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: lineWidth, lineCap: .butt))
            }

            arc(start: -45, end: 42, color: Color(red: 0.26, green: 0.52, blue: 0.96))
            arc(start: 42, end: 148, color: Color(red: 0.20, green: 0.66, blue: 0.33))
            arc(start: 148, end: 215, color: Color(red: 0.98, green: 0.74, blue: 0.02))
            arc(start: 215, end: 315, color: Color(red: 0.92, green: 0.26, blue: 0.21))

            var bar = Path()
            bar.move(to: CGPoint(x: center.x, y: center.y))
            bar.addLine(to: CGPoint(x: center.x + radius + lineWidth * 0.45, y: center.y))
            context.stroke(bar, with: .color(Color(red: 0.26, green: 0.52, blue: 0.96)), style: StrokeStyle(lineWidth: lineWidth, lineCap: .butt))
        }
        .accessibilityHidden(true)
    }
}

private struct GitHubBrandMark: View {
    var body: some View {
        GitHubMarkShape()
            .fill(.primary)
            .accessibilityHidden(true)
    }
}

private struct GitHubMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let scaleX = rect.width / 24
        let scaleY = rect.height / 24
        var path = Path()
        path.move(to: CGPoint(x: 12 * scaleX, y: 1.5 * scaleY))
        path.addCurve(to: CGPoint(x: 1.5 * scaleX, y: 12 * scaleY), control1: CGPoint(x: 6.2 * scaleX, y: 1.5 * scaleY), control2: CGPoint(x: 1.5 * scaleX, y: 6.2 * scaleY))
        path.addCurve(to: CGPoint(x: 8.68 * scaleX, y: 21.97 * scaleY), control1: CGPoint(x: 1.5 * scaleX, y: 16.65 * scaleY), control2: CGPoint(x: 4.51 * scaleX, y: 20.58 * scaleY))
        path.addCurve(to: CGPoint(x: 9.38 * scaleX, y: 21.46 * scaleY), control1: CGPoint(x: 9.2 * scaleX, y: 22.07 * scaleY), control2: CGPoint(x: 9.38 * scaleX, y: 21.74 * scaleY))
        path.addLine(to: CGPoint(x: 9.38 * scaleX, y: 19.68 * scaleY))
        path.addCurve(to: CGPoint(x: 5.87 * scaleX, y: 18.27 * scaleY), control1: CGPoint(x: 6.46 * scaleX, y: 20.32 * scaleY), control2: CGPoint(x: 5.87 * scaleX, y: 18.27 * scaleY))
        path.addCurve(to: CGPoint(x: 4.69 * scaleX, y: 16.76 * scaleY), control1: CGPoint(x: 5.39 * scaleX, y: 17.07 * scaleY), control2: CGPoint(x: 4.69 * scaleX, y: 16.76 * scaleY))
        path.addCurve(to: CGPoint(x: 4.77 * scaleX, y: 16.12 * scaleY), control1: CGPoint(x: 3.74 * scaleX, y: 16.11 * scaleY), control2: CGPoint(x: 4.77 * scaleX, y: 16.12 * scaleY))
        path.addCurve(to: CGPoint(x: 6.38 * scaleX, y: 17.2 * scaleY), control1: CGPoint(x: 5.83 * scaleX, y: 16.2 * scaleY), control2: CGPoint(x: 6.38 * scaleX, y: 17.2 * scaleY))
        path.addCurve(to: CGPoint(x: 9.42 * scaleX, y: 18.06 * scaleY), control1: CGPoint(x: 7.31 * scaleX, y: 18.8 * scaleY), control2: CGPoint(x: 8.83 * scaleX, y: 18.34 * scaleY))
        path.addCurve(to: CGPoint(x: 10.08 * scaleX, y: 16.67 * scaleY), control1: CGPoint(x: 9.52 * scaleX, y: 17.39 * scaleY), control2: CGPoint(x: 9.79 * scaleX, y: 16.93 * scaleY))
        path.addCurve(to: CGPoint(x: 5.32 * scaleX, y: 11.5 * scaleY), control1: CGPoint(x: 7.75 * scaleX, y: 16.41 * scaleY), control2: CGPoint(x: 5.32 * scaleX, y: 15.51 * scaleY))
        path.addCurve(to: CGPoint(x: 6.4 * scaleX, y: 8.7 * scaleY), control1: CGPoint(x: 5.32 * scaleX, y: 10.36 * scaleY), control2: CGPoint(x: 5.73 * scaleX, y: 9.43 * scaleY))
        path.addCurve(to: CGPoint(x: 6.5 * scaleX, y: 5.93 * scaleY), control1: CGPoint(x: 6.29 * scaleX, y: 8.43 * scaleY), control2: CGPoint(x: 5.93 * scaleX, y: 7.36 * scaleY))
        path.addCurve(to: CGPoint(x: 9.39 * scaleX, y: 7.01 * scaleY), control1: CGPoint(x: 6.5 * scaleX, y: 5.93 * scaleY), control2: CGPoint(x: 7.38 * scaleX, y: 5.65 * scaleY))
        path.addCurve(to: CGPoint(x: 14.61 * scaleX, y: 7.01 * scaleY), control1: CGPoint(x: 10.23 * scaleX, y: 6.78 * scaleY), control2: CGPoint(x: 13.77 * scaleX, y: 6.78 * scaleY))
        path.addCurve(to: CGPoint(x: 17.5 * scaleX, y: 5.93 * scaleY), control1: CGPoint(x: 16.62 * scaleX, y: 5.65 * scaleY), control2: CGPoint(x: 17.5 * scaleX, y: 5.93 * scaleY))
        path.addCurve(to: CGPoint(x: 17.6 * scaleX, y: 8.7 * scaleY), control1: CGPoint(x: 18.07 * scaleX, y: 7.36 * scaleY), control2: CGPoint(x: 17.71 * scaleX, y: 8.43 * scaleY))
        path.addCurve(to: CGPoint(x: 18.68 * scaleX, y: 11.5 * scaleY), control1: CGPoint(x: 18.27 * scaleX, y: 9.43 * scaleY), control2: CGPoint(x: 18.68 * scaleX, y: 10.36 * scaleY))
        path.addCurve(to: CGPoint(x: 13.91 * scaleX, y: 16.66 * scaleY), control1: CGPoint(x: 18.68 * scaleX, y: 15.52 * scaleY), control2: CGPoint(x: 16.24 * scaleX, y: 16.4 * scaleY))
        path.addCurve(to: CGPoint(x: 14.62 * scaleX, y: 18.61 * scaleY), control1: CGPoint(x: 14.28 * scaleX, y: 16.98 * scaleY), control2: CGPoint(x: 14.62 * scaleX, y: 17.62 * scaleY))
        path.addLine(to: CGPoint(x: 14.62 * scaleX, y: 21.46 * scaleY))
        path.addCurve(to: CGPoint(x: 15.32 * scaleX, y: 21.97 * scaleY), control1: CGPoint(x: 14.62 * scaleX, y: 21.74 * scaleY), control2: CGPoint(x: 14.8 * scaleX, y: 22.07 * scaleY))
        path.addCurve(to: CGPoint(x: 22.5 * scaleX, y: 12 * scaleY), control1: CGPoint(x: 19.49 * scaleX, y: 20.58 * scaleY), control2: CGPoint(x: 22.5 * scaleX, y: 16.65 * scaleY))
        path.addCurve(to: CGPoint(x: 12 * scaleX, y: 1.5 * scaleY), control1: CGPoint(x: 22.5 * scaleX, y: 6.2 * scaleY), control2: CGPoint(x: 17.8 * scaleX, y: 1.5 * scaleY))
        path.closeSubpath()
        return path
    }
}

@MainActor
final class AppleSignInCoordinator: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var continuation: CheckedContinuation<ASAuthorizationAppleIDCredential, any Error>?

    func authorize(hashedNonce: String) async throws -> ASAuthorizationAppleIDCredential {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.email, .fullName]
            request.nonce = hashedNonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    func presentationAnchor(for _: ASAuthorizationController) -> ASPresentationAnchor {
        #if canImport(UIKit)
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows)
                .first(where: \.isKeyWindow) ?? UIWindow()
        #else
            ASPresentationAnchor()
        #endif
    }

    func authorizationController(controller _: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let continuation else { return }
        self.continuation = nil
        if let credential = authorization.credential as? ASAuthorizationAppleIDCredential {
            continuation.resume(returning: credential)
        } else {
            continuation.resume(throwing: CloudAuthError.invalidResponse)
        }
    }

    func authorizationController(controller _: ASAuthorizationController, didCompleteWithError error: any Error) {
        guard let continuation else { return }
        self.continuation = nil
        continuation.resume(throwing: error)
    }
}

@MainActor
final class WebOAuthSessionCoordinator: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var activeSession: ASWebAuthenticationSession?

    func authenticate(url: URL, callbackURLScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackURLScheme) { [weak self] callbackURL, error in
                Task { @MainActor in
                    self?.activeSession = nil
                    if let error {
                        continuation.resume(throwing: error)
                    } else if let callbackURL {
                        continuation.resume(returning: callbackURL)
                    } else {
                        continuation.resume(throwing: CloudAuthError.invalidResponse)
                    }
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            activeSession = session
            if !session.start() {
                activeSession = nil
                continuation.resume(throwing: CloudAuthError.invalidResponse)
            }
        }
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if canImport(UIKit)
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows)
                .first(where: \.isKeyWindow) ?? UIWindow()
        #else
            ASPresentationAnchor()
        #endif
    }
}
