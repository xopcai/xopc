# RFC: Voice SOTA v4 架构设计与实时协议规范

> **状态**：Approved（已拍板，Step 0 + M1 推进中） · 2026-12-27  
> **适用范围**：Gateway (`src/voice/realtime/`) · Protocol (`packages/realtime-protocol/`) · P2P/Media Engine (`native/xopc-link/`) · Web/Electron (`web/`) · iOS (`apps/mobile-ios/`) · Android (`apps/mobile-android/`) · HarmonyOS (`apps/mobile-harmony/`)  
> **前置基线**：[Realtime Voice Protocol v3](../realtime-voice-websocket-protocol.md) · [`xopc-link` P2P 传输层方案](./xopc-link-p2p-transport-2026-12-07.md) · [Voice Latency Baseline](../ada-voice-latency-20261107.md)

---

## 1. 背景、问题与 SOTA 量化目标

### 1.1 当前 v3 架构的 5 个结构性瓶颈

完成 v3 三端对齐与 legacy 清理后，xopc 语音通话已达到“稳定可用”基线，但距离 **ChatGPT Advanced Voice / Gemini Live / 豆包实时语音 / LiveKit Voice Agents** 的 SOTA 体感仍有 5 个结构性差距：

| 维度 | 当前 v3 现状 | 对体验的直接伤害 |
| :--- | :--- | :--- |
| **媒体传输与编码** | 全端强制 `websocket-pcm`（`pcm_s16le` 无压缩，双向 ~700 kbps）承载于 TCP | 4G/5G 弱网、VPN、FRP 隧道下存在严重 TCP 队头阻塞，丢包即卡顿或快进；移动流量开销过大 |
| **全双工打断（Barge-in）** | 非 Boson 路线依赖文本回声比对，需等用户说完 + VAD 静默 + ASR 终稿才停播（`omniEngine.ts`）；Boson 侧仍运行服务端 `PcmPlaybackEcho` | 用户插话后 AI 仍继续自说自话 1.5–2.0 s，“对讲机感”强 |
| **断句与附和（EOU）** | `TurnCoordinator` 仅运行正则 `heuristicTurnPolicy`；未接入语义 EOU 与 Backchannel | 用户停顿思考被抢话；说“嗯/对/继续”被误当成新提问打断回答 |
| **会话连续性与建连** | 一次性 ticket（`resumable: false`），切网即断话重拨；非 Boson 串行加载上下文；`playback.drain()` 阻塞下一轮；1 Hz 轮询上下文动辄触发致命 `CONTEXT_CHANGED` | 切 Wi-Fi/5G 丢当前轮次；轮间停顿偏长；后台记忆微更新误挂电话 |
| **原生集成 & Agentic 流程** | 缺 iOS CallKit / Android `core-telecom` / 鸿蒙 OHAudio；审批依赖四端 3 s HTTP 轮询 + `agentBroker` 20 ms SQLite 轮询；通话中看不到 Agent 产物卡片 | 锁屏/蓝牙键/来电保持体验不及原生电话；边打电话边驱动 Agent 干活割裂 |

### 1.2 SOTA 量化验收红线（SLA）

所有 M1–M4 的架构决策与参数调优必须受以下 6 项量化指标约束（由 Step 0 评测基线持续回归）：

| 指标 | 定义 | SOTA 目标 | 当前基线（估算） |
| :--- | :--- | :--- | :--- |
| **TTFA（首字音频延迟）** | 用户说话结束（EOU）→ 客户端播放出首帧回复音频 | **P50 < 500 ms · P95 < 900 ms** | 900–1,800 ms |
| **Barge-in 停播延迟** | 用户开口（硬件 AEC 场景）→ 扬声器完成淡出静音 | **< 150 ms**（含 15 ms 淡出） | 1,500–2,000 ms（非 Boson） |
| **弱网卡顿率（Underrun）** | 模拟 3% 丢包 + 80 ms 抖动连续通话 10 分钟 | **< 0.1 次 / 分钟** | 高频爆音/断流 |
| **切网续话耗时** | Wi-Fi ↔ 5G 切换至恢复双向语音且不丢当前上下文 | **< 1.5 s（零挂断弹窗）** | 强制断线重拨（3–6 s+） |
| **外放回声误打断率** | 手机外放 70% 音量连续播报 30 分钟 | **< 1%** | 依赖路由而异 |
| **审批/产物卡片直推延迟** | Agent 发起审批/澄清 → 端上弹卡 | **< 150 ms（零轮询）** | 1,500–3,000 ms（3 s 轮询） |

### 1.3 Non-Goals（明确不做的事）

1. **不在 Node.js Gateway 引入 C++ `libwebrtc` 原生 addon**：保持 xopc `pnpm install` / Electron 打包零 node-gyp 编译负担。
2. **不在三端移动端各自重复实现 Opus / Jitter Buffer / PLC**：统一沉淀到已有跨端 Rust 库 `native/xopc-link`。
3. **不做永久双协议共存**：v4 四端切换验收后，在一个发布周期内彻底删除 v3 协议与 `websocket-pcm` 主路径代码。
4. **不弱化隐私与安全边界**：显式隐私遗忘（`history-forgotten`）、会话重置（`session-reset`）与设备撤销仍立即强制断连；高风险工具审批不得被环境人声静默放行。

---

## 2. 终态总体架构

### 2.1 分层拓扑图

核心思路：**控制面与媒体面分离，媒体 DSP 下沉至 Rust `xopc-link`，语义决策与会话状态收敛在 Gateway。**

