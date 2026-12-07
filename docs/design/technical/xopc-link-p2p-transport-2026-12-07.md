# 技术方案：`xopc-link` — 基于 Iroh (Rust + QUIC) 的内嵌 P2P 接入层（保留 FRP、内置替代 Tailscale）

> **状态**：Proposed · 2026-12-07  
> **对应 ADR**：[ADR 0006: Embedded Userspace P2P Mesh Transport (`xopc-link` via Iroh)](../../adr/0006-embedded-p2p-mesh-transport.md)  
> **关联文档**：[ADR 0004 多端点架构](../../adr/0004-cloud-brain-multi-endpoint.md) · [移动端网络延迟调查](./mobile-gateway-network-latency-2026-11-16.md) · [远程访问指南](../../remote-access.md)

---

## 1. 产品定位与边界（与 FRP、Tailscale 的关系）

本方案在 **完整保留现有 FRP（`xopc-secure-link`）产品链路** 的前提下，新增内置用户态 P2P 接入层 **`xopc-link`**，用于**内置替代需要用户自行安装和维护的外部 Tailscale 体验**。

### 1.1 四种远程接入方式的清晰分工

| 接入方式 | `DeviceRoute['kind']` | 定位与适用场景 | 是否保留 / 变更 |
|---|---|---|---|
| **内置 `xopc-link`（本方案新增）** | `xopc-link` | **个人设备默认推荐私有直连**：手机（iOS/Android/鸿蒙）↔ 电脑（Electron/CLI）开箱即用的 P2P 直连（LAN / IPv6 / NAT 打洞）+ 加密中继兜底，无系统 VPN 弹窗、不抢 VPN 槽位、切网不断流、支持未来 1 机连多端 Mesh。 | **新增（核心）** |
| **内置 FRP（Secure Link）** | `xopc-secure-link` | **公网 HTTPS/WSS 完整产品链路**：支持远程 Web 浏览器访问（`*.frp.xopc.ai`）、老版本移动端兼容、以及极端企业网络/双活容灾兜底。 | **100% 完整保留，零破坏改动** |
| **外部 Tailscale Serve** | `tailscale` | **已有 Tailnet 极客用户的可选兼容入口**：已自建 Tailscale 网络的用户可继续使用，不再作为普通用户主推路径。 | **保留（降级为高级可选）** |
| **自定义反向代理** | `custom-https` | 自托管自有域名与反代的用户。 | **保留** |

### 1.2 关键协同规则：允许 `xopc-link` 与 FRP 并行双活
当前 [exposure-guards.ts](../../../src/remote-access/exposure-guards.ts) 禁止外部 Tailscale 与 FRP `autoStart` 同时开启（`tailscale_frp_autostart_conflict`）。  
**`xopc-link` 解除这一互斥限制**：
- `xopc-link` 和 `frpc` 均仅在桌面端作为 loopback Gateway（`127.0.0.1:<port>`）的前置转发入口，彼此不抢占端口、不修改系统路由表；
- 开启双活后：
  - **移动端**优先通过 `xopc-link` 走高速直连 P2P（同 Wi-Fi `< 2ms`，跨网打洞直连跑满宽带，且 5G/Wi-Fi 切换不断流）；
  - 当 `xopc-link` 遇到极端环境或老版本 App 时，无缝回退至 `xopc-secure-link`（FRP）；
  - **外部浏览器**远程打开控制台继续走现有 FRP + `tunnel-browser.ts`，无需额造云端 Web 反代。

---

## 2. 总体架构设计

