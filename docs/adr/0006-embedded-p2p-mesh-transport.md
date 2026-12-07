# ADR 0006: Embedded Userspace P2P Mesh Transport (`xopc-link` via Iroh)

Status: Proposed  
Date: 2026-12-07  
Owners: Gateway, Desktop (Electron), Mobile (iOS / Android / HarmonyOS), and Platform (`xopc-platform`) maintainers

## Decision

xopc introduces a built-in, userspace peer-to-peer (P2P) remote access transport named **`xopc-link`**, built on **Iroh 1.x (Rust + QUIC)**, as the recommended private device-to-device transport **replacing the need for users to install and maintain external Tailscale**, while **fully preserving the existing FRP (`xopc-secure-link`) product pipeline** without breaking changes:

1. **Coexistence with FRP (`xopc-secure-link`), Replacement of External Tailscale UX**:
   - The existing FRP pipeline (`src/tunnel/*`, `frpc`, `frp.xopc.ai`, `xopc-broker`, `frps`, and remote Web browser sign-in via `tunnel-browser.ts`) remains **completely intact** as xopc's public HTTPS/WSS ingress, remote browser access path, legacy-client compatibility route, and strict-firewall fallback.
   - `xopc-link` is added as a first-class built-in private access transport (`routeKind: 'xopc-link'`) alongside `xopc-secure-link` (FRP), `tailscale` (kept as an optional compatibility mode for existing Tailnet power users), and `custom-https`.
   - Unlike external Tailscale Serve, **`xopc-link` is allowed to run concurrently with FRP (`xopc-secure-link`)** because both forward to the loopback Gateway without claiming OS-level VPN interfaces or colliding on external ports. Mobile clients can hold both routes simultaneously: preferring `xopc-link` (LAN / IPv6 / NAT hole-punched direct QUIC + encrypted relay fallback) and falling back to `xopc-secure-link` (FRP) automatically.
2. **Userspace No-TUN Architecture (Zero OS VPN Permissions)**:
   - `xopc-link` operates strictly in userspace inside the Desktop sidecar and Mobile apps; it **never** registers system-wide VPN interfaces (`NEPacketTunnelProvider`, Android `VpnService`, Wintun, or HarmonyOS VPN).
   - It avoids OS VPN conflicts with corporate VPNs or user proxy apps, eliminates VPN driver installs, avoids App Store / HarmonyOS VPN entitlement restrictions, and strictly scopes traffic to xopc Gateway/Endpoint protocols.
3. **Unified Rust Core Across All Four Clients (Including HarmonyOS NEXT)**:
   - A single MIT/Apache-2.0-compatible Rust workspace (`native/xopc-link/`) wraps Iroh 1.x (`Endpoint`, `Router`, QUIC + BBR + DPLPMTUD) and compiles to:
     - **Desktop (Electron / Node Gateway)**: pre-bundled lightweight `xopc-link-daemon` sidecar binary (`macOS`, `Windows`, `Linux`) managed by `src/p2p-link/` and `electron/tunnel-main.ts` (avoiding Node/Electron N-API ABI rebuild fragility and isolating network-stack crashes from the Gateway process);
     - **iOS**: `XopcLink.xcframework` via UniFFI (Swift bindings);
     - **Android**: `xopc-link.aar` via UniFFI / JNI (Kotlin bindings);
     - **HarmonyOS NEXT**: native NAPI HAR via `ohos-rs` targeting Rust's official Tier-2 `aarch64-unknown-linux-ohos` target.
