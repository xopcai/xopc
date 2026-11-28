# Unified Four-Client Connection, Probe & Subscription State Machine

This document specifies the normative connection, probe-before-reconnect, HTTP failure isolation, subscription synchronization, and atomic cursor commit contract shared across **Web** (`packages/realtime-client`, `web/src/features/gateway`), **iOS** (`apps/mobile-ios`), **Android** (`apps/mobile-android`), and **HarmonyOS** (`apps/mobile-harmony`).

---

## 1. Core Architectural Invariants

Every xopc client MUST uphold five invariants:

1. **Invariant 1 — Single Transport Retry Owner**:
   One transport supervisor/client per gateway connection owns all connection attempts, retry timers, and backoff state. UI hooks, endpoint tool hosts, run observers, and task-result observers MUST NOT run competing WebSocket reconnect timers or independently increment/reset retry backoff.
2. **Invariant 2 — Probe-Before-Reconnect**:
   Foregrounding, network transitions, explicit user retries, and OS offline reports probe an existing `connected` WebSocket first (`realtime.ping` -> `realtime.pong`, plus silent-socket detection) rather than blindly tearing down a healthy socket. Focus-only changes (`application-focused`) MUST NOT probe. Only a failed, timed-out, or silent-detected probe replaces the socket.
3. **Invariant 3 — HTTP Refresh Failure Isolation**:
   Failures in HTTP ticket acquisition (for a non-active probe), token refresh, `/api/health` host checks, capability/compatibility discovery, or session history fetches belong strictly to the HTTP operation and MUST NEVER close or displace an already-healthy live WebSocket.
4. **Invariant 4 — Transport Health vs. Subscription Sync State Separation**:
   Transport connectivity (`TransportPhase`) is strictly separate from per-topic data freshness (`SubscriptionSyncState`). An open socket (`connected`) does not imply a topic is `live`. Topic/protocol errors (`realtime.error` such as `FORBIDDEN_TOPIC` or `TOO_MANY_SUBSCRIPTIONS`, or `realtime.gap` / history sync failures) fall back the affected subscription to `cached` or `empty` with an error without labeling a healthy transport `reconnecting` or `error`.
5. **Invariant 5 — Atomic Cursor Commit & Owner Guard**:
   `cursors[topic]` and local state/cache commit together **only after** event application or gap reconciliation completes cleanly (without throwing, rejecting, or returning `false`) AND **only if** the originating connection `generation` and subscription `ownerGeneration` are still active and not superseded/unsubscribed.

---

## 2. Normative State Model

### 2.1 Network & Route Classification

```ts
type NetworkStatus = 'unknown' | 'offline' | 'online';
type RouteKind = 'loopback' | 'lan' | 'remote';
```

- **Loopback coercion (`offline -> unknown`)**: OS reachability APIs frequently misreport `offline` when targeting loopback (`127.0.0.1`, `localhost`, `::1`, `[::1]`, `127.x.x.x`, `*.localhost`). When the active endpoint resolves to a loopback host, an OS `offline` signal MUST be coerced to `unknown` and MUST probe/connect rather than parking in `offline`.
- **Route classification**:
  - `loopback`: `localhost`, `*.localhost`, `127.0.0.0/8`, `::1`
  - `lan`: RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), CGNAT/Tailscale/ULA/link-local (`169.254.0.0/16`, `fe80::/10`, `fc00::/7`), `.local` mDNS hostnames
  - `remote`: all other hosts/relays
- `answersQuickly(routeKind)` is `true` for `'loopback' | 'lan'`, `false` for `'remote'`.

### 2.2 Transport Phases & Attempt Stages