```mermaid
flowchart TB
  subgraph Mobile["xopc 移动端 (iOS / Android / HarmonyOS NEXT)"]
    MRoute["RouteSelector / ConnectionSupervisor<br/>优先级: xopc-link (含 LAN/IPv6/打洞/中继) -> FRP -> Tailscale -> Custom"]
    MNet["现有网络层 (URLSession / OkHttp / ArkTS http+ws)"]
    MLink["xopc-link Mobile SDK (Rust / Iroh 1.x)<br/>127.0.0.1:0 鉴权代理 + QUIC Endpoint"]
    MRoute --> MNet
    MNet -->|"走 xopc-link 路由 (+ X-Xopc-Link-Guard)"| MLink
  end

  subgraph Desktop["xopc 桌面端 (Electron + Node.js Gateway)"]
    GW["xopc Gateway (127.0.0.1:18790)<br/>现有 Hono REST + /api/realtime/v1/ws 零改动"]
    DLink["xopc-link-daemon (Rust Sidecar)<br/>Iroh Router + AllowedPeers 门禁"]
    PLinkSvc["P2pLinkService (src/p2p-link/)<br/>独立于 TunnelService，挂入 ExposureManager"]
    FRPC["现有 frpc + TunnelService (src/tunnel/)<br/>完整保留，零改动"]
    DLink -->|"透传"| GW
    PLinkSvc <-->|"Unix Socket / Named Pipe Admin IPC"| DLink
    FRPC -->|"现有 FRP 链路"| GW
  end

  subgraph Platform["xopc-platform 现有 VPS 集群 (复用 Nginx + Certbot + systemd)"]
    Nginx["现有 Nginx (:80 / :443 TLS)<br/>统一 Certbot 自动续期"]
    Relay["新增: iroh-relay (systemd)<br/>relay.xopc.ai -> 127.0.0.1:3340<br/>+ 公网 3478/UDP STUN"]
    DNS["新增: iroh-dns-server (systemd)<br/>discovery.xopc.ai -> 127.0.0.1:3350 (Pkarr)"]
    FRPCloud["现有: xopc-broker (:7100) + frps (:8080)<br/>frp.xopc.ai (完全不动)"]
    Auth["现有: xopc-console / 共享身份体系<br/>签发短期 Relay Access Ticket"]
    Nginx --> Relay
    Nginx --> DNS
    Nginx --> FRPCloud
  end

  MLink <== "优先: QUIC P2P 直连 (LAN / IPv6 / NAT 打洞)<br/>多路复用 + 0-RTT + 无感切网迁移" ==> DLink
  MLink -. "首包秒通 / 对称 NAT 兜底 (端到端加密)" .-> Relay
  DLink -. "首包秒通 / 对称 NAT 兜底 (端到端加密)" .-> Relay
  DLink -. "发布签名 EndpointAddr" .-> DNS
  MLink -. "按 EndpointId 解析最新地址" .-> DNS
  MNet -. "兜底路由 / 老客户端 / 远程 Web 浏览器" .-> FRPCloud
  FRPC -. "现有 FRP TLS" .-> FRPCloud
```

---

## 3. 核心协议与安全设计

### 3.1 ALPN 协议族规划（面向一期直连 & 二期点对多 Mesh）

| ALPN | 阶段 | 语义与作用 |
|---|---|---|
| `xopc/tunnel/http1/1` | **一期** | **透明字节流隧道**：本地每条 HTTP/1.1 或 WebSocket 连接 1:1 映射为一条独立 QUIC `BiStream`。100% 透传 Hono REST、SSE Chunked、`/api/realtime/v1/ws`、语音流和大文件上传，零业务代码改造；消除队头阻塞，并天然获得 QUIC Connection Migration（Wi-Fi ↔ 5G 切网不断流）。 |
| `xopc/control/1` | **一期** | 轻量控制通道：链路质量心跳（RTT / `direct_lan` / `direct_ipv6` / `direct_ipv4` / `relay`）、电脑休眠预通知、设备元信息保活。 |
| `xopc/blobs/1` | **二期预留** | 基于 `iroh-blobs` 的 BLAKE3 分块校验与断点续传，承接 [ADR 0004](../../adr/0004-cloud-brain-multi-endpoint.md) `artifact://` 跨端高速直传。 |
| `xopc/gossip/1` | **二期预留** | 点对多（P2MP）多设备组网状态同步（1 台手机 ↔ 家用 Mac + 公司 PC + NAS + 云沙箱）。 |