4. **Zero-Rewrite Transparent Stream Tunneling & Defense-in-Depth**:
   - Primary ALPN `xopc/tunnel/http1/1` maps each local HTTP/1.1 or WebSocket connection 1:1 onto an independent bidirectional QUIC stream (`BiStream`) over a single shared QUIC connection, preserving 100% compatibility with existing Hono REST APIs, `/api/realtime/v1/ws`, voice streams, and multipart uploads while eliminating head-of-line blocking and enabling **QUIC Connection Migration** across Wi-Fi ↔ 5G handoffs.
   - Mobile local loopback bridges (`127.0.0.1:0`) enforce a per-launch 256-bit `X-Xopc-Link-Guard` header (stripped before QUIC forwarding) to prevent same-device local port hijacking, layered on top of Ed25519 mutual peer allowlisting (`AllowedPeers`) and existing Gateway Bearer/device authentication.
   - Additional ALPNs (`xopc/control/1`, and Phase-2 `xopc/blobs/1` / `xopc/gossip/1`) enable future multi-device mesh (1 phone ↔ N desktops/NAS/sandboxes) and BLAKE3-verified direct `artifact://` transfer under [ADR 0004](./0004-cloud-brain-multi-endpoint.md).
5. **Backward-Compatible Pairing (`v4` → `v5`) & Capability Negotiation**:
   - Because existing mobile builds reject route lists containing unknown `DeviceRoute['kind']` values, `xopc-link` route metadata is emitted only via opt-in capability negotiation and the backward-compatible `v5` pairing invitation format (`https://link.xopc.ai/c#...` carrying `gatewayEndpointId`, `homeRelay`, and optional LAN direct hints alongside standard HTTPS `origins`). Existing paired devices continue working over FRP/Tailscale and can silently bootstrap `xopc-link` after upgrading.
6. **Self-Hosted Lightweight Infrastructure on `xopc-platform`**:
   - `xopc-platform` hosts two stateless/lightweight supporting services alongside existing Nginx + PM2 + Certbot + systemd infrastructure without disturbing `frps` or shared SQLite services:
     - **`iroh-relay`** (`relay.xopc.ai`: HTTPS/443 behind existing Nginx -> `127.0.0.1:3341` + `7842/UDP` QUIC Address Discovery with CertMode=`Reloading`) with rate limits and optional platform token gating;
     - **`iroh-dns-server`** (`discovery.xopc.ai`: Pkarr HTTPS behind existing Nginx, optional authoritative DNS) so mobile clients can always resolve a desktop's latest relay/address by its persistent `EndpointId` even after router IP changes.

## Context

xopc currently offers three remote access methods in [src/gateway/device-routes.ts](../../src/gateway/device-routes.ts):

- **`xopc-secure-link` (FRP)**: Works out of the box for both mobile apps and remote browsers, but relays 100% of traffic through `frp.xopc.ai` (even when phone and computer share the same Wi-Fi), incurs linear cloud egress cost, terminates TLS at the broker, and drops TCP/WebSocket sessions across cellular/Wi-Fi roaming.
- **`tailscale` (External Tailscale Serve)**: Provides fast direct P2P connections, but requires users to install, sign into, and maintain a separate third-party VPN application on every device, and occupies the single OS VPN slot on iOS/Android (conflicting with corporate VPNs and proxy tools).
- **`custom-https`**: Suitable only for self-hosters operating their own reverse proxy and domain.

Meanwhile, [ADR 0004](./0004-cloud-brain-multi-endpoint.md) expands xopc toward multi-endpoint orchestration across personal desktops, mobile devices, and cloud sandboxes, and xopc maintains **four** native client platforms (Electron, iOS, Android, and HarmonyOS NEXT) under an MIT open-core license.

### Alternatives Considered

