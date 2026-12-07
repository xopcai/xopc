# `native/xopc-link` — Embedded Iroh QUIC P2P Transport (ADR 0006)

Rust workspace providing the userspace P2P mesh transport for xopc across Desktop (Electron/Node Gateway) and Mobile (iOS / Android / HarmonyOS NEXT), coexisting alongside FRP (`xopc-secure-link`).

## Crates

- **`xopc-link-core`**: Core Iroh 1.6.0 `Endpoint` + `Router` (`xopc/tunnel/http1/1` transparent HTTP/1.1 & WebSocket BiStream tunneling), fail-closed `PeerGatekeeper` with instant revocation, constant-time `X-Xopc-Link-Guard` local loopback bridge protection, and live path inspection (`DirectLan` / `DirectIpv6` / `DirectIpv4` / `Relay`).
- **`xopc-link-daemon`**: Lightweight Desktop sidecar binary speaking JSON-lines Admin IPC over stdin/stdout to `P2pLinkService`.
- **`xopc-link-bench`**: M0 real-network benchmark CLI to test direct hole-punching rate, latency, throughput, and Wi-Fi ↔ 5G QUIC connection migration against `https://relay.xopc.ai/` and `https://discovery.xopc.ai/pkarr`.

## Quick Start

```bash
cd native/xopc-link
cargo test
```

### Real-network M0 probe (after deploying `xopc-platform/deploy/p2p-link`)

```bash
# Machine A (Desktop / Home Wi-Fi)
cargo run --release -p xopc-link-bench -- serve

# Machine B (5G Hotspot / Remote Wi-Fi)
cargo run --release -p xopc-link-bench -- probe --peer <EndpointId>
```