### 3.2 密钥分离与零信任设备准入
1. **传输密钥与身份密钥分离**：
   - 保留现有 `gateway_identity`（Ed25519，见 [gateway-identity-repository.ts](../../../src/storage/sqlite/gateway-identity-repository.ts)）专用于配对签名与身份证明；
   - 桌面端独立生成并持久化 `iroh_link_secret_key`（32B Ed25519，存放于 `~/.xopc/p2p-link.key`，权限 `0600`），对应固定 `gatewayEndpointId`；
   - 移动端在 iOS Keychain / Android Keystore / HarmonyOS HUKS 持久化 `client_link_secret_key`，对应唯一 `clientEndpointId`。
2. **两级入站门禁（Fail-Closed）**：
   - 桌面端 `xopc-link-daemon` 在 QUIC 握手完成、验证对端 `clientEndpointId` 后执行严格门禁：
     - **`FULL_DEVICE`（白名单）**：位于 SQLite `devices` 表且未撤销的已配对设备，放行全部本地 Gateway 路由；
     - **`PAIRING_ONLY`（受限临时窗）**：仅当用户在桌面端点击「连接手机」打开配对向导的 10 分钟窗口期内，允许未知 `clientEndpointId` 建立受限流，**且在 Rust 代理层仅放行 `/api/device-pairing/*` 与 `/api/health`**（强制 4 KiB Body 上限与令牌桶限流），其余路径直接返回 `403`；
     - **其余连接**：在 QUIC `accept` 阶段直接拒连。
3. **即时撤销（Instant Revoke）**：
   - 在桌面端 **Devices** 列表撤销设备时，Gateway 调用 `P2pLinkService.removeAllowedPeer(clientEndpointId)`，`xopc-link-daemon` 立即剔除白名单并强制 `close()` 该对端全部活跃 QUIC 连接与子流。
4. **移动端本地 Loopback 代理安全加固**：
   - 移动端 `xopc-link` 绑定 `127.0.0.1:0`（OS 随机空闲端口），并在每次进程启动时于内存中生成 256-bit `X-Xopc-Link-Guard` 随机口令；
   - 宿主 App 的网络层在 HTTP 请求与 WebSocket 握手头注入 `X-Xopc-Link-Guard`，`xopc-link` 恒定时间比对通过后**剥离该头再转发进 QUIC 流**，未携带或错误直接断连，彻底防止同设备恶意 App 蹭本地端口；
   - 远端 Gateway 仍完整执行原有 `Authorization: Bearer <deviceAccessToken>` 与设备签名校验。

### 3.3 配对协议升级（`v4` → `v5`）与老版本完全兼容
> [!IMPORTANT]
> 根据 [mobile-gateway-network-latency-2026-11-16.md](./mobile-gateway-network-latency-2026-11-16.md) 的代码核查，**当前线上老版本移动端遇到未知 `DeviceRoute['kind']` 会拒绝整个路由列表**。因此必须做好严格的向下兼容：

1. **配对链接格式（`link.xopc.ai` 静态站无需改动！）**：
   - `link.xopc.ai` 仅透传 `#fragment` 不解码载荷（见 `xopc-platform/docs/mobile-link-protocol.md`），因此升级载荷版本**完全不需要改动 `link.xopc.ai` 静态站点**；
   - 桌面端生成 `v5` 二进制邀请（或在兼容模式下按需切换）：在现有 `v4` 字段（`pairingID`, `secret`, `gatewayID`, `gatewayPublicKey`, `expiry`, `origins[]`）基础上，新增可选 `p2p` 段：`gatewayEndpointId (32B)` + `homeRelayUrl` + `lanDirectHints[]`；
   - 新版三端 App 同时兼容解析 `v4` 和 `v5`。