| Option | Verdict | Rationale |
|---|---|---|
| **Iroh 1.x (Rust + QUIC)** | **Selected** | MIT/Apache-2.0 licensed; native no-TUN app embedding; QUIC Connection Migration across Wi-Fi/5G; official Rust Tier-2 HarmonyOS NEXT (`aarch64-unknown-linux-ohos`) support; lightweight stateless relay + Pkarr discovery; native `iroh-blobs`/`iroh-gossip` path for P2MP. |
| **Tailscale `tsnet` (Go + WireGuard) + Headscale / Custom Control Plane** | Rejected for embedded core | Best-in-class NAT traversal, but Go runtime adds 15–25 MB and GC pressure on mobile, lacks official HarmonyOS NEXT compiler target (fragile musl/CGO bridges), and requires operating or rewriting a multi-tenant coordination server. External Tailscale Serve remains supported for power users. |
| **EasyTier (Rust)** | Rejected for direct linking | Strong weak-network/KCP features, but licensed under **LGPL-3.0**, creating static-linking compliance risk on iOS App Store and MIT open-core distribution. |
| **NetBird (Go + WireGuard + Pion ICE)** | Rejected | Server components (`management/signal/relay`) are **AGPL-3.0**; primarily designed for system TUN daemons rather than embedded no-TUN mobile SDKs. |
| **ZeroTier (`libzt`)** | Rejected | Controller and commercial usage constrained by **BSL** source-available licensing. |
| **Replacing FRP completely with Iroh + Cloud Edge Ingress** | Deferred / Rejected for Phase 1 | Removing FRP immediately introduces unnecessary migration risk for remote web browsers, legacy mobile builds, and enterprise networks where existing `frp.xopc.ai` already works reliably. Keeping FRP intact lets `xopc-link` roll out safely as an additive upgrade replacing external Tailscale UX. |

## Architecture

```mermaid
flowchart TB
  subgraph Mobile["xopc Mobile (iOS / Android / HarmonyOS NEXT)"]
    MNet["Existing HTTP/WS Client + RouteSelector<br/>Priority: LAN -> xopc-link (P2P) -> FRP -> Tailscale"]
    MLink["xopc-link Mobile SDK (Rust / Iroh)<br/>127.0.0.1:0 + X-Xopc-Link-Guard"]
    MNet -->|"Primary Private Route"| MLink
  end

  subgraph Desktop["xopc Desktop (Electron + Node Gateway)"]
    GW["xopc Gateway (127.0.0.1:18790)"]
    DLink["xopc-link-daemon (Rust Sidecar)<br/>Iroh Router + AllowedPeers Gatekeeper"]
    FRPC["Existing frpc (Unchanged)<br/>xopc-secure-link / Web Browser Access"]
    DLink --> GW
    FRPC --> GW
  end

  subgraph Platform["xopc-platform VPS Infrastructure"]
    Nginx["Existing Nginx (:443 TLS / Certbot)"]
    Relay["iroh-relay (relay.xopc.ai)<br/>127.0.0.1:3341 + 7842/UDP QUIC Discovery"]
    DNS["iroh-dns-server (discovery.xopc.ai)<br/>127.0.0.1:3350 Pkarr HTTPS"]
    FRP["Existing xopc-broker + frps<br/>(frp.xopc.ai, Unchanged)"]
    Nginx --> Relay
    Nginx --> DNS
    Nginx --> FRP
  end

  MLink <== "Preferred: Direct QUIC P2P<br/>(LAN / IPv6 / UDP Hole Punch)" ==> DLink
  MLink -. "Zero-Wait First Packet & Hard-NAT Fallback (E2EE)" .-> Relay
  DLink -. "Zero-Wait First Packet & Hard-NAT Fallback (E2EE)" .-> Relay
  DLink -. "Signed EndpointAddr" .-> DNS
  MLink -. "Resolve EndpointId" .-> DNS
  MNet -. "Fallback / Legacy / Web Browser Route" .-> FRP
  FRPC -. "Unchanged FRP TLS" .-> FRP
```

## Invariants

