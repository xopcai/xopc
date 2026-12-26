import Foundation

struct PlatformAccount: Decodable {
    let name: String
    let email: String
}

struct PlatformAuthClient {
    private static let origin = URL(string: "https://console.xopc.ai")!
    private static let session = URLSession(configuration: .ephemeral)
    private static let cookieName = "__Secure-xopc.session_token"

    struct AppleIdentity: Encodable {
        let token: String
        let nonce: String
        let user: AppleUser?
    }

    struct AppleUser: Encodable {
        let name: AppleName
    }

    struct AppleName: Encodable {
        let firstName: String?
        let lastName: String?
    }

    private struct SignInRequest: Encodable {
        let provider = "apple"
        let idToken: AppleIdentity
    }

    private struct SessionResponse: Decodable {
        let user: PlatformAccount
    }

    enum Failure: Error {
        case unexpectedResponse
        case rejected
        case rateLimited
    }

    func signIn(with identity: AppleIdentity) async throws -> String {
        var request = request(for: "sign-in/social", method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(SignInRequest(idToken: identity))
        let (_, response) = try await send(request)
        guard let cookie = sessionCookie(in: response) else { throw Failure.unexpectedResponse }
        return cookie
    }

    func session(cookie: String) async throws -> (account: PlatformAccount, cookie: String)? {
        let request = request(for: "get-session", cookie: cookie)
        let (data, response) = try await send(request)
        guard let session = try JSONDecoder().decode(SessionResponse?.self, from: data) else { return nil }
        return (session.user, sessionCookie(in: response) ?? cookie)
    }

    func signOut(cookie: String) async throws {
        let request = request(for: "sign-out", method: "POST", cookie: cookie)
        _ = try await send(request)
    }

    private func request(for path: String, method: String = "GET", cookie: String? = nil) -> URLRequest {
        var request = URLRequest(url: Self.origin.appending(path: "api/auth/\(path)"))
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if method == "POST" {
            request.setValue(Self.origin.absoluteString, forHTTPHeaderField: "Origin")
        }
        if let cookie {
            request.setValue("\(Self.cookieName)=\(cookie)", forHTTPHeaderField: "Cookie")
        }
        return request
    }

    private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await Self.session.data(for: request, delegate: RejectAuthRedirects())
        guard let response = response as? HTTPURLResponse else { throw Failure.unexpectedResponse }
        if response.statusCode == 429 {
            throw Failure.rateLimited
        }
        guard (200 ..< 300).contains(response.statusCode) else { throw Failure.rejected }
        return (data, response)
    }

    private func sessionCookie(in response: HTTPURLResponse) -> String? {
        guard let header = response.value(forHTTPHeaderField: "Set-Cookie") else { return nil }
        return HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: Self.origin)
            .first { $0.name == Self.cookieName && $0.isSecure && !$0.value.isEmpty }?.value
    }
}

private final class RejectAuthRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