2. **路由下发能力协商（避免破坏老客户端）**：
   - [src/gateway/device-routes.ts](../../../src/gateway/device-routes.ts) 中的 `resolveSecureDeviceRoutes(config, capabilities?)` 默认仅返回老三端认识的 `['tailscale', 'xopc-secure-link', 'custom-https']`；
   - 仅当客户端在请求头/握手声明支持 `xopc-link`（如 `X-Xopc-Route-Capabilities: xopc-link`）时，才在路由列表首位附加 `kind: 'xopc-link'` 元信息（含 `gatewayEndpointId`、`homeRelay`、`discoveryUrl` 及 `gateway_identity` 签名）；
   - **老用户免重扫升级**：已通过 FRP 配对的老手机升级到新版 App 后，通过既有 FRP 链路拉取一次受保护的设备路由刷新接口即可静默获得 `xopc-link` 路由并自动切入 P2P 直连，**无需重新扫码**。

---

## 4. 代码库模块规划（`xopc` 仓库）

### 4.1 Rust 核心工作区（`native/xopc-link/`）
独立于 TypeScript 主工程构建，CI 产出的预编译制品按版本归档，保证日常 `pnpm run dev` 无需安装 Rust 工具链：

```text
native/xopc-link/
├── Cargo.toml
├── crates/
│   ├── xopc-link-core/          # Iroh 1.x Endpoint + Router + HTTP1/WS BiStream 转发 + Gatekeeper + PathMonitor + BBR/MTU 调优
│   ├── xopc-link-daemon/        # 桌面端 Sidecar 二进制 (macOS arm64/x64, Win x64, Linux x64/arm64)，约 6–9 MB
│   ├── xopc-link-mobile-ffi/    # UniFFI 绑定 -> iOS (XopcLink.xcframework) + Android (xopc-link.aar)
│   └── xopc-link-ohos/          # ohos-rs (NAPI) -> HarmonyOS NEXT (aarch64-unknown-linux-ohos HAR)
└── benchmarks/                  # M0 实网穿透率 / 吞吐 / 切网断流压测工具
```

### 4.2 Gateway 与 Electron 新增模块（完全不侵入 `src/tunnel/`）
- **新增模块 `src/p2p-link/`**（与 `src/tunnel/` 平级解耦）：
  - `p2p-link-service.ts`：管理 `xopc-link-daemon` 进程拉起、崩溃退避自愈、Admin IPC、同步 SQLite `AllowedPeers`、广播实时事件 `p2p-link.status`；
  - `p2p-link-types.ts`、`p2p-link-config.ts`、`p2p-link-key.ts`、`p2p-link-daemon-binary.ts`；
- **配置 Schema（`src/config/schema/`）**：新增 `p2pLink` 配置段（默认 `enabled: false`, `autoStart: false`, `relayUrls`, `discoveryUrl`），**不改动 `config.tunnel` 的任何字段**；
- **暴露管理（[src/remote-access/exposure-manager.ts](../../../src/remote-access/exposure-manager.ts) & [exposure-guards.ts](../../../src/remote-access/exposure-guards.ts)）**：
  - `ExposureStatus` 新增 `p2pLink` 状态块（含 `endpointId`, `homeRelay`, `state`, `activePeers` 实时路径类型与 RTT）；
  - 允许 `p2pLink.autoStart` 与 `tunnel.autoStart`（FRP）同时为 `true`；
- **Gateway 路由（新增 `src/gateway/hono/routes/p2p-link.ts`）**：
  - `GET /api/p2p-link/status`、`POST /api/p2p-link/start`、`POST /api/p2p-link/stop`、`POST /api/p2p-link/network-changed`、`GET /api/p2p-link/peers`；
  - 按 `AGENTS.md` 规范同步注册至 [src/gateway/hono/routes/lazy-bundles.ts](../../../src/gateway/hono/routes/lazy-bundles.ts) 并补充 `lazy-bundles.test.ts` 正反断言；
- **Electron 主进程（[electron/tunnel-main.ts](../../../electron/tunnel-main.ts) 或新建 `electron/p2p-link-main.ts`）**：
  - 复用 `powerMonitor.on('resume')` 与 `getActiveNetworkSignature()`，休眠唤醒或网卡变更时并行通知 FRP 与 `POST /api/p2p-link/network-changed`；
  - 打包期将对应平台 `xopc-link-daemon` 随安装包内置进 `electron/resources/bin/`，用户零在线下载等待；
