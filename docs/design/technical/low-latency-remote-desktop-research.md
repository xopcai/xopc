# 低延迟远程桌面调研

2026-12-09 · 服务于 [鸿蒙接管 Electron Computer Use MVP](./computer-use-harmony-takeover-mvp.md)

xopc 的首轮路线适合继续用 **原生窗口视频轨 → Chromium WebRTC → 鸿蒙 ArkWeb**。采用成熟远控已经验证的做法，优先减少像素搬运、积压帧和显示等待，再做码率适配。跟手感以手机触控到新画面实际呈现为准。具备同一套测量后，再判断原生媒体接收器或 Link 专用媒体传输能节省多少。

资料来自公开源码、标准、厂商技术说明和产品文档。源码说明查阅版本里的行为。商业产品的内部实现和厂商延迟数字只记录公开披露范围。本次没有在同一设备、网络和工作负载上实测竞品。

## 1. 开源实现与商业产品

| 样本 | 可核实的低延迟做法 | 对 xopc 的价值 |
| --- | --- | --- |
| **Sunshine + Moonlight** · 开源游戏串流 | Sunshine 的 NVENC 路径使用 CBR，关闭 look-ahead，启用零重排延迟。视频路径用 Reed–Solomon 生成冗余。Moonlight 解码队列溢出时会清队列并请求 IDR。Android 最低延迟模式优先提交最新解码帧，平衡模式最多缓冲一帧来应对抖动。 | 优先参考编码、丢包恢复和显示时机。FEC 有带宽成本，Moonlight 的帧呈现策略需要接收端具备相应控制能力。 [Sunshine 编码](https://github.com/SunshineStream/Sunshine/blob/master/src/nvenc/nvenc_base.cpp) · [FEC 源码](https://github.com/SunshineStream/Sunshine/blob/master/src/stream.cpp) · [Moonlight 解包](https://github.com/moonlight-stream/moonlight-common-c/blob/master/src/VideoDepacketizer.c) · [Moonlight 指标和显示模式](https://github.com/moonlight-stream/moonlight-docs/wiki/Frequently-Asked-Questions) |
| **RustDesk** · 开源远程协助 | 客户端可用自建 ID/中继。服务端视频模块按平台选择采集与编码能力，源码包含硬件编码预热和编码器降级处理。VideoQoS 根据延迟反馈调帧率和画质/码率，探测停滞时降档，对恢复采样做去抖。 | 比游戏串流更接近办公窗口。把编解码能力、编码器预热、调档和恢复节点分别观测。 [视频服务](https://github.com/rustdesk/rustdesk/blob/master/src/server/video_service.rs) · [VideoQoS](https://github.com/rustdesk/rustdesk/blob/master/src/server/video_qos.rs) · [自建说明](https://rustdesk.com/docs/en/self-host/) |
| **Chrome Remote Desktop 的 Chromium 实现** · 公开源码 | Chromium remoting 把桌面采集接入 WebRTC 视频轨。现行采集调度器在已有采集挂起时停止调度，支持临时提高采集频率；源码还接入输入事件时间戳。历史上的调度器实现了空更新区域跳过、大幅画面更新限制单帧成本、随后补清晰度。这一项作为历史策略参考。 | 最接近 xopc 的 WebRTC 路线。可借鉴有界采集和输入到帧的追踪。对于静止文字，后续可研究用户操作后优先产出更新的调度。 [WebRTC 视频轨](https://chromium.googlesource.com/chromium/src.git/+/refs/heads/main/remoting/protocol/webrtc_video_stream.cc) · [当前采集调度](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/remoting/protocol/webrtc_frame_scheduler_constant_rate.cc) · [历史调度实现](https://chromium.googlesource.com/chromium/src/+/ed2af8b429def7ee0de3d62efe1f07e7d61c1ed8/remoting/protocol/webrtc_frame_scheduler_simple.cc) |
| **scrcpy** · 开源手机镜像 | 视频、音频、控制用独立 socket。默认 H.264，视频解码后尽快显示，接收缓冲可按需要显式增加。 | 适合做短链路的管线参照。其典型 ADB 局域网或 USB 环境与跨公网远控的丢包、拥塞条件不同。 [架构说明](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md) · [视频缓冲说明](https://github.com/Genymobile/scrcpy/blob/master/doc/video.md#buffering) |
| **Parsec** · 商业游戏串流与远程工作站 | 官方公开原生端使用 GPU 低拷贝采集到编码、硬件编解码及帧时序优化。专用 BUD 建于 UDP 上，把拥塞反馈与编码码率联动，优先减少延迟。官方称在其有线 LAN 测试中给游戏增加约 7 ms。 | 可以借鉴整条链路共同优化。7 ms 是指定环境的额外延迟，不能与手机触控到画面呈现直接相比。 [技术说明](https://parsec.app/technology) · [BUD 工程文章](https://parsec.app/blog/a-networking-protocol-built-for-the-lowest-latency-interactive-game-streaming-1fd5a03a6007) |
| **AnyDesk / ToDesk** · 商业远程协助 | AnyDesk 披露使用自研 DeskRT 图像编解码，宣称局域网低于 16 ms。ToDesk 披露 P2P 优先、RTC 或 SD-WAN 转发、硬件解码和独立鼠标通道，也提供有端侧硬件条件的 4:4:4 模式。其性能页宣称端到端低于 3 ms，页面未给出完整可复现实验条件。 | 可借鉴输入、选路和文字画质分别优化。公开信息不足以推断私有编解码或传输的具体算法。4:4:4 保留色度采样，单凭该格式无法证明像素无损。 [AnyDesk 性能页](https://anydesk.com/en/performance) · [ToDesk 性能说明](https://docs.todesk.com/special_superperformance.html) · [ToDesk 4:4:4 兼容条件](https://todesk.com/helpcenter/enterprise-223.html) |
| **Microsoft RDP / FreeRDP** · 商业协议栈与开源实现 | RDP 图形扩展有 surface、缓存和帧确认。FreeRDP 有 AVC420/AVC444、区域解码与合成路径。Azure Virtual Desktop 的 Shortpath 可把图形、输入等虚拟通道迁移到 UDP，失败时仍由 TCP 反向连接承载。 | 参考静态办公桌面的区域更新与文字优化，保留兼容路径。RDP 会话的图形和权限模型与当前原生窗口接管不同。 [图形协议](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/f75a7d5c-141d-4bbc-8b27-3299378f8ac6) · [FreeRDP GFX](https://github.com/FreeRDP/FreeRDP/blob/master/libfreerdp/gdi/gfx.c) · [Shortpath](https://learn.microsoft.com/en-us/azure/virtual-desktop/rdp-shortpath) |
| **Amazon DCV** · 商业远程工作站 | 客户端自动模式先尝试 QUIC/UDP，失败后回退 WebSocket/TCP。使用 QUIC 时认证仍走 WebSocket。串流支持偏响应或偏画质，并按网络条件自适应。官方没有披露足以复现的 QUIC 媒体分帧、可靠性策略和编码细节。 | 可借鉴控制面与媒体面解耦，以及对降级状态单独观测。 [传输说明](https://docs.aws.amazon.com/dcv/latest/userguide/using-connection-file.html) · [串流模式](https://docs.aws.amazon.com/dcv/latest/userguide/using-streaming.html) |

## 2. 极低延迟来自哪里

```text
手机触控采样与手势确认
  → 控制上行 → 宿主准入与原生分发 → 应用产生新像素
  → 窗口采集 → 编码与发送排队 → 视频下行
  → 重组与抖动缓冲 → 解码 → 合成 → 手机面板显示
```

**最先要降低的是排队时间。** 每个处理阶段都可能在轻负载时很快，却在突发负载下把几十毫秒变成几百毫秒。以 30 fps 为例，帧间隔约 33.3 ms，等待下一个采集机会可占用接近一个帧间隔。若发送端积压两帧，就额外多约 67 ms。升级到 60 fps 会缩短采样间隔，也会提高编解码和网络负载，实际收益要看新档位下的排队、冻结及文字质量。 [Moonlight 对帧队列和渲染延迟的定义](https://github.com/moonlight-stream/moonlight-docs/wiki/Frequently-Asked-Questions)

举一个预算例子。控制上行 10 ms，宿主处理和界面更新 12 ms，等待采集 17 ms，编码和发送排队 6 ms，视频下行 10 ms，手机缓冲、解码和呈现 25 ms，合计 80 ms。任意一段若多积压两帧，这次交互就可能接近 150 ms。这组数字仅用于说明预算如何被队列吃掉。

### 2.1 采集与编码

- **直接使用原生视频轨。** 当操作目标是授权窗口时，只采这块区域。macOS 的 ScreenCaptureKit 使用可复用的 surface 池。处理一帧超过采集间隔、或长时间持有 surface，都可能造成新增帧等待和掉帧。xopc 首版应避开 Canvas/JPEG 中转、CPU 读回，以及把像素穿过 Electron 主进程。当前规划能消除应用层中转，Chromium 与系统之间是否为零拷贝仍需真机测量。 [Apple 的采集调度与 surface 池](https://developer.apple.com/videos/play/wwdc2022/10155/) · [现有窗口采集](../../../electron/computer/preview-capture.ts)
- **使用低延迟编码配置并检测真实硬件路径。** 专用编码器可以关闭常规帧重排和多帧 look-ahead、限制码率缓冲，并压住关键帧突发。把这些作为未来原生编码器的候选配置。Electron WebRTC 首版先测 H.264 协商、实现名与分段耗时，Web API 提供的码率、分辨率和帧率约束不等于底层编码器参数。H.264 的名称也无法说明硬件路径是否启用。 [Sunshine NVENC 源码](https://github.com/SunshineStream/Sunshine/blob/master/src/nvenc/nvenc_base.cpp) · [Apple VideoToolbox 属性](https://developer.apple.com/documentation/videotoolbox/compression-properties) · [WebRTC 发送端参数](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpSender/setParameters)
- **压缩策略随内容变化。** 静止表单和终端优先保持分辨率、文字边缘和小面积变化。滚动或拖动时优先让新帧及时到达，可以临时降低码率或分辨率，稳定后再恢复。MVP 先测试 `contentHint = 'detail'`，用小字号中文、彩色终端字和滚动测可读性。局部增量或 4:4:4 属于后续的画质优化，先确认目标设备的解码路径。 [Web 内容提示](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/contentHint) · [RDP 图形与带宽对照](https://learn.microsoft.com/azure/virtual-desktop/rdp-bandwidth)

### 2.2 网络与恢复

- **限制带宽突发，让控制和新画面走在旧数据前面。** 优先测实际 ICE 路径与有效 UDP/TCP 模式，单独看直连、TURN/UDP 和部署允许的 TURN/TCP/TLS。记录 xopc Link 路径和媒体路径两组数据。用 WebRTC 的现有拥塞控制，应用层用有滞回的上限和档位，观察 RTT 相对空闲基线的增幅、发送队列和冻结，再降码率或帧率。空闲 ping 低的链路也可能在上传打满后出现排队。 [WebRTC RTP 拥塞和恢复规范](https://www.rfc-editor.org/rfc/rfc8834.html) · [Moonlight 关于过高码率与延迟](https://github.com/moonlight-stream/moonlight-docs/wiki/Frequently-Asked-Questions) · [TURN 服务职责](https://webrtc.org/getting-started/turn-server)
- **有用且来得及的包才值得补。** WebRTC 用协商后的 NACK/RTX 等机制恢复。长 RTT 时重传可能错过呈现期限。FEC 能减少某些丢包等待，但多占带宽，也可能增加等待，属于需要对照的数据面能力。丢弃过期的采集帧与丢弃已经编码的参考帧是两回事。后一种会破坏下一帧的依赖，应由媒体栈处理恢复，必要时请求关键帧。 [WebRTC 媒体恢复](https://www.rfc-editor.org/rfc/rfc8834.html#section-6) · [Moonlight 解码恢复实现](https://github.com/moonlight-stream/moonlight-common-c/blob/master/src/VideoDepacketizer.c)
- **QUIC 需要明确媒体协议。** Iroh 的 DATAGRAM 可作为媒体原生走 Link 的实验起点。它受拥塞控制、丢失不重传，且受路径 MTU 约束。仍需补分帧、限时重组、解码恢复、优先级、监控和跨网测试。当前锁定的 Iroh 1.6.0 relay 走 WebSocket，底层 TCP 恢复会影响整个 relay 路径的尾延迟。把视觉帧直接放进既有 HTTP/WebSocket 可靠流，丢包时同一流也会等前面的数据，容易让旧帧拖住新帧。 [QUIC DATAGRAM 规范](https://www.rfc-editor.org/rfc/rfc9221.html) · [Iroh relay 传输](https://www.iroh.computer/blog/iroh-0-91-0-the-last-relay-break) · [Iroh 1.6 relay 协议](https://docs.rs/iroh/latest/iroh/enum.RelayProtocolVersion.html) · [本仓库 Link ALPN](../../../native/xopc-link/crates/xopc-link-core/src/protocol.rs)

### 2.3 解码、呈现与输入

- **优先缩短接收端等待。** ArkWeb 中保留单个持续播放的 `<video>`，避免截图、回传原生像素、重新渲染等逐帧中转。无音频的 MVP 可少一个音视频同步约束。运行时检查解码器、抖动缓冲和呈现回调。若 ArkWeb 支持 `jitterBufferTarget`，A/B 默认和低目标值，并同时测冻结及 P95。该属性是提示，不能直接保证缓冲时长。 [WebRTC 抖动缓冲目标](https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpReceiver/jitterBufferTarget) · [Moonlight 帧呈现取舍](https://github.com/moonlight-stream/moonlight-docs/wiki/Frequently-Asked-Questions)
- **本地反馈即时，远端结果有证据。** 手机可立即显示触点和手势提示，再等真实画面确认动作效果。关键动作保持顺序和去重，接管 MVP 的点击、文本和有界拖动沿用可靠有序 DataChannel。滚动等可合并动作限制排队年龄和发送缓冲，连续指针若后续实现可试有限重传或只保留最新位置。控制权和几何代次仍在 Electron 主进程核验，网络层 ACK 或注入成功不能证明业务效果。 [WebRTC DataChannel 选项](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/createDataChannel) · [xopc 接管契约](./computer-use-harmony-takeover-mvp.md#52-人工输入与窗口几何)

## 3. 对 xopc MVP 的具体取舍

| 顺序 | 落地动作 | 触发后续优化的证据 |
| --- | --- | --- |
| **先建基线** | Electron 私有 worker 保持精确窗口采集，直接把 track 交给 WebRTC。鸿蒙复用现有播放、SDP/ICE、DataChannel 和统计逻辑。测同机环回、同 Wi‑Fi、蜂窝跨网与强制 TURN。用同一个窗口夹具和 H.264 优先策略，记录最终协商到的 codec。 | 当前生产预览走 JPEG；已有托管浏览器发布器用 CDP 图像加 Canvas。接管复用它们的采集权限或信令经验，避免沿用这两条像素中转路径。 [预览 worker](../../../electron/computer/preview-worker.ts) · [浏览器发布器](../../../src/browser/media/chromium-webrtc-publisher.ts) · [鸿蒙播放器](../../../apps/mobile-harmony/entry/src/main/resources/rawfile/managed-browser-rtc.js) |
| **先解决尾延迟** | 在不改变现有接管权限的前提下测默认长边约 1600、最高 30 fps。做「保持清晰度、降低帧率」和「保交互帧率、降分辨率」的对照。用 `getStats()` 观察发送端和接收端是否积压，及时下调、稳定后慢回升。设置冻结后暂停输入，画面与几何同步并呈现后恢复。 | 若 RTT 在有载时大涨而本地编解码稳定，先降码率或改善 relay 路径。若解码或呈现积压，先调档和显示缓冲，避免再增加应用层帧队列。 [WebRTC 统计标准](https://www.w3.org/TR/webrtc-stats/) |
| **有证据再改媒体实现** | 优先比较环节。采集/编码占高 → 单独试 ScreenCaptureKit + VideoToolbox 的低延迟路径。手机解码等待占高 → 比较 ArkWeb 和鸿蒙原生硬解/Surface 呈现。弱网延迟仍高且主要卡在媒体选路或播放恢复 → 用同一采集和编解码做 Link 原生媒体对照。 | 只有改动能稳定改善 P95 或冻结时间，同时保住文字清晰度和现有安全边界，才值得替换对应层。自建媒体协议需要另外验收公网 relay、限流、恢复和版本兼容。 [VideoToolbox](https://developer.apple.com/documentation/videotoolbox/compression-properties) · [QUIC DATAGRAM](https://www.rfc-editor.org/rfc/rfc9221.html) |

把**受控 LAN 下点击到可见变化 P95 ≤ 100 ms**作为内部优化目标。原接管方案的同 Wi‑Fi P95 ≤ 200 ms 仍是 MVP 验收起点。蜂窝和 TURN 分别报告，按实际路径测得的基线设发布门槛。全部数值是待验证目标。

## 4. 如何测到可复现的延迟

| 指标 | 测法与口径 |
| --- | --- |
| **触控到画面变化** | 主指标。用同一台 240 fps 或更高的摄像设备同时记录手机触发信号和远端颜色标记在手机屏幕上的变化。240 fps 的采样间隔约 4.17 ms。夹具在目标窗口处理事件后改变带序号的明显区域。分别记录触控开始和手势提交，区分用户手势识别与远控管线。 |
| **首帧和断网恢复** | 记录宿主释放完成到实际首帧、提交接管到可操作、链路切换到第一帧重新可操作三项。可用 `requestVideoFrameCallback` 判断新帧送到合成器，API 缺失时使用实测补足，呈现回调时间与面板实发光各自标注。 [视频帧回调](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) |
| **可解释的分段数据** | 本机用单调时钟记录采集、第一帧发送、输入校验和驱动耗时。接收端用采样差分计算平均解码耗时 `ΔtotalDecodeTime / ΔframesDecoded` 与缓冲 `ΔjitterBufferDelay / ΔjitterBufferEmittedCount`。发送端看编码 `ΔtotalEncodeTime / ΔframesEncoded` 和包排队 `ΔtotalPacketSendDelay / ΔpacketsSent`。指标缺失标不可用，换 SSRC 或重连则重起窗口。平均分段值只用于定位。两个未校时设备的本机时间不可直接相减，也不能把各段 P95 加成总 P95。 [WebRTC 统计标准](https://www.w3.org/TR/webrtc-stats/) |
| **网络、冻结和画质** | 记录 ICE 对、传输协议、RTT、有载与空载差异、实际码率、重传、解码帧和冻结时长。RTT 是来回时间，无法替代单程延迟。测试有持续内容更新的窗口，并单独记录静态窗口下首个变化，避免把静止内容误判成冻结。记录小字号文本的可读性以及是否发生误点。 [Moonlight 指标定义](https://github.com/moonlight-stream/moonlight-docs/wiki/Frequently-Asked-Questions) |

最小对照矩阵覆盖静止小字输入、连续滚动、全窗口画面突变三种负载。网络覆盖稳定 LAN、带宽受限、附加 RTT 与抖动、随机丢包与短突发丢包、直连和强制 TURN。预热和冷启动单列，至少 30 次作为每条路径的探针，发布比较按关键路径扩大到至少 200 次并分散到多个会话。报告配对与建连成功率、失败数、P50/P95/P99、最长冻结、画质和设备负载。竞品比较复用同一夹具、目标机、网络和录屏口径，分别记录竞品原生端与网页端。

**最早的验证应回答两个问题。** 第一，签名 Electron 到鸿蒙实机是否让用户触控后的新画面稳定在目标内。第二，未达标时，主要等待发生在采集、编码、链路、抖动缓冲，还是解码和呈现。得到这两项数据后，才有依据选择原生编码、鸿蒙原生呈现或 Link 媒体实验。
