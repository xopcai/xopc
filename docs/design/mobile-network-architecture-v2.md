# XOPC 移动端统一网络架构（v2）与 Legacy 清理技术方案

> **目标范围**：`native/xopc-link`（扩展为共享网络核心）、`src/gateway` + `packages/realtime-protocol`、`apps/mobile-ios`、`apps/mobile-android`、`apps/mobile-harmony`  
> **设计原则**：Single Source of Truth（核心策略单点实现）、弱网优先（Weak-Network First）、长短连接协同、零三端行为漂移、安全不降级。

---

## 1. 现状诊断与长期目标（SLO）

### 1.1 当前架构的根本矛盾

当前三端已在业务层各自实现了一套高完成度的多线路竞速与长连接状态机，但随着功能演进暴露出 5 类结构性问题：

1. **核心网络大脑被写了三遍，已出现明显漂移**：
   - iOS 自托管 HTTP 缺少默认短超时（沿用 `URLSession` 60s 默认值）、缺少 401 自动 refresh、缺少多线路 Failover 与瞬时重试；`realtime.hello` 未内联 `subscriptions` 导致重连多 1 RTT。
   - Android 常规 HTTP 多线路（`GatewaySession.requestWithOrigin`）为串行遍历而非 Happy Eyeballs 竞速，主路黑洞时会硬吃 `10s connect + 30s read`。
   - 鸿蒙 `XopcTransport` 每次请求 `http.createHttp()` 用完即 `destroy()`，无连接池复用，弱网下每次请求重复 TCP + TLS 握手。
2. **重连 RTT 链路过长**：一次完整重连串行经历 `challenge(1 RTT) → ticket(1 RTT) → TCP/TLS/WS(2~3 RTT) → hello/ready(1 RTT) → catalog/subscribe(1~2 RTT)`，弱网（500ms RTT）下恢复需 5~10 秒。
3. **长短连接割裂 + 多层重试叠加**：WS 与 HTTP 路由视图不同步；OkHttp / Rust PeerDial / GatewaySession / Outbox 各层独立重试，缺少端到端 Request Deadline Budget。
4. **缺少弱网质量感知（QoS）与流量分级**：只有 `online/offline` + `Wi-Fi/Cellular`，无法在“假网/高丢包/高延迟”下自动降级图片压缩档位、节流后台 P2 同步或动态放宽探活防震荡。
5. **P2P Loopback 代理冗余开销**：为了兼容三端各自的 HTTP/WS 栈，目前 P2P 必须在本机起 `127.0.0.1` HTTP/1.1 代理中转；长期看，既然三端已引入 Rust FFI，常规 API 与 WS 经由 Rust Core 直接走 QUIC/HTTP2，可彻底省去 Loopback 中转与代理自愈复杂度。

### 1.2 最终目标 SLO（验收基线）

| 场景 / 指标 | 好网基线 | 弱网基线（RTT 500ms，5% 丢包，256kbps） |
|---|---|---|
| 长连接断线重连（含订阅恢复） | P95 ≤ 350 ms（≤ 2 RTT） | P95 ≤ 2.5 s |
| 主路黑洞切备选线路（P2P ↔ HTTPS） | ≤ 800 ms 无感切换 | ≤ 1.5 s 无感切换 |
| 文本消息发送（乐观上屏 → 服务端 ACK） | P95 ≤ 200 ms | P95 ≤ 1.5 s（经 WS 通道），失败自动入 Outbox |
| 交互请求端到端最大等待预算（Deadline） | ≤ 10 s | ≤ 15 s（绝不出现 60s 静默假死） |
| 弱网图片上传成功率 | ≥ 99.8% | ≥ 98%（自动降档压缩 + 分片续传） |
| 三端网络策略一致性 | 100% 共享 Rust Core 状态机与选路算法 | 100% 同源单测与弱网仿真覆盖 |

---

## 2. 最终目标架构（四层收敛模型）

将三端重复的选路、竞速、HTTP 韧性池、长连接状态机、弱网 QoS 评估全部下沉到共享 Rust Core（在 `native/xopc-link` workspace 内新增 `xopc-net-core` crate），三端原生代码收敛为极薄的 **OS 能力桥 + UI/持久化业务层**。