- **Gateway Console UI（`web/`）**：
  - 在 **Settings → Remote access** 中将 **内置直连（`xopc-link`）** 置于私人设备推荐位（展示实时连接方式：`局域网直连` / `P2P 直连` / `加密中继` 与延迟），**Secure Link (FRP)** 完整保留，**外部 Tailscale Serve** 归入“高级 / 已有 Tailnet”。

### 4.3 移动端三端集成点

| 平台 | 集成产物 | 核心接入文件 | 生命周期与网络钩子 |
|---|---|---|---|
| **iOS** | `XopcLink.xcframework` (UniFFI Swift) | `GatewayPairing.swift`, `GatewayConfigurationStore.swift`, `ConnectionSupervisor.swift`, `GatewayClient.swift` | `NWPathMonitor` → `notifyNetworkChanged()`；`scenePhase` → `setAppLifecycle()`；声明 `NSLocalNetworkUsageDescription`（局域网直连权限） |
| **Android** | `xopc-link.aar` (UniFFI JNI, `arm64-v8a` + `armeabi-v7a`) | `PairingProtocol.kt`, `GatewayTransport.kt` (`OkHttpClient` Interceptor 注入 `X-Xopc-Link-Guard`), `ConnectionStateMachine.kt` | `ConnectivityManager.NetworkCallback`；`ProcessLifecycleOwner` |
| **HarmonyOS NEXT** | `xopc-link` HAR (`ohos-rs` NAPI, `aarch64-unknown-linux-ohos`) | `gatewaySession.ets`, `gatewayProfiles.ets`, `connectionViewModel.ets` | `@kit.NetworkKit` `connection.createNetConnection()`；`UIAbility` `onForeground`/`onBackground` |

---

## 5. 基于 `xopc-platform` 及现有机器的云端部署方案

### 5.1 复用 `xopc-platform` 现有机器与端口规划（零冲突设计）

参考 `xopc-platform/deploy/README.md`，现有平台 VPS 采用 **Nginx 统一终结公网 `:80/:443` + Let's Encrypt Certbot (`certbot-renew.timer`) + PM2 + systemd（如 `frps.service`）**。

新增两个极轻 Rust 独立 systemd 服务，完全复用现有 Nginx 与 Certbot，**零干扰现有 `console` / `store` / `frps` / `broker` / `router` / `share` / `link`**：

| 服务名 | 公网域名 | 本机监听端口 | 公网暴露端口 | 运行方式 | 职责与资源占用 |
|---|---|---|---|---|---|
| **`iroh-relay`** | `relay.xopc.ai` *(未来可扩展 `relay-cn.xopc.ai`, `relay-sg.xopc.ai`)* | `127.0.0.1:3340` (HTTP/Upgrade) + `127.0.0.1:9091` (Metrics) | **TCP `443`**（复用现有 Nginx）<br>**UDP `3478`**（STUN 打洞辅助，直连进程）<br>**UDP `7842`**（可选 QUIC Address Discovery） | `systemd` (`xopc-iroh-relay.service`) | 无状态密文中继 + NAT 探测；空载内存 `< 30MB`，1C/1G 即可承载数千连接。 |
| **`iroh-dns-server`** | `discovery.xopc.ai` *(可选 `dns.xopc.ai`)* | `127.0.0.1:3350` (Pkarr HTTP) | **TCP `443`**（复用现有 Nginx）<br>*(可选 UDP/TCP `53`，一期仅用 HTTPS Pkarr 即可，避免与 `systemd-resolved` 冲突)* | `systemd` (`xopc-iroh-dns.service`) | 接收并缓存桌面端签名后的 Pkarr `EndpointAddr` 记录，供手机按 `EndpointId` 解析最新地址。 |

