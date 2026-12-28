# Mobile Cloud Social OAuth & Onboarding Contract

> **Scope**: `xopc-cloud-edge` (`https://app.xopc.ai`) ↔ `apps/mobile-ios`, `apps/mobile-android`, `apps/mobile-harmony`  
> **Date**: 2026-12-28

---

## 1. Root Cause Summary

Previously, mobile clients called `POST https://app.xopc.ai/api/auth/sign-in/social` from their **native HTTP client** (`URLSession` / `OkHttp` / HarmonyOS `http`) and then opened the returned IdP authorization URL in Safari / external browser:

1. Better Auth issues `Set-Cookie: __Secure-xopc.state=...; Domain=.xopc.ai; Path=/; HttpOnly; Secure; SameSite=Lax` on the `POST /api/auth/sign-in/social` response.
2. Native HTTP clients discard that cookie, so the browser session has no `__Secure-xopc.state` cookie when Google/GitHub redirects back to `https://console.xopc.ai/api/auth/callback/{provider}`.
3. Better Auth rejects the callback with `302 /api/auth/error?error=state_mismatch` → `https://console.xopc.ai/?error=state_mismatch`, never redirecting back to the app.
4. Even after fixing state cookies, `xopc-cloud-edge` must expose browser-initiated start/callback endpoints and a public PKCE code-exchange endpoint.

---

## 2. P0 Browser-Initiated BFF + PKCE Flow

Mobile clients **MUST NOT** call `POST /api/auth/sign-in/social` from a native HTTP client for browser-based providers (`google`, `github`, `oidc`). Instead:

1. **Client generates PKCE & CSRF state**:
   - `codeVerifier`: 32 random bytes, Base64URL-encoded without padding (43 chars).
   - `codeChallenge`: `BASE64URL(SHA256(ASCII(codeVerifier)))`, `codeChallengeMethod = "S256"`.
   - `state`: 16–32 random bytes, Base64URL-encoded without padding.
   - Persist `{ provider, state, codeVerifier, redirectUri, createdAt }` in local storage before launching the browser (survives Android/HarmonyOS background process death).

2. **Client opens the edge start URL directly in an authentication browser**:
   - iOS: `ASWebAuthenticationSession(url:callbackURLScheme:)`
   - Android: Chrome Custom Tabs (`android.support.customtabs.extra.SESSION`) with `Intent.ACTION_VIEW` fallback
   - HarmonyOS: `UIAbilityContext.openLink(url, { appLinkingOnly: false })`

   ```
   GET https://app.xopc.ai/api/cloud/mobile/auth/social/start
     ?provider=google|github|oidc
     &clientKind=ios|android|harmony
     &redirectUri=xopc%3A%2F%2Fauth%2Fcallback
     &state=<client_state>
     &codeChallenge=<pkce_s256_challenge>
     &codeChallengeMethod=S256
   ```

3. **Server (`xopc-cloud-edge`) `GET /api/cloud/mobile/auth/social/start` (Public, unauthenticated)**:
   - Validate `provider` ∈ enabled providers, `clientKind` ∈ `ios|android|harmony`, `codeChallengeMethod == "S256"`, `state` & `codeChallenge` non-empty.
   - Validate `redirectUri` against strict allowlist:
     - `xopc://auth/callback`
     - `xopc-dev://auth/callback`
     - `xopc-beta://auth/callback`
   - Create short-lived (5 min TTL) server-side `mobileFlow` record (`flowId`, `provider`, `clientKind`, `redirectUri`, `state`, `codeChallenge`).
   - Call Better Auth `POST /api/auth/sign-in/social` (or `/api/auth/sign-in/oauth2` for `oidc`) with:
     - `callbackURL = "https://app.xopc.ai/api/cloud/mobile/auth/social/callback?flow=<flowId>"`
     - `errorCallbackURL = "https://app.xopc.ai/api/cloud/mobile/auth/social/callback?flow=<flowId>&error=oauth_failed"`
   - **Forward Better Auth's `Set-Cookie` headers (`__Secure-xopc.state=...; Domain=.xopc.ai`) directly on the `302` response to the browser**, redirecting to the returned IdP authorization URL.

4. **Server (`xopc-cloud-edge`) `GET /api/cloud/mobile/auth/social/callback?flow=<flowId>` (Browser callback)**:
   - Look up and atomically consume `mobileFlow` by `flowId`.
   - If `error` query param is present or session cookie is missing/invalid:
     - `302` redirect to `<redirectUri>?error=<error_code>&state=<flow.state>` (so the mobile auth sheet closes cleanly and shows an actionable error).
   - Verify Better Auth session cookie (`__Secure-xopc.session_token`) from the browser request.
   - Issue a **one-time, 60-second TTL authorization code** (`code`) bound to `{ userId, tenant, provider, clientKind, codeChallenge, redirectUri }`.
   - `302` redirect to `<redirectUri>?code=<code>&state=<flow.state>`.
   - **NEVER** put `accessToken`, `refreshToken`, or `sessionToken` in the redirect URL.

5. **Client validates callback and exchanges code**:
   - Verify `callback.state == persisted.state` (reject on mismatch).
   - If `error` / `error_description` is present, clear persisted flow and surface error.
   - Call **public** endpoint:
     ```http
     POST https://app.xopc.ai/api/cloud/mobile/auth/oauth-exchange
     Content-Type: application/json

     {
       "provider": "google",
       "code": "<one_time_code>",
       "codeVerifier": "<pkce_code_verifier>",
       "redirectUri": "xopc://auth/callback",
       "clientKind": "ios",
       "deviceName": "iPhone"
     }
     ```
   - Server validates one-time `code` (atomic consume), verifies `BASE64URL(SHA256(codeVerifier)) == stored.codeChallenge`, verifies `clientKind` & `redirectUri`, mints a Mobile Grant, and returns the standard `CloudMobileTokenResponse` JSON (`accessToken`, `refreshToken`, `expiresIn`, `refreshExpiresAt`, `grantId`, `baseUrl`, `user`, `tenant`).

---

## 3. P1 Post-Auth Gate & Bootstrap Contract

After obtaining tokens (via Email OTP, Apple Sign-In, or Social OAuth):

1. Persist credentials and immediately call `GET /api/cloud/bootstrap` **before** calling `POST /api/cloud/prewarm` or mounting the main chat shell.
2. If `bootstrap.access?.allowed == false`:
   - Hold the user in a dedicated full-screen **Cloud Invite Gate** (redeem invite code, join/check waitlist, show current account email, allow switching/signing out).
   - Do **not** prewarm the Cell, do **not** start WebSocket realtime, and do **not** fire Cell APIs (`/api/assistant`, `/api/sessions`, `/api/spaces`).
3. Once `access.allowed == true` (either immediately or after `POST /api/cloud/access/redeem`):
   - Trigger `POST /api/cloud/prewarm?wait=false` and enter the main workspace shell cleanly.