```mermaid
flowchart TB
  subgraph Clients["客户端 (Web/Electron · iOS · Android · HarmonyOS)"]
    direction LR
    subgraph Mobile["移动端 (iOS / Android / HarmonyOS)"]
      MAudio["系统低延迟音频 IO + 硬件 AEC<br/>iOS: AVAudioEngine VoiceProcessing + CallKit<br/>Android: AudioRecord/Track AEC + core-telecom<br/>HarmonyOS: OHAudio C++ + AVSession"]
      MFFI["xopc-link-mobile-ffi (Rust)<br/>xopc-voice-media (Opus + Jitter + PLC)<br/>Iroh QUIC Datagram (ALPN: xopc/voice/media/4)"]
      MAudio <-->|"20ms PCM16 (进程内零拷贝/直调)"| MFFI
    end
    subgraph Web["Web / Electron"]
      WAudio["AudioWorklet (抗混叠 FIR 重采样)<br/>+ setSinkId + 原生 RTCPeerConnection (AEC3/NetEQ)"]
    end
    CtrlClient["统一控制面客户端 (Voice Protocol v4)<br/>WSS /api/voice/realtime/v4/ws<br/>(session.resume · 审批/产物直推 · 多模态附件)"]
  end

  subgraph LocalHost["用户本机 / 托管主机"]
    subgraph LinkDaemon["xopc-link-daemon (Rust Sidecar)"]
      QUICMedia["Iroh QUIC Datagram Handler<br/>ALPN: xopc/voice/media/4<br/>AllowedPeers + sessionToken 门禁"]
      WebRTCEngine["str0m 纯 Rust WebRTC 端点<br/>(ICE/DTLS/SRTP + Opus + 未来 Video 轨)"]
      MediaCore["xopc-voice-media (Rust)<br/>Opus 解码/编码 · Jitter Buffer · PLC · 遥测"]
      QUICMedia <--> MediaCore
      WebRTCEngine <--> MediaCore
    end

    subgraph Gateway["xopc Gateway (Node.js)"]
      V4Ctrl["VoiceRuntime v4<br/>30s 会话保活池 · session.resume<br/>事件驱动 session.update 热更新"]
      Duplex["Unified Full-Duplex OmniEngine<br/>硬件 AEC 即时打断 · 流水线预生成"]
      EOU["SemanticTurnPolicy<br/>本地 ONNX EOU + Backchannel<br/>(120ms 超时降级启发式)"]
      AgentEvt["零轮询 Agent Event Bridge<br/>内存订阅审批/澄清/产物直推"]
      V4Ctrl <--> Duplex
      Duplex <--> EOU
      V4Ctrl <--> AgentEvt
    end

    MediaCore <-->|"本地 Unix Socket / Named Pipe<br/>XOP4 Framed PCM/Opus 桥接"| Duplex
    V4Ctrl <-->|"现有 JSON-Lines Admin IPC"| LinkDaemon
  end

  subgraph Upstream["上游模型 (Boson/Higgs · Qwen/Alibaba Omni · xopc-cloud)"]
    Omni["Realtime Omni WS"]
  end

  MFFI <== "优先: QUIC Datagram + Opus (24-32 kbps)<br/>兜底: WSS websocket-opus" ==> QUICMedia
  WAudio <== "优先: WebRTC SRTP + Opus (str0m)<br/>兜底: WSS websocket-opus" ==> WebRTCEngine
  CtrlClient <-->|"TLS/QUIC BiStream"| V4Ctrl
  Duplex <-->|"Upstream WS (PCM / Opus)"| Omni
```

### 2.2 为什么这套拓扑最契合 xopc？

1. **零新增重量级原生依赖**：`native/xopc-link` 已经具备 iOS/Android/HarmonyOS/macOS/Linux/Windows 完整交叉编译与签名发布流水线（见 `native/xopc-link/scripts/build-mobile.sh`），在其上增加 `xopc-voice-media` crate 和 `str0m`（纯 Rust，无 OpenSSL/C++ 依赖）不会破坏任何现有构建链路。
2. **移动端直接吃满 Iroh QUIC 红利**：Iroh 原生支持 LAN 直连（< 2 ms）、IPv6 直连、NAT 打洞、Relay 兜底与 **QUIC Connection Migration（Wi-Fi ↔ 5G 不断连）**，叠加 Unreliable Datagram 彻底消除 TCP 队头阻塞。
3. **Web 端天然拿到 AEC3 + NetEQ + 视频通道**：浏览器走 `str0m` WebRTC（本地局域网/直连秒通），FRP 公网 TCP-only 环境下无感回退 `websocket-opus`。
4. **控制面与媒体面生命周期解耦**：媒体链路瞬断或路径切换（如 Direct → Relay）不触发控制面重拨；控制面短断（< 30 s）通过 `session.resume` 复用原会话。

---

## 3. Voice Protocol v4 完整规范与 Schema