> [!TIP]
> **为什么一期推荐只开 HTTPS Pkarr（`discovery.xopc.ai`），暂不抢占 VPS 的 `53/UDP` 端口？**  
> Iroh 客户端原生支持通过纯 HTTPS（`PkarrPublisher` / `PkarrResolver`）向 `https://discovery.xopc.ai/pkarr/<z32-pubkey>` 发布与查询签名地址，完全复⽤ Nginx `:443`，无需处理 VPS 本机 `systemd-resolved` 占用 53 端口、也无需配置额外权威 `NS` 记录，5 分钟即可稳定上线；未来如需要标准 DNS TXT 缓存加速，再额外开启 `dns.xopc.ai` 权威 DNS 即可。

### 5.2 `xopc-platform` 新增部署目录结构
遵循 `xopc-platform/deploy/` 现有规范（与 `deploy/broker/`、`deploy/link/` 对齐）：

```text
xopc-platform/
├── deploy/p2p-link/
│   ├── deploy.sh                         # 一键部署脚本 (pnpm deploy:p2p-link): 同步配置 -> 安装二进制 -> Certbot 签证书 -> nginx -t reload -> systemd 重启 -> 公网健康自检
│   ├── iroh-relay.toml                   # relay 配置（仅绑定 127.0.0.1:3340 HTTP + 0.0.0.0:3478 UDP STUN + 速率限制）
│   ├── iroh-dns.toml                     # Pkarr discovery 配置（SQLite 存储于 /var/lib/xopc-p2p-link/pkarr.db）
│   ├── nginx/
│   │   ├── relay.xopc.ai.conf            # 443 TLS 终结 -> 反代 127.0.0.1:3340（开启 Upgrade/Connection + proxy_buffering off + 长超时）
│   │   └── discovery.xopc.ai.conf        # 443 TLS 终结 -> 反代 127.0.0.1:3350（限制 PUT Body <= 4KB + 限流）
│   └── systemd/
│       ├── xopc-iroh-relay.service       # 非 root 专用用户运行，LimitNOFILE=65536
│       └── xopc-iroh-dns.service
└── scripts/p2p-link/
    └── check-p2p-link.sh                 # 公网验收脚本（探测 HTTPS /health、STUN 3478/UDP 连通性、Pkarr 签名发布与读取往返）
```

### 5.3 Relay 防滥用与鉴权保护（防止公网白嫖中继）
公网暴露 `relay.xopc.ai` 若完全无鉴权，可能被第三方 Iroh 用户拿去当免费中继消耗 VPS 流量。利用 `xopc-platform` 现有体系提供两层防护：
1. **第一层（M0/M1 立即生效）：Nginx + `iroh-relay` 接入令牌校验 & 限流**：
   - `xopc-platform`（可在现有 `xopc-broker` 或 `xopc-console` 新增极轻端点 `POST /api/p2p-link/relay-token`）给登录/已注册的 xopc 设备签发短期 HMAC/JWT Relay Ticket（有效期 24h，自动续期）；
   - `relay.xopc.ai` 在 Nginx `location /relay`（或 `iroh-relay` 前置轻量鉴权中间件）校验 `X-Xopc-Relay-Auth` / Query Token 签名，无效请求直接返回 `403`；
   - `iroh-relay.toml` 配置单节点连接数与突发速率限制（`rate_limit`），防止单连接打满带宽。
2. **第二层（多机扩展时）**：按区域（国内 BGP 机器 + 海外机器）部署多台纯无状态 `iroh-relay`，共享同一组签名公钥验签，**无需任何跨机数据库同步**。

### 5.4 多区域机器演进策略（针对国内用户体验）
结合 [mobile-gateway-network-latency-2026-11-16.md](./mobile-gateway-network-latency-2026-11-16.md) 的实测发现（现有单台海外/单区 VPS 到国内冷建连首字节约 420–450ms，且无 AAAA 记录）：
- **起步阶段（M0–M1）**：直接复用现有 `xopc-platform` VPS 部署 `relay.xopc.ai` + `discovery.xopc.ai`，**零新增服务器成本**即可跑通完整 P2P 链路（因为 85%+ 直连流量走通后完全不绕该 VPS！）；
- **提速阶段（M3，可选加 1 台国内 BGP 轻量云主机）**：
  - 增加 `relay-cn.xopc.ai`（2C4G BGP 轻量服务器，月成本约几十元人民币），客户端自动并发测速选 RTT 最低的 Home Relay；
  - 这样即便是双边对称 NAT 无法打洞的 10–15% 场景，国内用户的中继 RTT 也能从 150–400ms 压低到 **20–40ms**。