```ts
type TransportPhase =
  | 'available'
  | 'offline'
  | 'connecting'
  | 'backoff'
  | 'connected'
  | 'blocked';

type ConnectionAttemptStage =
  | 'preparing'      // Fetching ticket / endpoint hello / preflight
  | 'opening'        // Opening WebSocket & waiting for socket open
  | 'synchronizing'; // Sent realtime.hello; awaiting realtime.ready

type TransportBlockedReason =
  | 'authentication' // HTTP 401/403, WS 4401/4403, DEVICE_AUTH_DENIED, INVALID_REALTIME_TICKET
  | 'unsupported'    // HTTP 426, WS 4409, CLIENT_UPDATE_REQUIRED, GATEWAY_UPDATE_REQUIRED
  | 'configuration'  // WS 1009, 4400, 4413, non-retryable configuration/limit failure
  | 'permission';    // Explicit permission refusal
```

#### Transport State Structure

```ts
interface TransportState {
  phase: TransportPhase;
  stage: ConnectionAttemptStage | null; // non-null only while phase === 'connecting'
  attempt: number;                      // 1-based attempt number in current retry ladder
  generation: number;                   // strictly monotonic per attempt / replacement / stop
  retryAt: number | null;               // epoch ms when backoff timer expires (phase === 'backoff')
  error?: string;
  blockedReason?: TransportBlockedReason;
  network: NetworkStatus;
}
```

#### Monotonic Generation Fencing

- Every new connection attempt, explicit replacement (`replaceConnection` / `reconnect` / `retryNow`), and `disconnect()` MUST increment `generation` monotonically (`generation += 1`).
- Every async callback (ticket `issueTicket`, `createHello`, WebSocket `onopen`/`onmessage`/`onclose`/`onerror`, backoff timer, stability timer, probe timer, and silent-socket check) MUST verify `attemptGeneration === this.generation` before mutating state, sending frames, or closing sockets.

#### Legacy View-State Projection (Backwards Compatibility)

UI views and legacy callers may project `TransportPhase` onto existing platform-specific status fields without altering UI contracts:

| `TransportPhase` | Web (`RealtimeConnectionState`) | iOS (`ChatConnectionPhase`) | Android (`realtimeStatus`) | HarmonyOS (`connection`) |
|---|---|---|---|---|
| `available` | `'idle'` (initial) / `'disconnected'` (after `disconnect()`) | `.reconnecting` | `"offline"` | `'offline'` |
| `offline` (non-loopback) | `'reconnecting'` | `.phoneOffline` | `"network_offline"` | `'network_offline'` |
| `connecting` | `'connecting'` (first unestablished attempt) / `'reconnecting'` | `.reconnecting` | `"connecting"` (initial) / `"reconnecting"` | `'connecting'` / `'reconnecting'` |
| `backoff` | `'reconnecting'` | `.reconnecting` | `"reconnecting"` | `'reconnecting'` |
| `connected` | `'connected'` | `.connected` | `"connected"` | `'connected'` |
| `blocked` | `'error'` | `.reconnecting` (surfaced via blocked/auth error) | `"offline"` + blocked error | `'unauthorized'` / `'client_update_required'` / `'gateway_update_required'` / `'error:...'` |

### 2.3 Subscription Sync State (Separate from Transport)

```ts
type SubscriptionSyncStatus =
  | 'empty'          // No live stream and no retained data yet
  | 'cached'         // Retained/cached projection available, not currently live
  | 'synchronizing'  // Subscribed / reconnecting / reconciling gap
  | 'live';          // Confirmed by realtime.subscribed and gap reconciliation

interface SubscriptionState {
  status: SubscriptionSyncStatus;
  cursor?: number;
  error?: string;
  hasData: boolean;
}
```

#### Subscription Transitions

1. `subscribe(topic, afterSeq)` (or transport entering `realtime.ready` with active subscriptions) -> `status = 'synchronizing'` (retaining `hasData` and `cursor`).
2. `realtime.subscribed` (`{ topic, cursor }`) -> commits `cursor` (subject to owner check) and transitions to `'live'`, clearing `error`.
3. `realtime.gap` (`{ topic, requestedSeq, earliestSeq, recoverable }`) -> transitions to `'synchronizing'` while gap reconciliation (`onGap`) runs:
   - On success (and owner still current): transitions to `'live'`, commits `earliestSeq - 1`.
   - On rejection/failure: transitions to `hasData ? 'cached' : 'empty'` with `error`; **transport stays `'connected'`**.