```mermaid
flowchart TB
  subgraph L4["L4 · 平台业务层（Swift / Kotlin / ArkTS · 极薄）"]
    UI["UI 状态消费<br/>统一 6 态 TransportPhase + 4 档 NetworkQuality"]
    Outbox["ChatOutbox 持久化 + 乐观消息状态机"]
    MediaOpt["媒体/图片按 QoS 档位动态压缩"]
  end

  subgraph L1["L1 · 平台原生桥（Thin Platform Shim）"]
    NetMon["OS 网络监听<br/>NWPathMonitor / ConnectivityManager / NetConnection"]
    Lifecycle["前后台生命周期 & 后台保活租约"]
    Signer["硬件私钥签名回调（Signer Bridge）<br/>Keychain / Keystore / HUKS（私钥不出安全区）"]
  end

  subgraph L3["L3 · 共享网络大脑（Rust · crates/xopc-net-core）"]
    Director["Route Director<br/>统一选路 · Happy Eyeballs 竞速 · 健康分 · Make-Before-Break"]
    QoS["Network Quality Estimator<br/>RTT / 抖动 / 超时率 → Good / Degraded / Poor / Offline"]
    Scheduler["Priority Scheduler & Budget<br/>P0 / P1 / P2 队列 · Deadline Budget · Singleflight 去重"]
    Supervisor["Realtime Session Supervisor<br/>6 态机 · 低 RTT 直连握手 · 探活与静默假死检测 · 游标管理"]
    CloudMgr["Cloud Runtime Manager<br/>401 单飞续期 · 503 唤醒退避 · 额度/邀请态同步"]
  end

  subgraph L2["L2 · 统一传输承载体（Rust 原生）"]
    H2Pool["HTTPS/2 持久连接池（hyper + rustls + h2）<br/>切网精准驱逐 · 统一超时 · 分片上传"]
    IrohQuic["Iroh QUIC（自托管 P2P）<br/>Direct LAN/IPv4/IPv6 + Relay · 15s Keep-Alive · 350ms+1.5s 迁移"]
    WSChan["Realtime 长连接通道<br/>WS over TLS / Native QUIC Stream（复用收发信令）"]
    VoiceQuic["Voice Media v4<br/>QUIC Datagram + BiStream 回退 + Opus Jitter"]
    MediaProxy["按需本地 Media Proxy（仅服务 WebView / 系统播放器）"]
  end

  L4 <-->|"单一 FFI/JNI/NAPI 边界<br/>Command + Unified NetEvent Stream"| L3
  L1 -->|"网络/生命周期事件 & 同步签名回调"| L3
  Director <--> QoS
  Scheduler --> Director
  Supervisor <--> Director
  Supervisor <--> QoS
  CloudMgr --> Scheduler
  Scheduler --> H2Pool
  Scheduler --> IrohQuic
  Supervisor --> WSChan
  WSChan --> H2Pool
  WSChan --> IrohQuic
  IrohQuic --> VoiceQuic
  IrohQuic -.->|"仅媒体流按需启用"| MediaProxy
```

### 核心设计决策说明

1. **为什么硬件私钥留在平台层，通过 Signer Bridge 回调给 Rust？**
   - iOS Keychain（Secure Enclave / `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`）、Android Keystore、鸿蒙 HUKS 的私钥不应导出到跨平台内存。
   - Rust Core 构造规范化待签明文（`xopc-request-v1` / `xopc-realtime-connect-v1` / `xopc-device-refresh-v2`），通过同步/异步 FFI 回调交给平台层签名，平台返回 `base64url` 签名字符串。**既 100% 统一了签名构造逻辑（消除三端拼串差异），又保持最高硬件安全水位。**
2. **常规 API & WS 不再走本地 `127.0.0.1` HTTP/1.1 回环代理**
   - Rust Core 持有 `Iroh Endpoint` 与 `hyper/h2` 连接池：当选中 P2P 线路时，HTTP 请求与 Realtime 长连接直接复用 Iroh QUIC Stream；当选中 HTTPS/Tailscale/Cloud 线路时，直接走 `hyper + h2 + rustls` 连接池。
   - 彻底消除三端 `XopcLinkLoopback` 代理注册、防系统代理绕过、回环断连自愈等脆弱代码；仅在系统音视频播放器（`AVPlayer` / `ExoPlayer` / `AVPlayer(OHOS)`）或 `WebView` 需要消费本地 URL 时，按需按会话启动轻量只读 `MediaProxy`。