---

## 6. 需要你确认与配置的完整清单（Actionable Checklist）

为了让方案能够顺利落地并部署到 `xopc-platform` 及其机器上，以下事项需要你提前准备或确认：

### 6.1 域名与 DNS 配置（在你的 DNS 服务商控制台）

| # | 记录名 | 类型 | 指向目标 | 必要性 | 说明 |
|---|---|---|---|---|---|
| 1 | `relay.xopc.ai` | **`A`** | 现有 `xopc-platform` VPS IPv4 | **必配（M0）** | 主 Relay 节点域名（HTTPS/443 + STUN/3478） |
| 2 | `discovery.xopc.ai` | **`A`** | 现有 `xopc-platform` VPS IPv4 | **必配（M0）** | Pkarr 节点地址发现服务（HTTPS/443） |
| 3 | `relay.xopc.ai` / `discovery.xopc.ai` | **`AAAA`** | VPS 公网 IPv6（若该机器已分配） | **强烈建议** | 启用 IPv6 后，国内 5G ↔ 家宽直连率与打洞速度可显著提升 |
| 4 | `relay-cn.xopc.ai` | **`A` (+ `AAAA`)** | 可选新增的中国大陆 BGP 机器 IP | 可选（M3） | 改善国内对称 NAT 兜底延迟；若用大陆节点需确认该域名已完成 ICP 备案 |

### 6.2 服务器与防火墙 / 安全组配置（在云厂商控制台 + VPS `ufw`）

| # | 配置项 | 具体要求 | 说明 |
|---|---|---|---|
| 1 | **目标部署主机确认** | 确认是直接部署在现有 `XOPC_SERVER`（与 `frp.xopc.ai` / `console.xopc.ai` 同机），还是你有独立的第二台机器？ | 单机内存/CPU 绰绰有余（新增常驻内存 `< 80MB`） |
| 2 | **云安全组 + VPS 防火墙放行 UDP** | 放行 **`3478/UDP`**（STUN）与可选 **`7842/UDP`**（QUIC Address Discovery）；TCP `80` / `443` 复用现有放行规则 | **最常见踩坑点**：云厂商安全组默认只开 TCP，若漏放 `3478/UDP` 会导致 STUN 探测失败、无法打洞！ |
| 3 | **VPS 架构与系统信息** | 确认目标 VPS 的 OS 版本与架构（如 `Ubuntu 22.04/24.04 x86_64` 或 `arm64`） | 用于交叉编译或拉取对应架构的 `iroh-relay` / `iroh-dns-server` 二进制 |
| 4 | **Linux 内核 UDP 缓冲调优** | 在 `/etc/sysctl.d/99-xopc-p2p.conf` 调大 `net.core.rmem_max` / `net.core.wmem_max` 至 `7500000`（约 7.5MB） | QUIC / Iroh 官方推荐配置，避免高并发时 UDP 收包缓冲溢出丢包（部署脚本可自动写入） |

### 6.3 TLS 证书与平台 `.env` 密钥配置（`xopc-platform`）

| # | 配置项 | 说明 |
|---|---|---|
| 1 | **Certbot HTTP-01 自动签发** | 沿用现有 `certbot` 与 `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx`（与 `link.xopc.ai` 部署流程一致），只需提前配好上述 `A` 记录并保持 80 端口可达 |
| 2 | **`P2P_RELAY_TOKEN_SECRET`** | 新增至 `xopc-platform/.env`（32 字节随机 Hex，如 `openssl rand -hex 32`），用于签发与校验防白嫖的短期 Relay Access Ticket |
| 3 | **`P2P_RELAY_URLS`** | 如 `https://relay.xopc.ai`（未来逗号分隔多区域节点），下发给桌面端与移动端默认配置 |
| 4 | **`P2P_DISCOVERY_URL`** | `https://discovery.xopc.ai/pkarr` |
| 5 | **限流与带宽配额阈值确认** | 建议默认值：单设备 Relay 峰值速率 `20 Mbps`、单 IP 并发连接上限 `32`（直连 P2P 完全不限速，仅限中继兜底流量以保护 VPS 带宽账单） |