4. `realtime.error` (`FORBIDDEN_TOPIC`, `TOO_MANY_SUBSCRIPTIONS`) -> transitions affected topic(s) to `hasData ? 'cached' : 'empty'` with `error` and emits protocol error callback; **transport stays `'connected'`**.
5. Transport leaves `'connected'` -> all `'live'` or `'synchronizing'` topics transition to `hasData ? 'cached' : 'empty'`.

---

## 3. Normative Timers, Backoff & Parking Rules

### 3.1 Constants

| Constant | Value | Meaning |
|---|---|---|
| `RETRY_BASE_DELAY_MS` | `1_000` ms | Base backoff scale |
| `RETRY_MAX_DELAY_MS` | `300_000` ms | Maximum backoff ceiling (5 min) |
| `SESSION_LOSS_RETRY_DELAY_MS` | `250` ms | Max delay on first loss of an established live session |
| `BACKOFF_RESET_AFTER_MS` | `30_000` ms | Continuous `connected` uptime required before resetting `failureCount` |
| `CONNECTION_ESTABLISHMENT_TIMEOUT_MS` | `15_000` ms | Ticket + handshake + `realtime.ready` establishment timeout |
| `CONNECTION_PROBE_TIMEOUT_MS` | `15_000` ms | Foreground `application-active` & remote probe deadline |
| `QUICK_CONNECTION_PROBE_TIMEOUT_MS` | `3_000` ms | `retry-requested`, `network-offline`, LAN/loopback probe deadline, & post-alive `longResume` floor |
| `LONG_RESUME_PROBE_TIMEOUT_MS` | `1_500` ms | `application-active-long` (`>= 30s` background/suspended) probe deadline |
| `SILENT_SOCKET_CHECK_AFTER_MS` | `500` ms | Delay before starting silent-socket HTTP `/api/health` race |
| `SILENT_SOCKET_RECHECK_EVERY_MS` | `1_000` ms | Retry interval when `/api/health` is unreachable during silent check |
| `FRAME_CHECK_EVERY_MS` | `100` ms | Frame observation cadence (or immediate event hook) |
| `REMOTE_SILENT_SOCKET_AFTER_MS` | `2_500` ms | Minimum silence duration on remote routes (non-`longResume`) before declaring silent |
| `LONG_BACKGROUND_THRESHOLD_MS` | `30_000` ms | Hidden/background duration threshold for `application-active-long` |

### 3.2 Backoff Formula & Stability Reset

Let `failureCount` be the count of consecutive unstabilized failures (starts at `0`), and `established` be `true` iff the current attempt reached `realtime.ready` (`phase === 'connected'`).

```ts
function computeRetryDelayMs(
  priorFailureCount: number,
  established: boolean,
  random: number, // [0, 1)
): number {
  if (established && priorFailureCount === 0) {
    // First loss of an established session: 125..250ms
    return Math.round(SESSION_LOSS_RETRY_DELAY_MS * (0.5 + random * 0.5));
  }
  const ceiling = Math.min(
    RETRY_MAX_DELAY_MS,
    RETRY_BASE_DELAY_MS * 2 ** (priorFailureCount + 1),
  );
  // 50%..100% jitter of ceiling
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}
```

- On failure, compute `delayMs` using the current `failureCount` and `established`, then increment `failureCount += 1`.
- **Stability Reset Rule**: Reaching `realtime.ready` does **NOT** immediately reset `failureCount`. A `30_000ms` (`BACKOFF_RESET_AFTER_MS`) stability timer is armed upon entering `connected`. `failureCount` resets to `0` ONLY when:
  1. The connection remains continuously `connected` for `>= 30_000ms` (either when the stability timer fires or verified on disconnect via `Date.now() - connectedAt >= 30_000`), **OR**
  2. Explicit `retryNow()` is invoked, **OR**
  3. A backoff-resetting wakeup arrives (`'application-active'`, `'application-active-probe'`, `'application-active-long'`, `'network-changed'`, or `'credentials-changed'`), **OR**
  4. A live-socket probe fails/detects a silent socket (`failedProbe`) and triggers replacement.