---

## 3. 核心子系统详细设计

### 3.1 Route Director（统一选路、竞速与健康评分）

统一管理 **Cloud 单线路** 与 **Self-Hosted 多线路（`p2p` / `tailscale` / `xopc-secure-link` / `custom-https`）**，WS 与 HTTP 共享同一份实时路由健康视图：

- **线路健康分（Route Health Score, 0 ~ 100）**：
  - 每次成功响应（HTTP 或 Realtime Pong）更新 EWMA RTT 并加分；超时、传输错误或探活失败按严重度扣分并记录短期熔断窗口（如连续 2 次失败熔断 15s，切网立即清除熔断）。
- **统一 Happy Eyeballs 阶梯并发竞速**：
  - 未 `pinnedRoute` 时，按 **P2P 优先 + 最优 HTTPS 备选** 组成竞速对。
  - 错峰延迟随 **网络环境 × 当前 QoS 档位** 动态调整：
    - Wi-Fi & Good：`1200 ms`
    - Cellular 或 Degraded：`600 ms`
    - Poor 或故障恢复（Failover）：`300 ms`
  - **统一覆盖范围**：不仅用于配对和 Realtime 重连，**所有 `GET` 及幂等安全 HTTP 请求**在主路超时或处于恢复态时同样走统一竞速，彻底修复 Android 串行 40s 卡死和 iOS 无 failover 的问题。
- **Make-Before-Break 自动升回 P2P**：
  - 切网后经 350ms 防抖（+ 1.5s QUIC 迁移跟进），若当前在 HTTPS 备选且未钉选路由，后台静默探测 P2P：仅当 `Wi-Fi` 或 P2P 实测为 `direct_lan / direct_ipv4 / direct_ipv6` 且 `RTT_p2p <= RTT_https * 1.2` 时才无感升回 P2P；切换完成后再平滑迁移新请求与长连接，不中断在飞流。

### 3.2 Network Quality Estimator（弱网 QoS 感知与全链路自适应）

持续从三类零额外开销的信号采样（滑动窗口 30 秒 / 最近 20 个样本）：
1. Realtime `ping/pong` 实测 RTT 与抖动（Jitter）；
2. HTTP 请求 TTFB、连接耗时与超时/传输失败率；
3. OS 接口状态（`offline / wifi / cellular / constrained(Low Data Mode)`）与 P2P 路径类型（`direct` vs `relay`）。

| QoS 档位 | 触发判定条件（满足任一降级，连续稳定 10s 升级） | 探活与心跳策略 | HTTP 并发与超时 | 媒体与业务自适应策略 |
|---|---|---|---|---|
| **Good** | EWMA RTT < 250ms 且超时率 < 2% | 前台 15s ping；快探活 3s；远程静默下限 2.5s | 总并发 8（P0/P1/P2 全放行）；常规超时 15s | 图片目标 2MB / 2048px；全量后台同步 |
| **Degraded** | RTT 250~800ms 或超时率 2%~10% | 前台 20s ping；快探活放宽至 5s（防误杀震荡） | 总并发 4（P2 限流至 1）；常规超时 20s | 图片目标 1MB / 1600px；合并/延迟非关键轮询 |
| **Poor（弱网）** | RTT > 800ms 或超时率 > 10% 或系统 Low Data Mode | 前台 25s ping；探活 8s 且容忍 1 次 miss；静默下限 4s | 总并发 2（**暂停 P2 后台同步，带宽全让给 P0/P1**）；交互 Deadline 15s | 图片自动降档至 **400KB / 1280px**；开启分片断点续传；UI 显示轻量弱网提示 |
| **Offline** | OS 持续 400ms 无网（非 loopback） | 停止探活与退避，挂起等待网络恢复 | 拦截非 loopback 请求，秒返 `NETWORK_OFFLINE` | 聊天消息直入 `ChatOutbox`，页面展示本地缓存 |