### 6.4 客户端与构建环境配置（`xopc` CI / 移动端）

| # | 配置项 | 说明 |
|---|---|---|
| 1 | **iOS 本地网络权限文案** | 在 `apps/mobile-ios` 的 `Info.plist` 添加 `NSLocalNetworkUsageDescription`（允许同 Wi-Fi 下局域网直连探测，需确认中英文文案） |
| 2 | **HarmonyOS NDK 与打包** | 确认 `apps/mobile-harmony` 当前 DevEco Studio / OHOS SDK API 版本，用于配置 `aarch64-unknown-linux-ohos` Rust 交叉编译链接器 |
| 3 | **GitHub Actions / 发布机 Rust 工具链** | 在发布流中安装 `rustup` + `cargo-zigbuild` / `uniffi` / `ohos-rs`，为 `native/xopc-link/` 产出各平台预编译包 |

---

## 7. 分阶段交付与验证路线图

| 阶段 | 周期 | 核心工作 | 退出验收标准（Exit Criteria） |
|---|---|---|---|
| **M0：平台基建上线 + 实网 POC** | 2 周 | 1. 在 `xopc-platform` 部署 `relay.xopc.ai` + `discovery.xopc.ai`；<br>2. 完成 `native/xopc-link/crates/xopc-link-core` 与压测工具，实测电信/联通/移动 5G + 家宽 + 公司网。 | • STUN/Pkarr/Relay 健康检查全绿；<br>• 非封 UDP 环境 P2P 直连率 **> 85%**；<br>• 首包中继 `< 300ms`，切网恢复 `< 500ms`；<br>• 对现有 FRP 服务零影响。 |
| **M1：Desktop & Gateway 集成** | 3 周 | 实现 `xopc-link-daemon`、`src/p2p-link/`、`ExposureManager` 双活支持、配对 `v5`、路由能力协商、`lazy-bundles.ts` 注册与单测。 | • 桌面端同时开启 `xopc-link` 与 FRP 无冲突；<br>• 未配对设备无法访问非 `/api/device-pairing/*` 路由；<br>• 撤销设备 `< 500ms` 踢断活跃 QUIC 流。 |
| **M2：三端移动端接入** | 3 周 | 集成 iOS (`XCFramework`)、Android (`AAR`)、HarmonyOS (`ohos-rs` HAR) SDK + `X-Xopc-Link-Guard` 加固 + UI 链路状态徽章。 | • 三端扫码配对、老用户无感补全 `xopc-link` 路由成功；<br>• Wi-Fi ↔ 5G 切换 WS 不断流；<br>• `xopc-link` 故障时 2s 内自动回退 FRP；<br>• 移动端包体增量 `< 5MB`。 |
| **M3：灰度放量 & 可选国内 BGP 节点** | 2 周 | 内测 → 灰度 → 设为个人设备默认推荐接入方式；按需增加 `relay-cn.xopc.ai` 并开启数据观测看板。 | • 线上连接成功率 `>= 99.5%`；<br>• 同网与异地 P95 延迟较纯 FRP 显著下降，FRP 中继带宽占比大幅回落。 |
| **M4（Phase 2 延伸）：点对多 Mesh & 高速直传** | 后续迭代 | 启用 `xopc/blobs/1` + `xopc/gossip/1`，支持 1 手机同时直连多台电脑/NAS/云沙箱及大文件直传。 | 对接 [ADR 0004](../../adr/0004-cloud-brain-multi-endpoint.md) 落地多端点直连数据面。 |