### 3.3 Parking Rules (`offline` and `blocked`)

- **Offline Parking**: When `effectiveNetwork === 'offline'` (non-loopback) and not executing an explicit `retryNow()` override or socket replacement, the supervisor parks in `phase = 'offline'` with **zero retry timers** and **zero ticket requests** until:
  - `networkChanged('online' | 'unknown')`, OR
  - `retryNow()` (explicit user retry ignores stale OS offline reports), OR
  - `wakeup('application-active*' | 'network-changed')`.
- **Blocked Parking**: Classified non-retryable failures park in `phase = 'blocked'` with `blockedReason` and **zero retry timers**:
  - `'authentication'`: HTTP `401` / `403`, WS close `4401` / `4403`, `DEVICE_AUTH_DENIED`, `INVALID_REALTIME_TICKET`
  - `'unsupported'`: HTTP `426`, WS close `4409`, `4400` with `CLIENT_UPDATE_REQUIRED` / `GATEWAY_UPDATE_REQUIRED`
  - `'configuration'` / `'permission'`: WS close `1009`, `4413`, `4400` (other), non-retryable `RealtimeConnectionError`
- While `blocked`, passive `resume()` / `application-active` MUST stay parked. Only:
  - `retryNow()` / explicit reconnect, OR
  - `wakeup('credentials-changed')` (when `blockedReason === 'authentication'`)
  unblocks and starts a fresh attempt (`failureCount = 0`).

---

## 4. Probe-Before-Reconnect & Silent-Socket Detection

### 4.1 Wakeup & Probe Trigger Table

| Trigger | When Connected (`phase === 'connected'`) | Timeout | `toleratesMiss` | Silent-Socket Check | When `backoff` / `offline` |
|---|---|---|---|---|---|
| `application-active` | Probe via `realtime.ping` | `15_000ms` | `true` (1 retry) | No | Reset backoff & connect now (`offline`: try if desired) |
| `application-active-probe` | Probe via `realtime.ping` | `3_000ms` (loopback/LAN) / `15_000ms` (remote) | `false` | Yes | Reset backoff & connect now |
| `application-active-long` (`>= 30s` background) | Probe via `realtime.ping` | `1_500ms` (replaces socket on timeout) | `false` | Yes | Reset backoff & connect now |
| `network-changed` (to `online`/`unknown`) | Probe via `realtime.ping` | `3_000ms` (loopback/LAN) / `15_000ms` (remote) | `false` | Yes | Reset backoff & connect now |
| `network-offline` (OS reports `offline`) | On non-loopback or loopback: probe first | `3_000ms` | `false` | Yes | Park in `offline` (if non-loopback) |
| `retry-requested` (`retryNow()`) | Probe via `realtime.ping` | `3_000ms` | `false` | Yes | Clear `blocked`/`backoff`/override `offline` & connect now |
| `credentials-changed` | Keep healthy socket open (unless relay account changed) | — | — | — | Wake `blocked('authentication')` & connect now |
| `application-focused` | **Ignored (no probe)** | — | — | — | **Ignored** |

### 4.2 Silent-Socket Detection (`awaitSilentSocket`)