### 3.3 Priority Scheduler & End-to-End Request Budget（告别重试风暴）

为消除当前多层重试叠加问题，所有出站请求统一进入 Rust Core 调度器并强制绑定 **优先级 + 端到端总预算（Deadline）**：

- **三级优先级队列**：
  - **P0（交互关键，永不被低优先级阻塞）**：Realtime 握手/心跳/订阅、发消息（`inputs`）、中止生成（`abort`）、审批/澄清/密钥响应、语音控制信令、401 Token 刷新。
  - **P1（当前可见视图）**：当前会话历史增量同步（`syncToken`）、当前活跃 Run 状态、附件上传。
  - **P2（后台与次级）**：侧边栏会话列表刷新、Assistant 概览、模型/能力目录预热、头像/缩略图下载、日志上报。
- **端到端总预算（Request Budget）**：
  - 每一类请求在入口处设定唯一总 Deadline（例如 P0 交互 `12s`、P1 查询 `15s`、记忆整理 `90s`、大文件分片单块 `30s`）。
  - 底层禁止隐藏自动重试（关闭外层黑盒重试），所有重试（单线路瞬时重试、Happy Eyeballs 切备路、Cloud 503 唤醒）统一由 Scheduler 在剩余 Deadline 内分配配额：剩余预算不足时立即快速失败并回落到业务层（如入 Outbox），**绝不把 3 次 10s 超时叠加成 30~60s 假死**。
- **Singleflight 去重**：并发触发的同 profile 路由探测、401 Token 刷新、同会话历史刷新在调度层自动合并为单次网络请求。

### 3.4 Realtime Session Supervisor 与低 RTT 协议升级

#### A. Gateway 协议升级：握手从 6~8 RTT 压缩至 2~3 RTT

在 `packages/realtime-protocol`（保持 `protocolVersion: 2` 向下兼容扩展能力 `realtime.direct-auth.v1` + `realtime.chat-commands.v1`，或按版本门控升级为 `v3`）与 `src/gateway` 做三项关键瘦身：

1. **移动端免 Ticket 直连 WS 握手（省 1~2 RTT）**：
   - Web 浏览器保留现有的 `POST /api/realtime/tickets` 机制（因浏览器 WS API 无法自定义 Header）。
   - **移动端 WS Upgrade 直接携带鉴权 Header**：
     - 自托管：携带 `Authorization: Bearer <accessToken>` + `X-Xopc-Proof`（对 `CONNECT /api/realtime/v1/ws` 签名）+ Client Metadata Headers。
     - Cloud：携带 `Authorization: Bearer <accessToken>` + Client Metadata Headers。
   - 服务端在 WS Upgrade 阶段直接签发内存会话上下文，**省去 `POST /api/realtime/tickets` 往返**；且不再因“拿到 ticket 但 WS Upgrade 超时”导致下一次重试白废票据。
2. **单帧合并 `realtime.hello`（省 2~3 RTT）**：
   - 客户端在 `realtime.hello` 中一次性携带：
     - `subscriptions`（含每个 topic 的 `afterSeq`，彻底修复 iOS 空订阅重连问题）；
     - `endpoint` 签名载荷与 `providerCatalogHash`（仅当服务端返回 `catalogRequired: true` 时才补发完整 `provider.catalog.replace`，常态重连省去 1 次大 JSON 发送）；
     - `environment`（时区/语言）。
   - 服务端在 `realtime.ready` 中一次性返回：`serverTime`（用于自动校准本地时钟偏移，**常态重连不再前置 `POST /api/gateway-identity/challenge`**）、`endpoint.turnToken`、初始订阅确认结果与心跳参数。
3. **核心轻信令收敛到长连接通道（`realtime.chat-commands.v1`）**：
   - 新增 `realtime.command` / `realtime.command.ack` 帧类型，首批承载：
     - `chat.send`（纯文本或已上传附件引用的消息发送，带 `clientMessageId`）；
     - `chat.abort`（停止生成）；
     - `session.read`（已读回执）。
   - **弱网收益**：只要长连接存活，发消息和停止生成直接复用现有 TLS/QUIC 通道（**1 RTT 拿应用层 ACK**，无需重新建 HTTP 连接）；若长连接尚未就绪或发送超 2.5s 未收到 ACK，自动无缝回落到 HTTP + `ChatOutbox` 幂等投递（服务端按 `clientMessageId` 去重，零重复消息）。