1. **FRP remains untouched as a first-class product path**: Enabling, disabling, or failing `xopc-link` must never break `src/tunnel/*`, `frpc`, `frp.xopc.ai`, or remote browser access.
2. **Strict cryptographic key separation**: The Iroh transport key (`iroh_link_secret_key`) is distinct from `gateway_identity` (`src/storage/sqlite/gateway-identity-repository.ts`). Pairing binds `gatewayEndpointId` to `gatewayId` via a signature from `gateway_identity`.
3. **Fail-closed peer authorization & instant revocation**: Desktop `xopc-link-daemon` rejects all unknown `clientEndpointId`s by default. Only during an explicit user-opened pairing window may an unapproved peer access `/api/device-pairing/*` and `/api/health` (with strict body/rate limits). Revoking a device in Gateway immediately removes its `clientEndpointId` from `AllowedPeers` and terminates active QUIC connections.
4. **End-to-end encryption across relays**: `iroh-relay` forwards opaque QUIC/TLS 1.3 ciphertext only and never holds Gateway or device decryption keys.
5. **Authenticated local mobile bridge**: Any local loopback proxy exposed by `xopc-link` on mobile must require a per-launch random `X-Xopc-Link-Guard` token and strip it before forwarding over QUIC.
6. **Backward compatibility with older clients**: Legacy mobile clients that only understand `tailscale`, `xopc-secure-link`, and `custom-https` must never receive unrecognized route kinds that cause route-list rejection.

## Consequences

### Positive

- **Zero-config Tailscale-grade connectivity**: Users get automatic LAN/IPv6/NAT-punched direct P2P speeds and seamless Wi-Fi ↔ 5G connection migration directly inside xopc without installing external VPN apps or fighting OS VPN slot conflicts.
- **High-availability dual-path remote access**: Running `xopc-link` alongside FRP gives mobile clients fast direct P2P by default with battle-tested FRP HTTPS as an automatic safety net.
- **Lower cloud bandwidth growth**: Direct P2P offloads high-bandwidth mobile-to-desktop traffic (file transfers, media, voice, live views) off `frp.xopc.ai`.
- **Single cross-platform core**: One Rust codebase covers Electron, iOS, Android, and HarmonyOS NEXT with clean MIT/Apache-2.0 licensing.
- **P2MP-ready foundation**: Establishes the transport substrate for multi-device mesh and direct `artifact://` transfer under [ADR 0004](./0004-cloud-brain-multi-endpoint.md).

### Trade-offs & Mitigations

- **Rust toolchain & cross-compilation in release CI**: Adds Cargo build targets (`macOS/Windows/Linux`, `ios`, `android`, `aarch64-unknown-linux-ohos`). Mitigated by isolating `native/xopc-link/` with prebuilt versioned artifacts so daily TypeScript/Web development (`pnpm run dev`) never requires a local Rust toolchain.
- **Hard symmetric NAT (NAT4 ↔ NAT4) traversal limits**: ~10–15% of cellular/corporate networks still require relay fallback. Mitigated by zero-wait relay-first startup, multi-region BGP `iroh-relay` deployment on `xopc-platform`, and automatic FRP fallback.
- **Mobile background suspension**: OSes freeze userspace sockets in background. Mitigated by explicit foreground/background lifecycle hooks (`setAppLifecycle`), QUIC 0-RTT fast resume, and existing cloud Push notifications (APNs / FCM / HarmonyOS Push Kit).
- **Relay abuse risk**: Publicly reachable `iroh-relay` instances could be abused by third-party Iroh clients if unauthenticated. Mitigated by platform-issued short-lived relay access tokens and per-peer rate/bandwidth quotas on `xopc-platform`.

## References

- Detailed Technical Design & `xopc-platform` Deployment Plan: [docs/design/technical/xopc-link-p2p-transport-2026-12-07.md](../design/technical/xopc-link-p2p-transport-2026-12-07.md)
- Related Network Latency Investigation: [docs/design/technical/mobile-gateway-network-latency-2026-11-16.md](../design/technical/mobile-gateway-network-latency-2026-11-16.md)
- Related ADRs: [ADR 0004: Cloud Brain and Multi-Endpoint Execution Architecture](./0004-cloud-brain-multi-endpoint.md)