For every probe trigger except `'application-active'`:
1. Record `framesAtProbeStart = inboundFrames`, `probeStartedAt = now()`.
2. Wait `SILENT_SOCKET_CHECK_AFTER_MS` (`500ms`) to let queued frames drain.
3. Snapshot `framesBefore = inboundFrames`.
4. Race two branches until the probe finishes or cancels:
   - **Frame branch (`'alive'`)**: Resolves as soon as `inboundFrames > framesBefore` (checked immediately on valid server frame arrival or polled every `100ms`).
     - If `'alive'` occurs during `longResume` (`application-active-long`), extend the probe deadline to `max(deadline, longResumeStartedAt + 3_000ms)` so a waking socket that just delivered a frame is not prematurely killed at `1_500ms`.
   - **Host check branch (`'silent'`)**: Polls `checkHost()` (`GET /api/health` with `Cache-Control: no-store`):
     - If `checkHost()` fails or returns non-2xx: sleep `SILENT_SOCKET_RECHECK_EVERY_MS` (`1_000ms`) and retry. **NEVER close the live WebSocket when `checkHost()` fails!**
     - When `checkHost()` returns `2xx`:
       - If `!answersQuickly(routeKind) && !longResume`, sleep any remaining time up to `REMOTE_SILENT_SOCKET_AFTER_MS` (`2_500ms`) from silent-check start.
       - If `inboundFrames === framesBefore`, declare `'silent'` -> immediately close and replace the socket with `resetRetry = true` (`failureCount = 0`).
       - Otherwise, treat as `'alive'`.

### 4.3 Probe Resolution & Escalation

- **Success**: Any valid inbound server frame (`realtime.pong`, `realtime.event`, `realtime.subscribed`, etc.) proves the socket is alive, cancels the probe & silent-socket check, and keeps the socket open without replacement.
- **1-Miss Tolerance**: On `'application-active'`, the first `15_000ms` timeout clears `toleratesMiss = false`, sends a second `realtime.ping`, and arms one more `15_000ms` deadline. A second timeout fails the probe and replaces the socket (`resetRetry = true`).
- **In-Flight Escalation**: If a non-foreground signal (`retry-requested`, `network-changed`, `application-active-long`) arrives while an `'application-active'` probe is already running:
  - Set `toleratesMiss = false`.
  - Arm `awaitSilentSocket` if not already running.
  - Shorten the active deadline to `min(currentDeadline, now() + signalTimeout)`.

---

## 5. HTTP Refresh Failure Isolation

- **Ticket / Auth / Health / Discovery / History Errors**:
  - `GET /api/health` MUST use a plain unauthenticated HTTP request (`cache: 'no-store'`) and MUST NOT invoke global session sign-out / `onUnauthorized()` handlers.
  - Background capability discovery (`/api/capabilities/operations`), compatibility checks (`/api/endpoint-tools/compatibility`), token refresh, and session history fetches (`/api/sessions/*/messages`) MUST catch/propagate failures strictly within their HTTP scope and MUST NOT close or replace an established healthy WebSocket.
- **iOS Host Pool Keying (`DeviceEndpointPool`)**:
  - Host entries MUST be keyed by environment identity `(baseURL, localIdentity)`, **NOT** by rotating bearer/access `token`. When an HTTP token refresh succeeds, update the HTTP client credential on the existing host in-place (`updateClient`) without stopping the live WebSocket.

---

## 6. Atomic Cursor Commit & Owner Guard

1. On `realtime.event`:
   - Deduplicate if `cursors[topic] !== undefined && seq <= cursors[topic]`.
   - Capture `(expectedGeneration, expectedSubscriptionGen)` before invoking event application/handlers.
   - Invoke the consumer/reducer (`onEvent` / `apply` / `dispatch`).
   - Commit `cursors[topic] = seq` (and per-listener cursor) **ONLY IF**:
     1. Event application succeeded (did not throw, reject, or return `false`), **AND**
     2. `currentGeneration === expectedGeneration` and `currentSubscriptionGen[topic] === expectedSubscriptionGen` and the topic is still subscribed.
2. On `realtime.gap`:
   - Capture `(expectedGeneration, expectedSubscriptionGen)`.
   - Set topic `SubscriptionState` to `'synchronizing'`.
   - Run gap reconciliation (`await onGap(gap)`). **NEVER** commit `earliestSeq - 1` before `onGap` finishes or inside a `finally` block!
   - Commit `cursors[topic] = earliestSeq - 1` **ONLY IF** `onGap` resolved without error AND the captured `(expectedGeneration, expectedSubscriptionGen)` owner is still active.
   - If `onGap` rejected, leave `cursors[topic]` unchanged and transition the topic's `SubscriptionState` to `hasData ? 'cached' : 'empty'` with the error (leaving transport `'connected'`).