#### B. 统一长连接状态机与探活策略

将三端现有的 6 态机（`available / offline / connecting(preparing/opening/synchronizing) / backoff / connected / blocked`）整体收进 Rust `Supervisor`：
- **保留全部已验证优秀的机制**：Equal Jitter 指数退避（稳定首断 125~250ms、前台封顶 15s、后台 300s、稳定 30s 清零）、Probe-Before-Reconnect、500ms 并发 `/api/health` 静默假死检测（health 失败绝不杀健康 WS）、OS 断网 400ms 防抖、握手切网 1500ms 宽限。
- **叠加 QoS 动态调参**：探活超时和静默判定下限直接消费 `NetworkQualityEstimator` 输出，消除弱网下的误杀震荡。

### 3.5 弱网媒体上传与聊天 Outbox 统一规范

1. **聊天附件与语音分片断点续传**：
   - 复用并泛化服务端已有的 Space 分片上传协议（offset + `Idempotency-Key`），新增统一接口 `POST /api/uploads/sessions`（创建上传会话）+ `PUT /api/uploads/:uploadId/chunks?offset=...`（分片大小为 `Good: 512KB / Degraded: 256KB / Poor: 128KB`）。
   - 弱网传到 70% 断网，恢复后仅续传剩余 30%，且允许在多线路间无损切换。
2. **三端统一的 Outbox 状态机**：
   - 消息状态严格统一为：`sending`（本地乐观上屏，≤ 2s）→ `queued`（弱网/断网排队，展示轻量排队图标而非刺眼报错）→ `acked`（服务端确认或 `input-receipts` 反查确认）→ `failed`（仅不可恢复业务错误或超出最大重试窗口，支持一键重试/放回草稿）。

---

## 4. Rust 共享核心 Crate 拆分与 FFI 边界

在现有 `native/xopc-link` workspace 下平滑扩展，复用已有的 iOS XCFramework、Android JNI `.so`、鸿蒙 NAPI `.so` 构建流水线：

```text
native/xopc-link/crates/
├── xopc-link-core/        # 保留并聚焦：Iroh QUIC P2P 隧道、打洞/Relay、服务端 daemon 能力
├── xopc-voice-media/      # 保留：Voice Protocol v4 QUIC-Opus + Jitter + EOU
├── xopc-net-core/         # [新增] 移动端统一网络大脑：
│   ├── director.rs        #   Route Director（选路 / Happy Eyeballs / 健康分 / 熔断）
│   ├── qos.rs             #   Network Quality Estimator（4 档 QoS 滑动窗口评估）
│   ├── scheduler.rs       #   P0/P1/P2 优先级调度、Deadline Budget、Singleflight
│   ├── http_client.rs     #   hyper + h2 + rustls 持久池 + 直接穿透 Iroh QUIC Stream
│   ├── realtime.rs        #   6 态 Supervisor、低 RTT 握手、探活/静默假死、游标与指令通道
│   ├── cloud.rs           #   Cloud 401 单飞刷新 + 503 唤醒退避 + 状态事件
│   ├── upload.rs          #   自适应分片断点续传客户端
│   └── signer.rs          #   平台硬件私钥签名器 trait（Signer Bridge）
└── xopc-link-mobile-ffi/  # 扩展导出：统一 C FFI / Android JNI / OHOS NAPI
```

### 精简后的跨端 FFI 接口（仅 7 组核心原语）

1. `net_runtime_start(config_json, signer_callback, event_callback) -> handle`
2. `net_set_active_profile(handle, profile_json)`（切 Cloud / 自托管主机 / 钉选线路）
3. `net_update_os_state(handle, { network_env, is_constrained, is_foreground, background_lease_expired })`
4. `net_request(handle, { req_id, priority, deadline_ms, method, path, headers, body, idempotency_key })`
5. `net_upload_file(handle, { upload_id, file_path, mime, target_endpoint, qos_hint })`
6. `net_realtime_subscribe / unsubscribe / send_command(handle, payload_json)`
7. `net_reprobe_routes / net_retry_now / net_close(handle)`

