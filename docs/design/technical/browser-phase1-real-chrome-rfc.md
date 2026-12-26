# RFC: xopc SOTA Browser Phase 1 — Managed Real Chrome Runtime

- **Status**: Accepted (Decision: `windowMode: 'headed'` + `startMinimized: true`; silent fallback to Electron embedded browser when no Chrome/Edge/Brave/Chromium binary is available)
- **Scope**: Replace the default managed browser runtime from Electron `WebContentsView` + emulated `VirtualCdpServer` to a **Managed Real Chrome Process** connected via native browser-level CDP, protected by a **zero-MITM local loopback `NetworkGuardProxy`** + **Document-only CDP Fetch Guard**, with dual presentation (in-panel live preview + instant native Chrome window docking/focus on takeover).

---

## 1. Architecture Overview

```text
LLM (`browser({ code })`)
  └─ BrowserCodeEngine (QuickJS-WASM sandbox)
       └─ GuardedPageController
            ├─ Document guard: secondary CDPSession (`Fetch.enable({ resourceType: 'Document' })`)
            │    └─ Payment takeover (`POLICY_REQUIRES_USER`), cross-domain approval, path policy
            ├─ Vault fill: `Page.createIsolatedWorld` + zero-plaintext fill script
            └─ playwright-core (`chromium.connectOverCDP(nativeBrowserWsEndpoint)`)
                 │ (Native browser-level CDP: full OOPIF, Worker, target="_blank", HTTP/3)
                 ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ ManagedChromeProcess (System Chrome / Edge / Brave / Chrome for Testing)  │
│  ├─ --user-data-dir=~/.xopc/chrome-profiles/<slug> (persistent profile)   │
│  ├─ --remote-debugging-port=0                      (ephemeral loopback)   │
│  ├─ --proxy-server=http://127.0.0.1:<guardPort>    (zero-MITM guard)      │
│  ├─ Anti-detection flags (no --enable-automation, real TLS/UA/ClientHints)│
│  └─ Full Chromium HTTP disk/memory cache (no `context.route('**/*')`)     │
└─────────────────────────┬───────────────────────────────┬─────────────────┘
                          │                               │
       ┌──────────────────▼──────────────┐     ┌──────────▼────────────────┐
       │ NetworkGuardProxy (in-process)  │     │ Presentation & Takeover   │
       │ • HTTP + HTTPS CONNECT tunnel   │     │ • Desktop takeover: CDP   │
       │ • Zero TLS MITM / zero CA       │     │   setWindowBounds + OS    │
       │ • DNS-rebinding-safe IP checks  │     │   focus real Chrome       │
       │ • Blocks RFC1918 & cloud IMDS   │     │ • In-panel / mobile view: │
       │ • Chains user outboundProxy     │     │   Screencast / WebRTC     │
       └─────────────────────────────────┘     └───────────────────────────┘
```

## 2. Key Design Decisions

1. **Zero-MITM Loopback `NetworkGuardProxy` instead of MV3 `--load-extension`**:
   - Chrome 137+ removed `--load-extension` from branded Google Chrome.
   - A loopback HTTP/CONNECT proxy works identically across branded Chrome, Edge, Brave, and Chrome for Testing with zero TLS MITM, preserving Chrome's native TLS/JA3 fingerprint and certificate verification, defending against DNS Rebinding SSRF by connecting directly to the validated IP, preserving 100% HTTP cache, and cleanly chaining to the user's configured `outboundProxy` while bypassing upstream proxy for `allowedPrivateHosts`.
2. **Direct `spawn` + `connectOverCDP` with `ManagedChromePool`**:
   - Launching Chrome directly avoids Playwright's default `--enable-automation` flag.
   - One Chrome process per persistent `--user-data-dir` with reference counting, crash-safe lock recovery, and idle warm retention (`5 min` default) so subsequent turns attach in `< 40ms`.
3. **Window Mode & Silent Fallback (Approved)**:
   - Desktop GUI default: `windowMode: 'headed'`, `startMinimized: true` (quiet background execution while users watch the live stream in xopc; one-click or `needs_user` docking/focus brings up the real Chrome window).
   - Server/headless default: `windowMode: 'headless'` (`--headless=new`).
   - When no Chrome/Edge/Brave/Chromium binary is found on disk, silently fall back to `electron_managed` when Electron desktop is connected.
4. **No Black Publisher Window in Headed Mode**:
   - Do not spawn an extra `ChromiumWebRtcPublisher` browser context/page inside a headed real Chrome window (which would pop an unwanted black window on the user's desktop); use on-demand CDP screencast for headed desktop preview and reserve in-browser WebRTC publisher for headless mode.

## 3. Module Breakdown

- `src/browser/managed-chrome/chrome-binary.ts`: Cross-platform Chrome/Edge/Brave/Chromium discovery & version detection.
- `src/browser/managed-chrome/stealth-args.ts`: Anti-detection and anti-throttling launch args builder.
- `src/browser/managed-chrome/network-guard-proxy.ts`: Zero-MITM HTTP/CONNECT proxy with DNS-rebinding-safe SSRF guard, domain policy, and upstream proxy chaining.
- `src/browser/managed-chrome/chrome-profile-manager.ts`: Persistent `user-data-dir` setup, default `Preferences` seeding, stale lock recovery.
- `src/browser/managed-chrome/chrome-process.ts`: Process pool, CDP discovery (`stderr` + `DevToolsActivePort`), CDP window minimize/dock/focus + OS focus helper, graceful shutdown.
- `src/browser/managed-chrome/index.ts`: `launchManagedChromeSession()` returning `UnifiedPlaywrightSession`.

## 4. Rollout & Verification

- Unit tests: `network-guard-proxy.test.ts`, `chrome-profile-manager.test.ts`, `chrome-binary.test.ts`.
- Real Chrome integration test: connect latency, OOPIF iframe interaction, Web Worker, `target="_blank"` tab tracking, HTTP cache hit, lazy `networkLog` redaction, SSRF 403 block, payment 302 `POLICY_REQUIRES_USER`, `navigator.webdriver === false`.
- Gateway route: `POST /api/browser/managed/:conversationId/focus-window` registered in `lazy-bundles.ts` + tests.
- Electron fallback hardening: skip blocking `dialog.showMessageBoxSync` in `will-prevent-unload` for managed tabs.