3. On `realtime.subscribed`:
   - Commit `cursors[topic] = cursor` **ONLY IF** active generation and subscription owner still match.

---

## 7. Platform Wakeup & Lifecycle Mapping Table

| Canonical Event | Web (`useGatewayRealtime` + `RealtimeClient`) | iOS (`AppRootView` + `DeviceEndpointHost`) | Android (`Navigation` + `GatewayViewModel` + `RealtimeClient`) | HarmonyOS (`EntryAbility` + `XopcRealtimeClient`) |
|---|---|---|---|---|
| `application-active` (`< 30s` hidden/background) | `document` `visibilitychange` -> `'visible'` with `elapsed < 30_000ms` | `scenePhase == .active` with `backgroundElapsed < 30s` | `onForeground()` (`ProcessLifecycle` / `ON_START`) with `backgroundElapsed < 30s` | `onAppForegroundChanged(true)` with `backgroundElapsed < 30s` |
| `application-active-long` (`>= 30s` hidden/background or suspended) | `document` `visibilitychange` -> `'visible'` with `elapsed >= 30_000ms` | `scenePhase == .active` with `backgroundElapsed >= 30s` or background task lease expired | `onForeground()` with `backgroundElapsed >= 30s` | `onAppForegroundChanged(true)` with `backgroundElapsed >= 30s` or after `suspendForBackground()` |
| `application-active-probe` | Explicit short mobile/resume probe API (`wakeup('application-active-probe')`) | Brief inactive -> active transition (`willEnterForeground` / `.inactive -> .active`) | Quick resume / activity foreground switch | Quick foreground switch (`onForeground` after brief inactive) |
| `application-focused` | `window` `'focus'` — **Ignored (not wired)** | Focus-only scene activation without visibility change — **Ignored** | `onWindowFocusChanged` — **Ignored** | Window focus without foreground transition — **Ignored** |
| `network-changed` (online/available) | `window` `'online'` -> `setNetworkStatus('online')` + `wakeup('network-changed')` | `NWPathMonitor` `.satisfied` -> `networkChanged(.online)` + `wakeup(.networkChanged)` | `ConnectivityManager` network available -> `NetworkChanged(ONLINE)` | `NetConnection` `netAvailable` -> `networkChanged(netId > 0)` |
| `network-offline` (OS reports lost) | `window` `'offline'` -> `setNetworkStatus('offline')` (probes if connected; loopback coerces to `unknown`) | `NWPathMonitor` `.unsatisfied` -> `networkChanged(.offline)` (probes if connected; loopback coerces to `unknown`) | `ConnectivityManager` lost (`null`) -> `NetworkChanged(OFFLINE)` (probes if connected; loopback coerces to `unknown`) | `NetConnection` `netUnavailable` (`netId == 0`) -> `networkChanged(0)` (probes if connected; loopback coerces to `unknown`) |
| `retry-requested` | `reconnectGatewayRealtime()` / `retryGatewayRealtime()` -> `retryNow()` | `DeviceEndpointHost.retryConnection()` -> `retryNow()` (probes if socket open; wakes offline/blocked) | `GatewayViewModel.retryChatNetwork()` -> `RealtimeClient.retryNow()` (probes if socket open; wakes offline/blocked) | `XopcChatViewModel.reconnect()` -> `realtimeClient.reconnect()` / `retryNow()` (probes if ready; wakes offline/blocked) |
| `credentials-changed` | `window` `'gateway-authenticated'` -> `wakeup('credentials-changed')` | `DeviceEndpointPool` in-place `updateClient` + `wakeup(.credentialsChanged)` if blocked | `GatewaySession` token update -> `wakeup(CREDENTIALS_CHANGED)` if blocked | `gatewaySession` re-auth -> `wakeup('credentials-changed')` if blocked |