平台层只消费一个统一的事件流 `NetEvent`：
- `TransportStateChanged { phase, stage, quality, active_route, p2p_path, rtt_ms, retry_at_ms, blocked_reason }`
- `RealtimeEvent { topic, seq, payload }` / `RealtimeGap { topic }` / `RealtimeCommandAck { client_msg_id, status }`
- `CloudStatusChanged { waking, insufficient_credits, invite_required }`
- `UploadProgress { upload_id, sent_bytes, total_bytes }`

---

## 5. Legacy 代码全面盘点与清理清单

按照“**先清死代码与双轨状态，再退旧协议，最后整块替换三端重复网络栈**”的策略，列出明确到文件和符号的清理清单：

### 5.1 Phase 0 / 1 立即清理的死代码与旧状态双轨

| 平台 | 文件与位置 | Legacy / 冗余内容 | 清理方式 |
|---|---|---|---|
| **iOS** | [GatewayClient.swift](file:///Users/micjoyce/develop/github/xopc/apps/mobile-ios/XopcMobile/Core/Networking/GatewayClient.swift#L403-L420) | 未被任何地方调用的 `private func issueRealtimeTicket(clientID:)` | 直接删除 |
| **iOS** | [DeviceEndpointHost+Loops.swift](file:///Users/micjoyce/develop/github/xopc/apps/mobile-ios/XopcMobile/Core/Networking/DeviceEndpointHost+Loops.swift#L181) | `realtime.hello` 固定发送空 `"subscriptions": []`，重连后再单独补发订阅 | 改为内联当前订阅游标，删除重复的断线补订阅逻辑 |
| **iOS** | [ConnectionPolicies.swift](file:///Users/micjoyce/develop/github/xopc/apps/mobile-ios/XopcMobile/Core/Networking/ConnectionPolicies.swift#L3-L33) & [AssistantView+Lifecycle.swift](file:///Users/micjoyce/develop/github/xopc/apps/mobile-ios/XopcMobile/Features/Assistant/AssistantView+Lifecycle.swift#L719) | 遗留 3 态 `ChatConnectionPhase`（丢失 `connecting/backoff/blocked` 细节，与 6 态 `TransportPhase` 并存） | UI 全面收敛至 `TransportPhase` + `NetworkQuality`，删除 `ChatConnectionPhase` |
| **Android** | [ConnectionStateMachine.kt](file:///Users/micjoyce/develop/github/xopc/apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/ConnectionStateMachine.kt#L69-L75) & [RealtimeClient.kt](file:///Users/micjoyce/develop/github/xopc/apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/RealtimeClient.kt#L567) | `toLegacyStatus()` 与 `onState(String)` 字符串状态双轨回调 | 全量消费者迁移至 `TransportStateSnapshot`，删除 `toLegacyStatus` 与字符串状态通道 |
| **鸿蒙** | [realtimeClient.ets](file:///Users/micjoyce/develop/github/xopc/apps/mobile-harmony/entry/src/main/ets/service/realtimeClient.ets#L60-L219) | `state: string`、`legacyState?: string`、`onState` 双轨状态维护 | 全量消费者迁移至 `XopcTransportState`，删除 `legacyState` 与 `onState` |
| **鸿蒙** | [transport.ets](file:///Users/micjoyce/develop/github/xopc/apps/mobile-harmony/entry/src/main/ets/service/transport.ets#L119-L122) | 零散写在客户端层的“隧道 HTML 404 → 502”特判 | 统一收口到共享核心 `http_client.rs` 的网关错误规范化层 |

### 5.2 Phase 2 随协议升级清理的旧协议兼容分支

| 模块 | 文件与位置 | Legacy 协议分支 | 下线条件与清理方式 |
|---|---|---|---|
| **配对邀请 v4** | [GatewayPairing.swift](file:///Users/micjoyce/develop/github/xopc/apps/mobile-ios/XopcMobile/Core/Networking/GatewayPairing.swift#L104-L156)、[PairingProtocol.kt](file:///Users/micjoyce/develop/github/xopc/apps/mobile-android/app/src/main/java/ai/xopc/mobile/gateway/PairingProtocol.kt#L86-L115)、鸿蒙 `common/protocol.ets` | `version == 4` 旧配对链接解析分支 | 确认服务端已全部签发 `v5`（含可选 P2P 段）且过完升级窗口后，三端统一仅保留 `v5` |
| **移动端前置 Ticket 请求** | iOS `DeviceEndpointHost+Loops.swift`、Android `RealtimeClient.kt`、鸿蒙 `realtimeClient.ets` | 移动端重连前置 `POST /api/realtime/tickets` | 服务端上线 `realtime.direct-auth.v1` 后，移动端走直连鉴权，**仅 Gateway 保留 `/api/realtime/tickets` 给 Web 端使用** |
| **语音旧兼容路径** | 评估 `RealtimeVoiceModels` / `AssistantRepository.kt` 中 `legacyModel` 等旧语音字段 | 若服务端已完全切到 Voice v4，按需在同批次清理或标记隔离 | 确认线上最低支持 Gateway 版本后移除 |

### 5.3 Phase 3 / 4 随 `xopc-net-core` 落地整体退役的三端重复网络栈

当 `xopc-net-core` 在三端全量切流并稳定一个版本后，**整块删除**以下重复代码（预计净删减 5,000+ 行跨端重复维护代码）：

- **iOS**：
  - 删除 `ConnectionPolicies.swift`、`ConnectionProbeRunner.swift`、`ConnectionSupervisor.swift`、`DeviceEndpointHost+Connection.swift`、`DeviceEndpointHost+SupervisorLoop.swift`、`DeviceEndpointHost+Loops.swift`、`StaggeredRouteRace`（`GatewayPairing.swift` 内）、`XopcLinkLoopback`（常规请求回环逻辑）
  - `GatewayClient+Requests.swift` 精简为转发到 `XopcNetCore` 的薄壳
- **Android**：
  - 删除 `ConnectionStateMachine.kt`、`GatewayHttpClients`（常规 API 的 OkHttp 连接池与超时封装）、`GatewaySession.kt` 中的 `raceRoutesStaggered` / `RouteEvaluationGate` / `executeWithResilience` / `withLoopbackHealing`、`RealtimeClient.kt` 中的重连/探活/假死循环
- **鸿蒙**：
  - 删除 `common/realtimeProtocol.ets` 中的状态机/退避/探活计算、`service/transport.ets` 中的短连接 `XopcTransport`、`service/gatewaySession.ets` 中的 `raceStaggered` 与多线路回退循环、`service/realtimeClient.ets` 中的手写重连与静默假死定时器
- **三端统一瘦身**：
  - `XopcLinkTransport.swift` / `XopcLinkTransport.kt` / `xopcLinkTransport.ets` 合并为薄薄的 `XopcNetBridge`（仅做 OS 事件转发、Signer 回调、NetEvent 分发）。

---

## 6. 分阶段演进路线与风险控制

为避免“大爆炸重写”导致长期阻塞发版，按 5 个可独立验收、可灰度回滚的阶段推进：

```mermaid
flowchart LR
  P0["Phase 0 · 立即止血与清理<br/>(1周)<br/>清死代码/双轨状态<br/>补齐 iOS 超时与 hello 订阅<br/>补齐 Android HTTP 竞速"]
  --> P1["Phase 1 · Gateway 低 RTT 与指令协议<br/>(1~2周)<br/>WS 直连鉴权免 ticket<br/>hello 合并 catalogHash<br/>chat.send 走 WS + 分片上传"]
  --> P2["Phase 2 · Rust xopc-net-core 建设<br/>(3~4周)<br/>Director + QoS + Scheduler<br/>hyper/h2 + Iroh 直通<br/>Supervisor + Signer Bridge"]
  --> P3["Phase 3 · 三端灰度切流<br/>(2~3周)<br/>iOS → Android → 鸿蒙<br/>Feature Flag 开关 + 弱网压测"]
  --> P4["Phase 4 · Legacy 总清理<br/>(1周)<br/>移除旧三端网络栈与 v4 兼容<br/>固化跨端弱网仿真 CI"]
```

### 各阶段关键交付与验收门禁

1. **Phase 0（快速止血 + 第一批 Legacy 清理，1 周）**
   - 清理 `issueRealtimeTicket` 死代码与三端 `legacyState / toLegacyStatus / ChatConnectionPhase` 双轨状态。
   - **立等可取的弱网止血**：iOS 补齐默认 15s/30s 分层超时、自托管 401 refresh 与 `hello` 内联 `subscriptions`；Android `requestWithOrigin` 安全请求接入 `raceRoutesStaggered`。
2. **Phase 1（服务端协议瘦身，1~2 周）**
   - Gateway 实现 `realtime.direct-auth.v1`（WS Upgrade 直接验 `X-Xopc-Proof` / Bearer）、`realtime.ready` 返回 `serverTime`、`providerCatalogHash` 协商，以及 `realtime.chat-commands.v1`（`chat.send` / `chat.abort` / `ack`）。
   - 泛化分片断点续传接口供聊天附件/录音使用。
   - 全部按 capability 协商向下兼容旧客户端，不影响 Web 端与旧版 App。
3. **Phase 2（构建 `crates/xopc-net-core`，3~4 周）**
   - 在 Rust 层落地 `RouteDirector`、`NetworkQualityEstimator`、`PriorityScheduler`、`HttpClient(h2 + Iroh direct)`、`RealtimeSupervisor`、`CloudManager`、`ChunkUploader`。
   - **在 Rust 侧直接编写全覆盖弱网确定性仿真测试（Deterministic Simulation Tests）**：通过可控时钟 + 虚拟链路注入高 RTT（500ms/1500ms）、丢包（5%/20%）、黑洞（100% drop）、半开假死、频繁切网、Cloud 503 唤醒，一次性验证三端共同的网络大脑。
4. **Phase 3（三端薄壳接入与灰度切流，2~3 周）**
   - 按 `iOS → Android → 鸿蒙` 顺序接入 `XopcNetBridge`，保留编译期/配置期 Feature Flag `useUnifiedNetCore`，支持单端快速回退。
   - **解决鸿蒙短连接历史遗留**：鸿蒙切入 Rust `hyper/h2` 连接池后，弱网 HTTP 性能将迎来质变。
   - 三端同步接入 QoS 联动：图片压缩按 `Good/Degraded/Poor` 自动切换档位，弱网暂停 P2 后台同步，UI 接入统一 `TransportPhase + NetworkQuality`。
5. **Phase 4（彻底清理 Legacy 与固化质量门禁，1 周）**
   - 全量稳定后移除 Feature Flag 及 Section 5.3 所列三端旧网络栈、下线配对 `v4` 兼容分支。
   - 在真实设备矩阵（iOS Network Link Conditioner / Android Emulator & tc-netem / 鸿蒙真机）固化弱网 E2E 回归用例。

---

## 7. 关键风险与应对

| 风险点 | 应对措施 |
|---|---|
| **Rust 引入 `hyper/rustls/h2` 导致 App 包体积增长** | iOS/Android/鸿蒙已内嵌 `iroh + tokio + rustls`（Iroh 自身已带 `rustls` 与 `tokio`），新增 `hyper + h2 + tokio-tungstenite` 共享已有加密与异步运行时，预计单架构 `.so`/`.a` 增量仅 **~400KB–700KB**（strip + LTO 后）。 |
| **系统代理 / 企业 VPN / IPv6-only（App Store 审核要求）** | 平台层在网络变化时同步系统代理配置给 Rust Core（仅应用于非 P2P 的公网 HTTPS 线路）；`rustls` + 平台根证书校验器（`rustls-platform-verifier`）确保企业自签证书与 IPv6 NAT64 环境通过 App Store 审核。 |
| **鸿蒙 DNS 解析兼容性** | 复用现有 `native/xopc-link/crates/xopc-link-core/src/config/harmony_dns.rs` 的 OHOS 专用 DNS 解析桥接，避免 Rust 在鸿蒙沙箱内直读 `/etc/resolv.conf` 失败。 |
| **Gateway 与移动端版本灰度期间的兼容性** | 所有新协议特性通过 `realtime.capabilities` 协商（如服务端未声明 `realtime.direct-auth.v1`，Rust Core 自动降级走传统 ticket 路径；未声明 `realtime.chat-commands.v1`，`chat.send` 自动走 HTTP）。 |