v4 协议的唯一事实源位于 [packages/realtime-protocol/src/voice.ts](xopc://workspace/file?path=packages/realtime-protocol/src/voice.ts) 与 [packages/realtime-protocol/src/voice-audio.ts](xopc://workspace/file?path=packages/realtime-protocol/src/voice-audio.ts)（实施时拆分为 `voice-v4.ts` / `voice-frame-v4.ts`，下线 v3 后收敛）。

### 3.1 协议常量与端点

| 项目 | v4 定义 |
| :--- | :--- |
| `VOICE_REALTIME_PROTOCOL_VERSION` | `4`（过渡期 Gateway 同时挂载 v3 与 v4） |
| 控制面 WebSocket 路径 | `/api/voice/realtime/v4/ws`（代理路径 `/api/realtime/v1/ws?transport=voice-v4`） |
| 创建 / 预检 / 取消端点 | `POST /api/voice/realtime/sessions` · `/preflight` · `/sessions/cancel` |
| 媒体传输枚举 | `'quic-opus' \| 'webrtc-opus' \| 'websocket-opus' \| 'websocket-pcm'` |
| 音频编码枚举 | `'opus' \| 'pcm_s16le'` |
| 默认会话保活窗（断连可恢复） | `30_000 ms`（`resumeGraceMs`） |

### 3.2 REST 协商 Schema（Zod v4）

```ts
export const VOICE_PROTOCOL_V4 = 4 as const;

export const voiceMediaTransportSchema = z.enum([
  'quic-opus',       // 移动端首选：xopc-link Iroh QUIC Unreliable Datagram + Opus
  'webrtc-opus',     // Web/Electron 首选：str0m WebRTC SRTP + Opus (+ 可选 Video)
  'websocket-opus',  // 通用公网/FRP/代理兜底：WSS Binary XOP4 + Opus
  'websocket-pcm',   // 仅用于内部测试或 dictation 极简路径
]);

export const voiceAudioCodecSchema = z.enum(['opus', 'pcm_s16le']);

export const voiceClientCapabilitiesSchema = z.strictObject({
  /** 端侧是否已启用真实硬件/系统级回声消除（iOS VoiceProcessing / Android AEC / Web AEC3） */
  hardwareAec: z.boolean(),
  /** 客户端是否支持本地即时淡出打断（15ms ramp） */
  localBargeInFade: z.boolean().default(true),
  /** 客户端是否支持通话中接收/展示结构化审批与 Agent 产物卡片 */
  richCards: z.boolean().default(true),
  /** 客户端是否支持通话中上传图片或开启视频帧 */
  multimodalInput: z.enum(['none', 'snapshot', 'live_video']).default('none'),
  /** 可选：客户端平台标识，仅用于遥测聚合与端侧参数微调 */
  platform: z.enum(['web', 'electron', 'ios', 'android', 'harmonyos']).optional(),
});

export const createVoiceSessionRequestV4Schema = z.strictObject({
  purpose: voicePurposeSchema, // 'dictation' | 'conversation'
  testHiggsVoice: higgsVoiceSchema.optional(),
  conversationId: z.string().min(1).max(512).optional(),
  language: z.enum(['auto', 'zh', 'en']).optional(),
  supportedProtocolVersions: z.array(z.union([z.literal(3), z.literal(4)])).min(1).max(2),
  /** 按客户端优先级排序，服务端按拓扑与能力选择首个可用项 */
  mediaPreferences: z.array(voiceMediaTransportSchema).min(1).max(4),
  clientCapabilities: voiceClientCapabilitiesSchema.optional(),
});
```

**响应体 `createVoiceSessionResponseV4Schema`（关键新增字段）：**

```ts
export const negotiatedMediaV4Schema = z.strictObject({
  transport: voiceMediaTransportSchema,
  codec: voiceAudioCodecSchema,
  frameDurationMs: z.literal(20),
  /** Opus 协商参数（codec === 'opus' 时必填） */
  opus: z.strictObject({
    sampleRate: z.union([z.literal(16_000), z.literal(24_000), z.literal(48_000)]),
    channels: z.literal(1),
    uplinkBitrateBps: z.number().int().min(12_000).max(64_000),   // 默认 24_000
    downlinkBitrateBps: z.number().int().min(16_000).max(64_000), // 默认 32_000
    dtx: z.boolean(),                                             // 默认 true
    inbandFec: z.boolean(),                                       // 默认 true
  }).optional(),
  /** transport === 'quic-opus' 时下发，绑定到当前 xopc-link 连接与会话 */
  quicMedia: z.strictObject({
    alpn: z.literal('xopc/voice/media/4'),
    mediaToken: z.string().min(32).max(256), // 32B 随机口令，防跨会话注入
    maxDatagramBytes: z.number().int().min(512).max(1_200),
  }).optional(),
  /** transport === 'webrtc-opus' 时下发 ICE 配置；SDP 通过控制面 WS 交换 */
  webrtc: z.strictObject({
    iceServers: z.array(z.strictObject({
      urls: z.array(z.string().min(1).max(256)).min(1),
      username: z.string().optional(),
      credential: z.string().optional(),
    })).max(8),
    offerRequired: z.boolean(),
  }).optional(),
});

export const createVoiceSessionResponseV4Schema = z.strictObject({
  sessionId: idSchema,
  ticket: z.string().min(32).max(512),
  ticketExpiresAt: z.iso.datetime(),
  /** 仅用于同会话断连 30s 内无缝续传；永不落盘、仅存客户端内存 */
  resumeToken: z.string().min(32).max(512),
  resumeGraceMs: z.number().int().min(5_000).max(60_000),
  websocketPath: z.literal('/api/voice/realtime/v4/ws'),
  protocolVersion: z.literal(4),
  connectionEpoch: z.number().int().positive(),
  purpose: voicePurposeSchema,
  inputMode: z.enum(['server_vad', 'hybrid_eou']),
  bargeIn: z.strictObject({
    enabled: z.boolean(),
    mode: z.enum(['acoustic_instant', 'transcript_guarded']),
    localFadeMs: z.number().int().min(0).max(100),
  }),
  inputFormat: voicePcmFormatSchema,
  media: negotiatedMediaV4Schema,
  limits: z.strictObject({
    maxBinaryFrameBytes: z.literal(VOICE_REALTIME_MAX_BINARY_FRAME_BYTES),
    maxSessionMs: z.number().int().positive(),
    idleTimeoutMs: z.number().int().positive(),
  }),
  route: voiceRouteSchema,
});
```

### 3.3 控制面 JSON 事件（v4 增量与变更）

所有控制帧保持 v3 严格信封（`protocolVersion: 4`, `messageId/eventId`, `seq`, `sentAt`, `sessionId`）。

#### 客户端 → 服务端（Client Messages）

| `type` | Payload 核心字段 | 语义 |
| :--- | :--- | :--- |
| `session.start` | `{ sessionId, ticket, clientCapabilities }` | 首次建连认证，声明端侧能力 |
| `session.resume` | `{ sessionId, resumeToken, lastServerSeq, activeResponseId?, playedDurationMs? }` | **新增**：断连 30 s 内无缝续传；服务端补发遗漏控制事件并更新 `connectionEpoch` |
| `media.webrtc.signal` | `{ kind: 'offer' \| 'answer' \| 'candidate', sdp?, candidate? }` | **新增**：`webrtc-opus` 模式的 SDP / Trickle ICE 信令交换 |
| `media.transport.fallback` | `{ from, to: 'websocket-opus', reason }` | **新增**：QUIC Datagram / WebRTC 建连超时（> 2.5 s）时无缝原地切回 `websocket-opus`，不挂断通话 |
| `barge_in.local` | `{ responseId, playedDurationMs, detectedAtMs, peakRms }` | **新增**：端侧硬件 AEC 确认近讲说话，本地已淡出静音，通知服务端立即 `response.cancel` + `truncate` |
| `approval.decision` | `{ requestId, decision: 'approve' \| 'reject', source: 'tap' \| 'voice', spokenUtteranceId? }` | **新增**：零延迟回传审批/澄清决策（支持 UI 点击或语音确认） |
| `input.multimodal_attachment` | `{ attachmentId, mimeType, kind: 'image' \| 'screen', urlOrBase64Ref, caption? }` | **新增**：通话中传图 / 截屏注入当前对话上下文 |
| `session.metrics_batch` | `{ samples: Array<{ name, valueMs?, count?, responseId?, pathKind? }> }` | **新增**：每 5 s 或轮次结束批量上报端侧遥测（TTFA / Barge-in / Jitter / Underrun / PLC 率） |
| `input.mute` / `input.commit` / `response.stop_playback` / `response.audio.played` / `task.cancel` / `session.ping` / `session.stop` | 同 v3 | 保留并沿用现有语义 |

#### 服务端 → 客户端（Server Events）

| `type` | Payload 核心字段 | 语义 |
| :--- | :--- | :--- |
| `session.ready` | 同 v3 + `{ resumeGraceMs, bargeIn, media }` | 首次建连就绪 |
| `session.resumed` | `{ connectionEpoch, replayedEventCount, activeResponseId?, media }` | **新增**：续传成功；服务端已补发断网期间丢失的控制事件（`task.*` / `approval.*` / `response.text.*`） |
| `session.context_updated` | `{ reason: 'memory' \| 'persona' \| 'shared_chat', revision }` | **新增**：通过 `session.update` 完成无感热更新（不再发致命 `CONTEXT_CHANGED` 挂断） |
| `media.webrtc.signal` | `{ kind: 'offer' \| 'answer' \| 'candidate', sdp?, candidate? }` | **新增**：`str0m` 回传 Answer / ICE Candidate |
| `media.quality` | `{ rttMs, jitterMs, packetLossPct, plcRatePct, pathKind, level: 'good' \| 'fair' \| 'poor' }` | **新增**：每 2 s 推送权威端到端媒体质量，直接驱动四端网络指示灯 |
| `approval.requested` | `{ requestId, taskId?, kind: 'approval' \| 'input', title, summary, operation, target?, impact?, riskLevel: 'low' \| 'medium' \| 'high', allowVoiceConfirm, choices?, expiresAt? }` | **新增**：**零延迟直推**（不再等 Omni 说完，淘汰 3 s HTTP 轮询与裸 `actionId`） |
| `approval.resolved` | `{ requestId, status: 'approved' \| 'rejected' \| 'expired' }` | **新增**：多端/语音审批后即时同步关闭卡片 |
| `agent.artifact` | `{ taskId, artifactId, kind: 'card' \| 'table' \| 'code' \| 'file' \| 'link' \| 'summary', title, preview, openUri? }` | **新增**：后台 Agent 产生的结构化产物实时推入通话抽屉 |
| 其余 `input.*` / `turn.*` / `response.*` / `task.*` / `session.*` | 同 v3 | 保留；`response.audio.started` 增加 `codec` 与 `opus` 元数据 |

### 3.4 `XOP4` 二进制媒体帧格式（兼容 QUIC Datagram 与 WebSocket Binary）

为同时适配 QUIC Datagram（安全 MTU ≤ 1,200 B）与 WebSocket Binary，v4 将固定头从 `XOP3` 的 32 B 精简到 **24 B**，并用紧凑数值型 `streamId`（u32，由控制面在 `response.created` / `utterance` 映射）替代每帧重复携带最长 160 B 的 UTF-8 UUID，每帧节省最高 **168 B** 开销：

| Offset | Bytes | 类型 | 字段 | 说明 |
| ---: | ---: | :--- | :--- | :--- |
| 0 | 4 | `u32 BE` | `magic` | `0x584f5034` (`"XOP4"`) |
| 4 | 1 | `u8` | `version` | `4` |
| 5 | 1 | `u8` | `kind` | `1` = Uplink Audio · `2` = Downlink Audio · `3` = Uplink Keepalive/Probe · `4` = Downlink Feedback |
| 6 | 1 | `u8` | `codec` | `1` = `pcm_s16le` · `2` = `opus` |
| 7 | 1 | `u8` | `flags` | bit0: `START` · bit1: `END` · bit2: `DTX`（静音帧） · bit3: `HAS_FEC` · bit4: `BARGE_IN_MARKER` |
| 8 | 2 | `u16 BE` | `connectionEpoch` | 会话连接纪元（防旧连接乱序帧回灌） |
| 10 | 2 | `u16 BE` | `durationMs` | 固定 `20`（ms） |
| 12 | 4 | `u32 BE` | `streamId` | 上行=`utteranceSeq`，下行=`responseSeq`（控制面映射至 UUID） |
| 16 | 4 | `u32 BE` | `seq` | 方向内严格单调递增包序号（用于 Jitter Buffer 排序、丢包检测与 PLC） |
| 20 | 4 | `u32 BE` | `timestampMs` | 相对会话启动的单调媒体时间戳（ms，溢出周期 49.7 天） |
| 24 | variable | `bytes` | `payload` | Opus 帧（约 60–90 B @ 24–32 kbps）或 PCM16 帧（640 B / 960 B） |

> **带宽对比（20 ms 帧，每秒 50 帧）**：
> - `XOP3 + PCM16`：下行 `(32 + 36 + 960) × 50 ≈ 51.4 KB/s (411 kbps)`，上行 `≈ 35.4 KB/s (283 kbps)`，双向合计 **~694 kbps**。
> - `XOP4 + Opus (DTX)`：说话时下行 `(24 + 80) × 50 ≈ 5.2 KB/s (41 kbps)`，静音时 DTX 仅 **~1.5 kbps**，双向均值 **< 35 kbps（降低 ~20×）**，单包总长 **~104 B**，远低于 QUIC 1,200 B MTU，永不分片。

---

## 4. `xopc-link` 统一媒体引擎接口设计

在 [native/xopc-link/Cargo.toml](xopc://workspace/file?path=native/xopc-link/Cargo.toml) 工作空间下新增 **`crates/xopc-voice-media`**，并向 `xopc-link-core`、`xopc-link-daemon`、`xopc-link-mobile-ffi` 暴露清晰接口。

### 4.1 新 Crate：`crates/xopc-voice-media`

**职责（纯 Rust + `audiopus` / `opusic-sys` 静态链接，零运行时动态库依赖）：**
1. **Opus 编解码器（`OpusAudioPipeline`）**：
   - 预设 `Application::Voip`，开启 `DTX`、`InbandFEC`、`PacketLossPerc` 动态自适应（根据对端反馈自动在 0%–20% 间调整 FEC 冗余度）。
   - 支持 16 kHz / 24 kHz / 48 kHz 高质量低通抗混叠重采样（`rubato` 或定点 sinc）。
2. **自适应抗抖动缓冲（`AdaptiveJitterBuffer`，NetEQ 精简思路）**：
   - 动态维护网络抖动估计 `J_est`（RFC 3550 EWMA），目标缓冲深度在 **`20 ms ~ 160 ms`** 自动伸缩：
     - 局域网（`rtt < 10 ms, jitter < 5 ms`）：自动收紧到 **20–40 ms**，极致低延迟；
     - 蜂窝弱网（`jitter = 60 ms, loss = 3%`）：平滑扩张到 **100–140 ms**，消灭爆音。
   - **丢包隐藏（PLC）与 FEC 恢复**：收到 `seq = N+1` 时若缺失 `N`，优先用 `N+1` 包内的 Opus In-Band FEC 恢复 `N`；若连续丢包，调用 Opus 原生 `decode_plc()` 生成平滑过渡帧，最多连续 5 帧（100 ms）后平滑衰减至静音。
   - **平滑变速（Time-Scaling）**：缓冲积压超过目标深度 60 ms 时，通过 WSOLA 微加速 5%–8% 追赶，避免硬丢帧导致的“咔哒”声。
3. **本地即时淡出（`fade_out_and_flush(15ms)`）**：Barge-in 触发时在 15 ms（360 样本 @ 24 kHz）内线性/余弦衰减到 0 并清空播放队列，彻底杜绝爆音，同时精确返回实际已消费的 `played_duration_ms`。

### 4.2 新 ALPN 与 QUIC Datagram 路由（`xopc-link-core`）

在 [native/xopc-link/crates/xopc-link-core/src/protocol.rs](xopc://workspace/file?path=native/xopc-link/crates/xopc-link-core/src/protocol.rs) 中新增：

```rust
/// Unreliable QUIC Datagram + BiStream media transport for Voice Protocol v4.
pub const ALPN_VOICE_MEDIA_V4: &[u8] = b"xopc/voice/media/4";
```

**安全与多路绑定流程：**
1. 移动端已与桌面端建立通过 `AllowedPeers` 白名单校验的 Iroh QUIC 连接。
2. 客户端拿到 `POST /api/voice/realtime/sessions` 下发的 `quicMedia.mediaToken` 后，在 `ALPN_VOICE_MEDIA_V4` 上打开一条轻量控制 `BiStream`，发送 `{ sessionId, mediaToken }`（常量时间比对，校验失败立即关闭）。
3. 鉴权通过后，双端直接通过同一 QUIC 连接的 **`send_datagram()` / `read_datagram()`** 收发带 4 B `sessionTag` 前缀的 `XOP4` Opus 帧。
4. 若某条路径（如极端 Relay 节点）不支持 Datagram（`max_datagram_size() == None`），`xopc-link-core` 自动降级到该连接的单个 `UniStream` 或通知上层回退 `websocket-opus`，整个过程对 UI 透明。

### 4.3 `xopc-link-daemon` 扩展（本地桥接 + `str0m` WebRTC）

在 [native/xopc-link/crates/xopc-link-daemon/src/main.rs](xopc://workspace/file?path=native/xopc-link/crates/xopc-link-daemon/src/main.rs) 的 `AdminCommand` 中新增 4 条命令（沿用现有 JSON-Lines stdin/stdout IPC）：

```rust
#[serde(tag = "cmd", rename_all = "snake_case")]
enum AdminCommand {
    // ... 既有命令保持不动 ...
    VoiceOpenSession {
        session_id: String,
        media_token: String,
        mode: VoiceDaemonMediaMode, // QuicOpus | WebRtcOpus
        ipc_socket_path: PathBuf,   // Gateway 监听的 Unix Socket / Named Pipe
        opus_config: OpusConfig,
    },
    VoiceWebRtcSignal {
        session_id: String,
        signal: WebRtcSignalPayload, // Offer / Answer / IceCandidate
    },
    VoiceCloseSession {
        session_id: String,
    },
    VoiceSessionStats {
        session_id: String,
    },
}
```

- **Gateway ↔ `xopc-link-daemon` 本地媒体桥**：每场通话在临时目录（`0600` 权限）建一条 Unix Domain Socket（Windows 用 Named Pipe），直传解码后的 20 ms 帧（若上游模型支持 Opus 则直透 Opus，避免二次转码），单机 loopback 延迟 **< 0.3 ms**。
- **`str0m` WebRTC 端点（面向 Web / Electron）**：
  - `str0m` 是纯 Rust、Sans-I/O 设计的 WebRTC 引擎（仅依赖 RustCrypto/ring，零 C++ 绑定），绑定本机随机 UDP 端口（局域网/本机直连无需 TURN，公网自动走可配 STUN/TURN，失败 2.5 s 内自动回退 `websocket-opus`）。
  - 同一 `PeerConnection` 预留 `video` transceiver（默认 `inactive`），M4 开启摄像头/屏幕共享时通过 SDP renegotiation 即刻激活。

### 4.4 `xopc-link-mobile-ffi` C-ABI 接口规范（三端共享）

在 [native/xopc-link/crates/xopc-link-mobile-ffi/src/lib.rs](xopc://workspace/file?path=native/xopc-link/crates/xopc-link-mobile-ffi/src/lib.rs) 中新增语音会话句柄（沿用现有 `HANDLES` 不透明指针安全模式，防悬空与 panic 跨 FFI）：

```c
// 打开一个语音媒体会话（底层绑定到已有 XopcLinkHandle 的 QUIC 连接）
// config_json: { peerEndpointId, sessionId, mediaToken, connectionEpoch, sampleRateIn, sampleRateOut, opus }
XopcVoiceHandle* xopc_voice_open(
    XopcLinkHandle* link_handle,
    const char* config_json,
    char** out_error_json
);

// 采集线程推入 20ms PCM16 (little-endian) 麦克风帧 -> 内部重采样+Opus编码+QUIC Datagram发送
// 返回值：0=ok, 1=dtx_suppressed, <0=error
int32_t xopc_voice_push_capture_pcm(
    XopcVoiceHandle* voice_handle,
    uint32_t stream_id,
    const int16_t* pcm_samples,
    size_t sample_count,
    uint8_t flags,
    uint32_t timestamp_ms
);

// 播放线程每 20ms 拉取下一帧待播 PCM16（内部执行 Jitter Buffer 排序 + FEC + PLC + 软限幅）
// out_state: 0=silence, 1=audio, 2=plc_concealed, 3=fading_out
int32_t xopc_voice_poll_playback_pcm(
    XopcVoiceHandle* voice_handle,
    int16_t* out_pcm_buffer,
    size_t expected_samples,
    uint32_t* out_stream_id,
    uint32_t* out_played_ms,
    uint8_t* out_state
);

// 客户端检测到硬件 AEC 近讲打断：立即 15ms 淡出并清空队列，返回精确已播毫秒数
uint32_t xopc_voice_barge_in_fade(
    XopcVoiceHandle* voice_handle,
    uint32_t stream_id,
    uint16_t fade_ms
);

// 续传 / 切换 connectionEpoch 时原地更新，不销毁音频管线
int32_t xopc_voice_update_epoch(
    XopcVoiceHandle* voice_handle,
    uint16_t new_connection_epoch
);

// 拉取实时统计 JSON（rttMs, jitterMs, lossPct, plcRatePct, targetJitterMs, underrunCount, pathKind）
char* xopc_voice_get_stats_json(XopcVoiceHandle* voice_handle);

// 关闭并释放句柄
void xopc_voice_close(XopcVoiceHandle* voice_handle);
```

- **iOS**：Swift 直接调用 C-ABI，在 `AVAudioEngine` render callback / input tap 零堆分配调用 `push_capture_pcm` / `poll_playback_pcm`。
- **Android**：`android.rs` 封装 JNI `DirectByteBuffer` 版本（零数组拷贝），由 `AudioRecord` / `AudioTrack` 高优先级线程直调。
- **HarmonyOS**：M3 阶段由鸿蒙 Native C++ `OHAudio` 回调**直接静态/动态链接调 C-ABI**，彻底绕过 ArkTS 线程调度与序列化拷贝。

---

## 5. 全双工内核与语义 EOU 方案

### 5.1 硬件 AEC 驱动的统一打断状态机

将 [src/voice/realtime/omniEngine.ts](xopc://workspace/file?path=src/voice/realtime/omniEngine.ts) 中割裂的 `higgs` / 非 `higgs` 打断逻辑收敛为统一的 **双模式协商打断**：

| 协商模式 | 触发条件 | 打断链路 | 预期延迟 |
| :--- | :--- | :--- | :--- |
| **`acoustic_instant`（默认 SOTA）** | `clientCapabilities.hardwareAec === true`（iOS VoiceProcessing / Android AEC / 鸿蒙通信 AEC / Web WebRTC AEC3） | 端侧 VAD/能量检测或服务端 `speech_started` 任意一方先触发 → 端侧立刻 15 ms 淡出静音并上报 `barge_in.local(playedDurationMs)` → 服务端立即 `response.cancel` + `conversation.item.truncate(playedDurationMs)` | **80–150 ms** |
| **`transcript_guarded`（老设备兜底）** | `hardwareAec === false`（硬件 AEC 初始化失败或不支持设备） | `speech_started` 仅先端侧压低音量（ducking -14 dB），待 `PlaybackEchoCandidates` 确认非回声后正式取消并停播 | ~800–1,500 ms |

**配套清理与提速：**
1. **彻底删除 [src/voice/realtime/pcmPlaybackEcho.ts](xopc://workspace/file?path=src/voice/realtime/pcmPlaybackEcho.ts)**（该类做的是精确数字波形余弦相似度 ≥ 0.9996，无法消除任何真实声学回声，且消耗 ~600k ops/s CPU）。
2. **全路由并行建连**：[src/voice/realtime/runtime.ts](xopc://workspace/file?path=src/voice/realtime/runtime.ts&line=555-557) 不再对非 Boson 路线串行 `await restoreInstructions()`，改为所有路线统一先并发建立上游 WS，握手同时加载 SQLite/Memory/SOUL 上下文，省去 200–500 ms 接通等待。
3. **解耦 `playback.drain()` 与下一轮推理**：在 [omniEngine.ts](xopc://workspace/file?path=src/voice/realtime/omniEngine.ts&line=400-409) 中，将 `activeGeneration`（上游生成态）与 `activePlayback`（端侧播音态）拆为两个独立状态槽——第 N 轮音频帧全部下发完毕后立即释放 `activeGeneration`，不再等待客户端播完最后一帧才响应用户紧接着开启的第 N+1 轮说话。

### 5.2 语义 EOU（End-of-Utterance）+ Backchannel 架构

替换 [src/voice/realtime/turnPolicy.ts](xopc://workspace/file?path=src/voice/realtime/turnPolicy.ts) 当前的纯正则 `heuristicTurnPolicy`，升级为 **两级混合语义断句引擎（`SemanticTurnPolicy`）**：

#### 架构选型
- **模型选择**：采用开源轻量级多语言（中英混排）因果/分类 EOU 小模型（如 **LiveKit Turn Detector multilingual ONNX INT8** 或 **Smart Turn v2 ONNX**，体积 ~60–110 MB，仅推理最后 128–256 tokens）。
- **分发方式（保证零膨胀安装）**：
  - 不打包进 `@xopcai/xopc` npm 包；
  - Gateway 首次启用语音或用户在设置页点击“启用智能断句”时，自动后台惰性下载至 `~/.xopc/models/voice-eou/` 并校验 SHA-256；
  - **已拍板**：推理统一放在 **`xopc-link-daemon`（Rust `ort`）**，通过现有 JSON-Lines Admin IPC（`VoiceEvalTurn`）与 Gateway 通信，使 Node.js Gateway 保持 100% 纯 JS、无原生二进制依赖。
- **严格超时与兜底**：单次推理硬超时 **`120 ms`**（实测 Apple Silicon / x86 CPU 约 15–35 ms）；未下载模型或超时时自动无感回落增强版 `heuristicTurnPolicy`，永不阻塞通话。

#### 决策逻辑与状态转移

输入：`TurnContext = { recentTurns: last 3 turns, currentPartialOrFinalText, silenceDurationMs, isAssistantSpeaking, speechDurationMs }`

```ts
export interface SemanticTurnResult {
  pEndOfTurn: number;     // [0, 1] 说话人已经说完的概率
  pBackchannel: number;   // [0, 1] 仅为附和词（“嗯/好/对/明白/uh-huh”）的概率
  latencyMs: number;
  source: 'semantic' | 'heuristic';
}
```

1. **Backchannel 过滤（AI 正在说话或刚说完 1.5 s 内）**：
   - 若 `pBackchannel >= 0.80` 且 `speechDurationMs < 900 ms` 且无明确否定/停止词（“停/等等/不对/换个”）：
   - 判定 `disposition = 'backchannel'` → **不打断 AI 播报、不触发新回复**，端侧立即恢复正常音量。
2. **动态静默等待（自适应 EOU 窗口）**：
   - `pEndOfTurn >= 0.78` → `disposition = 'complete'`, `holdMs = 80 ms`（极速响应，消除死等 1,200 ms VAD）；
   - `0.35 <= pEndOfTurn < 0.78` → `disposition = 'wait'`, 动态延长至 `650 ms`；
   - `pEndOfTurn < 0.35`（典型语义未完，如“帮我看一下昨天那个……”）→ `disposition = 'incomplete'`, 延长等待窗口至 `1,600 ms`，给用户自然思考时间而不抢话。
3. **与 Boson/Higgs 原生端点协同**：
   - Higgs 端原生会并行生成 speculative reply，在 [omniEngine.ts](xopc://workspace/file?path=src/voice/realtime/omniEngine.ts&line=252-284) 的 `settleHiggsEndpoint()` 中用 `SemanticTurnPolicy` 替代现有正则 `graceMs` 判定：若判定 `incomplete` 则暂扣 `publish(active)` 最多 1,600 ms；若判定 `complete` 则 **0 ms 额外延迟立即释放首帧音频**。

### 5.3 30 秒无感续话（Resumable Session）与事件驱动热更新

1. **会话状态池（`VoiceSessionPool`）**：
   - 当控制面 WebSocket 异常断开（非 `session.stop` 且非致命错误）时，`VoiceRuntime` 不立刻销毁 `engine` 与上游 Omni 连接，而是将其转入 `detached` 状态，启动 `30_000 ms` 倒计时并缓存期间产生的新控制事件（上限 128 条，环形缓冲）以及暂停上游音频发送（发送静音/停止追加）。
   - 客户端在 30 s 内以 `session.resume({ sessionId, resumeToken, lastServerSeq, playedDurationMs })` 重连：
     - 校验 `resumeToken`（恒定时间比对 + 同 principal 绑定）；
     - 递增 `connectionEpoch`，同步更新 `xopc-link-daemon` 媒体纪元；
     - 补发 `seq > lastServerSeq` 的所有关键事件，下发 `session.resumed`；
     - 客户端恢复媒体帧收发，全程零弹窗、零历史重灌。
2. **事件驱动上下文热更新**：
   - 删除 [runtime.ts](xopc://workspace/file?path=src/voice/realtime/runtime.ts&line=436-462) 的 1 Hz 同步 SQLite / `statSync(SOUL.md)` 轮询；
   - 改为监听 `onUserContextChange` 与 `conversationStore` 事件：
     - `session-reset` / `history-forgotten` / 隐私策略禁用 → **立即强断（保留全部隐私测试红线）**；
     - 记忆新增 / 共享聊天新增消息 / 人格微调 → 防抖 500 ms 后向引擎调用 `engine.updateContext()`（上游 `session.update`）并下发 `session.context_updated`，通话零中断。

---

## 6. 原生系统级集成与 Agentic 多模态体验

### 6.1 三端原生系统通话 + Web 专业音频体验

| 端 | 核心升级 | 解决的痛点 |
| :--- | :--- | :--- |
| **iOS** | 接入 **`CallKit` (`CXProvider` + `CXCallController`)**（本地发起型 VoIP，不强制依赖 PushKit 后台唤醒） | 锁屏系统级接听/静音/免提/挂断；AirPods/车载蓝牙按键直接控制；来普通蜂窝电话时自动 `setHeld(true)` 静音挂起，挂断来电后自动恢复 |
| **Android** | 接入 **Jetpack `androidx.core:core-telecom`**（替代手写繁琐 `ConnectionService`），复用既有麦克风 FGS 兜底老版本 | 车载/蓝牙耳机物理键控制、Android 系统通话芯片（Ongoing Call Chip）、与蜂窝来电平滑音频焦点 Hold/Resume |
| **HarmonyOS** | C++ 层接入 **OHAudio (`OH_AudioStreamBuilder`)** 低延迟模式（`AUDIOSTREAM_LATENCY_MODE_FAST`），直连 `xopc-link-mobile-ffi` C-ABI；完善 `AVSession` 控制回调 | 消除 ArkTS 20 ms 音频回调主线程抖动与内存拷贝，显著降低端到端音频延迟 |
| **Web / Electron** | ① [pcm-wav-recorder.ts](xopc://workspace/file?path=packages/composer-core/src/pcm-wav-recorder.ts) 升级为带 FIR 抗混叠低通的 AudioWorklet；② 扬声器选择（`setSinkId`）；③ 指数退避自动 `session.resume`；④ Push-to-Talk / 全局静音快捷键；⑤ 闭环诊断页（扬声器发声 + 回声检测 + 真实 Omni TTFA 压测） | 解决齿音混叠影响 ASR、桌面端无法切耳机/音箱、闪断需手动重连、诊断不闭环问题 |

### 6.2 Agentic 语音工作流与多模态升级

1. **零轮询审批与澄清直推**：
   - 在 [src/voice/realtime/agentBroker.ts](xopc://workspace/file?path=src/voice/realtime/agentBroker.ts&line=84-93) 用 `EventEmitter` / 内存订阅回调取代 20 ms `find()` SQLite 轮询；
   - 审批与澄清不再暂存于 `pendingClarification` 等模型开口，而是在 Agent 挂起瞬间通过 `approval.requested` 推送到通话界面，附带可读的 `title / summary / target / impact / riskLevel`；
   - **语音口头确认安全守卫**：
     - `riskLevel: 'low'` 且 `allowVoiceConfirm: true`（如日程创建、普通查询澄清）支持用户直接说“可以/批准”或点击按钮；
     - `riskLevel: 'high'`（如发外部邮件、删文件、执行危险命令、支付）强制 `allowVoiceConfirm: false`，AI 语音播报风险摘要并引导用户**显式点击屏幕按钮确认**，杜绝环境人声误触发。
2. **通话中可交互产物抽屉 + 多模态输入**：
   - 四端通话页支持一键上拉/侧展 **Live Workspace Drawer**，实时展示当前通话里 Agent 吐出的 `agent.artifact`（表格/代码/文件预览/任务进度/审批卡），浏览操作不中断语音。
   - 通话底部控制栏新增 **“发图 / 截屏 / 镜头”** 快捷入口：
     - Phase 1（M4 首批）：拍照 / 相册选图 / 桌面截屏通过 `input.multimodal_attachment` 注入当前通话，AI 立刻看见并语音解答；
     - Phase 2（复用 M2 `str0m` WebRTC 视频轨）：支持 1–2 fps 低码率实时摄像头/屏幕共享（Live Vision）。

---

## 7. M1–M4 详细工程拆解与文件清单

### 里程碑依赖总览

```mermaid
flowchart LR
  S0["Step 0 (2-3d)<br/>v4 协议冻结 + 评测基准"]
  M1["M1 (W1-W2)<br/>全双工内核 + 语义 EOU<br/>+ 30s 续话 + 零轮询审批"]
  M2["M2 (W3-W4)<br/>xopc-link Rust 媒体引擎<br/>QUIC-Opus + str0m WebRTC"]
  M3["M3 (W5)<br/>原生真电话集成<br/>CallKit · core-telecom · OHAudio"]
  M4["M4 (W6)<br/>Agentic 产物抽屉<br/>多模态传图 + 闭环诊断"]

  S0 --> M1
  S0 --> M2
  M1 --> M3
  M2 --> M3
  M1 --> M4
  M2 -. "可选视频轨" .-> M4
```

> **说明**：Step 0 冻结协议与接口后，**M1（Gateway + Web 控制面）** 与 **M2（Rust `xopc-voice-media` + `xopc-link`）** 可高度并行推进。

---

### Step 0：协议冻结与量化基准（2–3 天）

| 任务 | 涉及文件 | 验收标准 |
| :--- | :--- | :--- |
| 定义 Protocol v4 Zod Schema & `XOP4` 二进制帧编解码 | `packages/realtime-protocol/src/voice-v4.ts`, `voice-frame-v4.ts`, `voice-v4.test.ts` | 100% 单测覆盖所有信封/边界值/畸形帧拒收 |
| 建立语音遥测聚合与端到端压测脚本 | `evals/voice/voice-sota-benchmark.mts`, `src/voice/realtime/telemetry.ts` | 能输出 P50/P95 TTFA、Barge-in、Underrun、Reconnect 报表并接入 CI/手工门禁 |
| 扩展 `xopc-link-bench` 模拟 3% 丢包 / 80 ms 抖动音频流压测 | `native/xopc-link/crates/xopc-link-bench/src/voice_bench.rs` | 可复现弱网丢包下的 Jitter/PLC 基线数据 |

---

### M1：全双工内核、语义 EOU、无感续话与零轮询（第 1–2 周）

| 模块 | 关键改动文件 | 具体交付 |
| :--- | :--- | :--- |
| **Gateway Runtime v4** | `src/voice/realtime/runtime.ts`, `sessionPool.ts`（新）, `src/gateway/hono/routes/voice-realtime.ts` | 挂载 `/api/voice/realtime/v4/ws`；实现 30 s `VoiceSessionPool` + `session.resume` 事件补发；移除 1 Hz 轮询改为事件驱动 `session.update` 热更新；全路由并行加载上下文 |
| **全双工引擎** | `src/voice/realtime/omniEngine.ts`（拆分精简）, 删除 `pcmPlaybackEcho.ts` | 实现 `acoustic_instant` / `transcript_guarded` 双模式；`barge_in.local` 即时取消与精确 `truncate`；拆分 `activeGeneration` 与 `activePlayback` 解耦 `drain()` 阻塞 |
| **语义 EOU 引擎** | `src/voice/realtime/turnPolicy.ts`, `semanticTurnDetector.ts`（新）, `modelManager.ts`（新） | 惰性下载校验 ONNX EOU 模型；Worker 线程 < 35 ms 推理（120 ms 超时回退）；支持 `complete / incomplete / backchannel`；接入 Higgs `settleHiggsEndpoint` |
| **零轮询 Agent 桥** | `src/voice/realtime/agentBroker.ts`, `naturalAgentTools.ts` | 用内存订阅回调替代 20 ms SQLite 轮询；审批/澄清/产物通过 `approval.requested` / `agent.artifact` 即时推送；实现 `approval.decision`（含高风险禁止语音静默批准守卫） |
| **Web 音频与续话** | `packages/composer-core/src/pcm-wav-recorder.ts`, `web/src/features/voice/voice-session-client.ts`, `use-realtime-voice.ts`, `voice-config-api.ts` | AudioWorklet FIR 抗混叠重采样；自动指数退避 `session.resume`；`setSinkId` 扬声器切换；`voice.language` 透传；淘汰 3 s 审批 HTTP 轮询 |

**M1 门禁**：本地/局域网 TTFA P50 < 500 ms；硬件 AEC 打断 < 150 ms；模拟切网 10 秒内 100% 无感续话；审批弹卡 < 150 ms。

---

### M2：Rust 统一媒体引擎（`xopc-link` QUIC-Opus + `str0m` WebRTC）（第 3–4 周）

| 模块 | 关键改动文件 | 具体交付 |
| :--- | :--- | :--- |
| **Rust 媒体核心** | `native/xopc-link/crates/xopc-voice-media/`（新） | Opus 编解码（VoIP + DTX + In-Band FEC）、`AdaptiveJitterBuffer`（20–160 ms 动态水位 + WSOLA 追赶 + PLC）、15 ms 淡出防爆音、实时统计 |
| **QUIC Datagram 通道** | `native/xopc-link/crates/xopc-link-core/src/protocol.rs`, `voice_media.rs`（新）, `server.rs`, `client.rs` | 注册 `ALPN_VOICE_MEDIA_V4`；`mediaToken` 校验 + `send_datagram/read_datagram` 收发 `XOP4` Opus 帧；无 Datagram 自动降级 |
| **Daemon 媒体桥 & `str0m`** | `native/xopc-link/crates/xopc-link-daemon/src/main.rs`, `voice_bridge.rs`（新）, `webrtc_str0m.rs`（新）, `src/p2p-link/p2p-link-service.ts` | 新增 4 条 `AdminCommand`；Unix Socket/Named Pipe 桥接 Gateway；`str0m` 纯 Rust WebRTC 端点服务 Web/Electron；Gateway 接入 `websocket-opus` 通用兜底 |
| **移动端 FFI 与四端接入** | `native/xopc-link/crates/xopc-link-mobile-ffi/src/voice.rs`（新）, `android.rs`, `apps/mobile-{ios,android,harmony}/...`, `web/src/features/voice/webrtc-media.ts`（新） | 暴露 `xopc_voice_*` C-ABI/JNI；三端切入 `quic-opus`（自动兜底 `websocket-opus`）；Web/Electron 切入 `webrtc-opus`（自动兜底 `websocket-opus`）；四端接入 `media.quality` 驱动信号指示 |

**M2 门禁**：双向带宽 < 40 kbps；3% 丢包 + 80 ms 抖动下 Underrun < 0.1 次/分钟；Wi-Fi ↔ 5G 切换恢复 < 1.5 s；FRP 公网 TCP 环境自动回退 `websocket-opus` 且无感知中断。

---

### M3：原生系统级“真电话”集成（第 5 周）

| 平台 | 关键改动文件 | 具体交付 |
| :--- | :--- | :--- |
| **iOS** | `apps/mobile-ios/Sources/Voice/CallKitCoordinator.swift`（新）, `RealtimeVoiceCall.swift`, `RealtimeVoiceAudio.swift` | `CXProvider` + `CXCallController` 集成；锁屏系统通话 UI、静音/免提双向同步、蓝牙键挂断、来电自动 Hold/Resume |
| **Android** | `apps/mobile-android/app/build.gradle.kts`, `.../voice/TelecomCallCoordinator.kt`（新）, `RealtimeVoiceController.kt`, `VoiceCallForegroundService.kt` | 接入 `androidx.core:core-telecom`；系统通话芯片、蓝牙/车载按键、蜂窝来电音频焦点 Hold/Resume |
| **HarmonyOS** | `apps/mobile-harmony/entry/src/main/cpp/oh_voice_audio.cpp`（新）, `voiceCallAudio.ets`, `voiceCall.ets` | OHAudio 低延迟 C++ 采集/播放直连 `xopc-link-mobile-ffi` C-ABI；完善 `AVSession` 媒体键联动 |
| **Desktop / Web** | `web/src/features/voice/voice-hotkeys.ts`（新）, `web/src/features/settings/voice-diagnostics.tsx` | 全局静音 / Push-to-Talk 快捷键；语音诊断页补齐扬声器测试、回声泄露检测与真实 Omni 首包 RTT 压测 |

**M3 门禁**：三端真机完成锁屏通话、蓝牙耳机按键、普通来电打断后自动恢复专项测试。

---

### M4：Agentic 多模态通话流 & v3 退役清理（第 6 周）

| 模块 | 关键改动文件 | 具体交付 |
| :--- | :--- | :--- |
| **富交互通话抽屉** | `web/src/features/voice/voice-call-drawer.tsx`（新）, `apps/mobile-ios/.../RealtimeVoiceCallView.swift`, `apps/mobile-android/.../MainChromeComponents.kt`, `apps/mobile-harmony/.../VoiceCallView.ets` | 通话中可展开实时流（字幕历史 + `agent.artifact` 卡片 + 富信息 `approval.requested` 卡片，支持点击或低风险口头确认）；彻底移除四端 3 s `/api/connectors/approvals` 轮询 |
| **通话中多模态输入** | `src/voice/realtime/omniEngine.ts`, 四端通话控制栏 | 支持通话内拍照/选图/截屏经 `input.multimodal_attachment` 注入上下文（并为后续 `str0m` 实时视频轨预留开关） |
| **通话后闭环** | `src/voice/realtime/chat-publication.ts`, `runtime.ts` | 挂断后自动将本次通话产生的任务/审批/纪要摘要以结构化卡片锚定在原会话流中 |
| **v3 退役清理** | `packages/realtime-protocol/`, `src/voice/realtime/` | 确认四端均已切至 v4 后，移除 v3 WS 路由与兼容代码，保持代码库零历史包袱 |

---

## 8. 主要风险与缓解措施

| 风险 | 影响 | 缓解方案 |
| :--- | :--- | :--- |
| **Opus C 库在鸿蒙交叉编译坑** | 阻塞 M2 鸿蒙构建 | 优先评估纯 Rust Opus 解码/编码或预先在 Step 0 验证 `libopus` 针对 `aarch64-unknown-linux-ohos` 的 NDK 编译脚本（`native/xopc-link/scripts/build-mobile.sh`），未验证前不阻塞 M1 |
| **国内/企业防火墙禁用 UDP 导致 `str0m` WebRTC 建连失败** | Web 端建连慢或失败 | 客户端并行竞速：WebRTC ICE 超时 **2.5 s** 立即自动切 `websocket-opus` 并记录 `media.transport.fallback`，且对同网络环境缓存 10 分钟偏好避免每次等待 |
| **iOS CallKit 在中国区 App Store 审核政策** | iOS 商店上架受限（国内区对 PushKit/CallKit 审核严格） | ① 本方案**不使用 PushKit 后台拉起**，仅前台主动发起；② 将 CallKit 设为可编译开关 + 地区/构建风味可降级回现有 `AVAudioSession` 后台音频模式，确保审核零风险 |
| **低端安卓机硬件 AEC 虚报（返回可用但实际漏回声）** | 开启 `acoustic_instant` 后频繁自打断 | Gateway 监控单场通话内“AI 播报期间连续误触发空转写/高文本相似度回声”次数：30 s 内出现 ≥ 2 次自动动态降级该设备会话为 `transcript_guarded` 并上报遥测黑名单 |
| **ONNX EOU 模型增大本地内存占用** | 低内存机器（如 2 GB VPS / 老笔记本）压力大 | 模型按需惰性加载、空闲 10 分钟自动卸载释放内存；内存 < 4 GB 或禁用时自动回退零内存占用的启发式策略 |

---

## 9. 已拍板决策记录（2026-12-27）

1. **媒体栈路线**：已确认 —— 移动端走 **`xopc-link` QUIC Datagram + Opus**，Web/Electron 走 **`str0m` WebRTC + Opus**，公网/FRP/代理自动兜底 **`websocket-opus`**。
2. **iOS CallKit 策略**：已确认 —— 做成可配置开关（仅前台发起、不用 PushKit，必要时可静默降级 `AVAudioSession` 规避国内区审核风险）。
3. **语义 EOU 推理宿主机**：已确认 —— 统一放在 **`xopc-link-daemon`（Rust `ort`）**，保持 Node.js Gateway 100% 纯 JS，单次推理超时 120 ms 或 daemon/模型未就绪时自动回退增强版启发式策略。
4. **执行节奏**：已确认 —— 立刻按 **Step 0（v4 Schema + 遥测基准）→ M1（全双工打断 + 30 s 续话 + 语义 EOU + 零轮询审批）** 启动落地。
